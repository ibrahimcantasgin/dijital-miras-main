import nodemailer from 'nodemailer';
import { env } from '../config/env.js';
import { appPool } from '../config/db.js';
import { interpolate, trLocale } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { logAudit } from './auditService.js';

// NFR-5.3.3: Geçici SMTP 4xx hatalarında 5, 15, 60 dk sonra yeniden deneme
const RETRY_DELAYS_MINUTES = [5, 15, 60];

let customTransport = null;

export function setMailTransportForTesting(transport) {
  customTransport = transport;
}

function createSmtpTransport() {
  if (customTransport) return customTransport;

  // Tablo 3.2 & NFR-5.2.10: STARTTLS (587) veya örtük TLS (465) zorunlu; TLS yoksa gönderilmez!
  const transportConfig = {
    host: env.smtp.host,
    port: env.smtp.port,
    secure: env.smtp.secure,
    requireTLS: !env.smtp.secure ? true : env.smtp.requireTLS,
    tls: {
      minVersion: 'TLSv1.2',
      rejectUnauthorized: env.smtp.rejectUnauthorized,
    },
  };

  if (env.smtp.user) {
    transportConfig.auth = {
      user: env.smtp.user,
      pass: env.smtp.pass,
    };
  }

  return nodemailer.createTransport(transportConfig);
}

/**
 * Şablondan e-posta üretir (Dİ-6.1.9 — tek Türkçe dil dosyasından okunur).
 */
export function renderEmailTemplate(sablonAnahtari, parametreler = {}) {
  const tpl = trLocale.emails[sablonAnahtari];
  if (!tpl) {
    throw new Error(`Bilinmeyen e-posta şablonu: ${sablonAnahtari}`);
  }
  const merged = {
    aydinlatmaLinki: `${env.appBaseUrl}/aydinlatma`,
    panelLinki: `${env.appBaseUrl}/sahip/yasam-kaniti`,
    portalLinki: `${env.appBaseUrl}/giris`,
    ...parametreler,
  };
  return {
    subject: interpolate(tpl.subject, merged),
    text: interpolate(tpl.text, merged),
    html: interpolate(tpl.html, merged),
  };
}

function extractSmtpCode(errOrInfo) {
  if (!errOrInfo) return 'UNKNOWN';
  if (typeof errOrInfo.responseCode === 'number') return String(errOrInfo.responseCode);
  if (typeof errOrInfo.response === 'string') {
    const m = errOrInfo.response.match(/\b([245]\d{2})\b/);
    if (m) return m[1];
  }
  return errOrInfo.code || 'ERR';
}

function isTransientSmtpError(err) {
  const code = Number(err?.responseCode);
  if (code >= 400 && code < 500) return true;
  const transientCodes = ['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'ESOCKET', 'EAI_AGAIN'];
  return transientCodes.includes(err?.code);
}

/**
 * SMTP üzerinden TLS korumalı e-posta gönderir.
 * Dönen değer: { accepted: boolean, acceptedAt?: Date, smtpCode: string, transient?: boolean }
 */
export async function sendTemplatedEmail(
  { aliciEposta, sablonAnahtari, parametreler = {}, kasaNo = null, enqueueOnTransient = true },
  dbClient = appPool
) {
  const rendered = renderEmailTemplate(sablonAnahtari, parametreler);
  const transport = createSmtpTransport();

  try {
    const info = await transport.sendMail({
      from: env.smtp.from,
      to: aliciEposta,
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
    });

    const acceptedAt = new Date();
    const smtpCode = extractSmtpCode(info) === 'UNKNOWN' ? '250' : extractSmtpCode(info);
    const accepted = Array.isArray(info?.accepted) ? info.accepted.length > 0 : true;

    if (!accepted) {
      await logAudit(
        {
          olayTuru: 'EPOSTA_HATASI',
          aktorRolu: 'SISTEM',
          kasaNo,
          sonuc: 'RED',
          ekMeta: { sablon: sablonAnahtari, smtpKodu: smtpCode },
        },
        dbClient
      );
      return { accepted: false, smtpCode, transient: false };
    }

    return { accepted: true, acceptedAt, smtpCode };
  } catch (err) {
    const smtpCode = extractSmtpCode(err);
    const transient = isTransientSmtpError(err);

    logger.warn('EPOSTA_GONDERIM_HATASI', { sablon: sablonAnahtari, smtpCode, transient });

    try {
      await logAudit(
        {
          olayTuru: 'EPOSTA_HATASI',
          aktorRolu: 'SISTEM',
          kasaNo,
          sonuc: 'HATA',
          ekMeta: { sablon: sablonAnahtari, smtpKodu: smtpCode, gecici: transient },
        },
        dbClient
      );
    } catch {
      // Denetim kaydı hatası ana akışı çökertmesin
    }

    // NFR-5.3.3: Geçici 4xx hatasında 5 dk sonra ilk yeniden deneme için kuyruğa al
    if (transient && enqueueOnTransient) {
      try {
        const nextTry = new Date(Date.now() + RETRY_DELAYS_MINUTES[0] * 60 * 1000);
        await dbClient.query(
          `INSERT INTO eposta_kuyrugu (alici_eposta, sablon_anahtari, parametreler, deneme_sayisi, sonraki_deneme, son_hata_kodu)
           VALUES ($1, $2, $3, 1, $4, $5)`,
          [aliciEposta, sablonAnahtari, JSON.stringify(parametreler), nextTry, smtpCode]
        );
      } catch {
        // Kuyruk yazılamazsa sessizce geç
      }
    }

    return { accepted: false, smtpCode, transient };
  }
}

/**
 * NFR-5.3.3: Geçici SMTP hatalarında 5, 15, 60 dk aralıklarla kuyruktaki e-postaları yeniden dener.
 */
export async function processEmailRetryQueue(dbPool = appPool) {
  const { rows } = await dbPool.query(
    `SELECT kuyruk_no, alici_eposta, sablon_anahtari, parametreler, deneme_sayisi
     FROM eposta_kuyrugu
     WHERE tamamlandi = FALSE AND sonraki_deneme <= NOW()
     ORDER BY sonraki_deneme ASC
     LIMIT 50`
  );

  let processed = 0;
  for (const row of rows) {
    const res = await sendTemplatedEmail(
      {
        aliciEposta: row.alici_eposta,
        sablonAnahtari: row.sablon_anahtari,
        parametreler: row.parametreler || {},
        enqueueOnTransient: false,
      },
      dbPool
    );

    if (res.accepted) {
      await dbPool.query(
        `UPDATE eposta_kuyrugu SET tamamlandi = TRUE WHERE kuyruk_no = $1`,
        [row.kuyruk_no]
      );
      processed += 1;
    } else if (res.transient && row.deneme_sayisi < RETRY_DELAYS_MINUTES.length) {
      const nextDelayMin = RETRY_DELAYS_MINUTES[row.deneme_sayisi];
      const nextTry = new Date(Date.now() + nextDelayMin * 60 * 1000);
      await dbPool.query(
        `UPDATE eposta_kuyrugu
         SET deneme_sayisi = deneme_sayisi + 1,
             sonraki_deneme = $2,
             son_hata_kodu = $3
         WHERE kuyruk_no = $1`,
        [row.kuyruk_no, nextTry, res.smtpCode]
      );
    } else {
      // Kalıcı hata veya 3 deneme tamamlandı
      await dbPool.query(
        `UPDATE eposta_kuyrugu SET tamamlandi = TRUE, son_hata_kodu = $2 WHERE kuyruk_no = $1`,
        [row.kuyruk_no, res.smtpCode]
      );
    }
  }
  return processed;
}

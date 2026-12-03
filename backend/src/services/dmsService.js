import { cronPool, withTransaction } from '../config/db.js';
import { addDaysUtc, diffWholeDaysUtc, formatIstanbulDate } from '../utils/time.js';
import { logAudit } from './auditService.js';
import { processEmailRetryQueue, sendTemplatedEmail } from './mailService.js';
import { logger } from '../utils/logger.js';

// BR-05 & FR-4.5.4: 0, 7, 14, 21, 28. gün kademeleri (30 günde toplam 5 ileti)
export const REMINDER_STAGES = [0, 7, 14, 21, 28];
export const APPROVAL_PERIOD_DAYS = 30;

/**
 * Dead Man's Switch Günlük Taraması (FR-4.5.1..FR-4.5.11, BR-05, BR-06, Dİ-6.1.3, Dİ-6.1.4)
 *
 * - YALNIZCA cronPool (dm_cron rolü) kullanır; dijital_varlik ve parca_sunumu
 *   tablolarına HİÇBİR sorgu atmaz (FR-4.5.11).
 * - Yeniden çalıştırmaya tam dayanıklıdır (idempotent — FR-4.5.5, NFR-5.3.3).
 * - Testler için `now` parametresiyle saat simülasyonu yapılabilir (NFR-5.1.4).
 */
export async function runDeadManSwitchScan({ now = new Date(), pool = cronPool } = {}) {
  const summary = {
    startedProcesses: 0,
    sentStageReminders: 0,
    openedForClaims: 0,
    smtpFailures: 0,
  };

  // --------------------------------------------------------------------------
  // 1. AŞAMA: Süresi dolmuş HAZIR kasalar için 0. kademe hatırlatma (FR-4.5.1..4.5.3)
  // --------------------------------------------------------------------------
  const { rows: dueVaults } = await pool.query(
    `SELECT k.kasa_no, k.kisa_kod, k.son_yasam_kaniti, k.yasam_kaniti_araligi_gun, u.eposta AS sahip_eposta
     FROM dijital_kasa k
     JOIN kullanici u ON u.kullanici_no = k.sahip_no
     WHERE k.durum = 'HAZIR'
       AND (k.son_yasam_kaniti + (k.yasam_kaniti_araligi_gun || ' days')::interval) <= $1::timestamptz
       AND NOT EXISTS (
         SELECT 1 FROM yasam_kaniti_sureci s
         WHERE s.kasa_no = k.kasa_no AND s.durum IN ('SURUYOR', 'SURE_DOLDU')
       )`,
    [now]
  );

  for (const v of dueVaults) {
    const projectedEnd = addDaysUtc(now, APPROVAL_PERIOD_DAYS);
    const mailRes = await sendTemplatedEmail(
      {
        aliciEposta: v.sahip_eposta,
        sablonAnahtari: 'YASAM_KANITI_HATIRLATMA',
        parametreler: {
          kisaKod: v.kisa_kod,
          kademe: 0,
          kalanGun: APPROVAL_PERIOD_DAYS,
          sonTarih: formatIstanbulDate(projectedEnd),
        },
        kasaNo: v.kasa_no,
        // İlk hatırlatma reddedilirse süreç açılmaz, sonraki taramada tekrar denenir (FR-4.5.3)
        enqueueOnTransient: false,
      },
      pool
    );

    if (!mailRes.accepted) {
      // FR-4.5.3: İlk hatırlatma kabul edilmediğinde kasa HAZIR kalır, süreç açılmaz!
      summary.smtpFailures += 1;
      continue;
    }

    // FR-4.5.2: 30 günlük sürenin başlangıcı ilk hatırlatmanın SMTP'ce kabul edildiği andır!
    const acceptedAt = now instanceof Date ? now : mailRes.acceptedAt;

    try {
      const created = await withTransaction(pool, async (client) => {
        // Satır kilidi (Dİ-6.1.4): Bu esnada sahip onay vermiş olabilir
        const { rows: locked } = await client.query(
          `SELECT kasa_no, durum, son_yasam_kaniti, yasam_kaniti_araligi_gun
           FROM dijital_kasa
           WHERE kasa_no = $1
           FOR UPDATE`,
          [v.kasa_no]
        );
        if (locked.length === 0 || locked[0].durum !== 'HAZIR') return false;

        const deadline = addDaysUtc(locked[0].son_yasam_kaniti, locked[0].yasam_kaniti_araligi_gun);
        if (deadline.getTime() > now.getTime()) return false;

        const { rows: procRows } = await client.query(
          `INSERT INTO yasam_kaniti_sureci (kasa_no, durum, baslangic, son_gonderilen_kademe)
           VALUES ($1, 'SURUYOR', $2, 0)
           RETURNING surec_no`,
          [v.kasa_no, acceptedAt]
        );

        const surecNo = procRows[0].surec_no;
        await client.query(
          `INSERT INTO surec_hatirlatmasi (surec_no, kademe, gonderim_zamani, smtp_yanit_kodu)
           VALUES ($1, 0, $2, $3)`,
          [surecNo, acceptedAt, mailRes.smtpCode]
        );

        await client.query(
          `UPDATE dijital_kasa SET durum = 'ONAY_SURECINDE' WHERE kasa_no = $1`,
          [v.kasa_no]
        );

        await logAudit(
          {
            olayTuru: 'SUREC_BASLADI',
            aktorRolu: 'ZAMANLAYICI',
            kasaNo: v.kasa_no,
            sonuc: 'BASARILI',
            ekMeta: { surecNo, kademe: 0 },
          },
          client
        );

        return true;
      });

      if (created) summary.startedProcesses += 1;
    } catch (err) {
      // Benzersiz indeks (uq_kasa_tek_acik_surec) çakışması durumunda idempotent davran
      if (err?.code !== '23505') {
        logger.error('DMS_SUREC_BASLATMA_HATASI', { kasaNo: v.kasa_no, kod: err?.code });
      }
    }
  }

  // --------------------------------------------------------------------------
  // 2. AŞAMA: Devam eden (SURUYOR) süreçlerde 7, 14, 21, 28. gün hatırlatmaları
  //           ve 30. gün dolunca TALEBE_ACIK geçişi (FR-4.5.4, FR-4.5.5, FR-4.5.10)
  // --------------------------------------------------------------------------
  const { rows: activeProcesses } = await pool.query(
    `SELECT s.surec_no, s.kasa_no, s.baslangic, s.son_gonderilen_kademe,
            k.kisa_kod, u.eposta AS sahip_eposta
     FROM yasam_kaniti_sureci s
     JOIN dijital_kasa k ON k.kasa_no = s.kasa_no
     JOIN kullanici u ON u.kullanici_no = k.sahip_no
     WHERE s.durum = 'SURUYOR'`
  );

  for (const proc of activeProcesses) {
    const elapsedDays = diffWholeDaysUtc(proc.baslangic, now);
    const endDate = addDaysUtc(proc.baslangic, APPROVAL_PERIOD_DAYS);

    // 30 gün onaysız doldu mu? (FR-4.5.10: +29g 23sa ONAY_SURECINDE; +30g TALEBE_ACIK)
    if (now.getTime() >= endDate.getTime()) {
      let heirEmailsToNotify = [];
      const opened = await withTransaction(pool, async (client) => {
        // Dİ-6.1.4: Satır kilidi — sahip aynı anda onayladıysa çakışmayı önle
        const { rows: lockedProc } = await client.query(
          `SELECT surec_no, durum FROM yasam_kaniti_sureci WHERE surec_no = $1 FOR UPDATE`,
          [proc.surec_no]
        );
        if (lockedProc.length === 0 || lockedProc[0].durum !== 'SURUYOR') return false;

        const { rows: lockedVault } = await client.query(
          `SELECT kasa_no, durum FROM dijital_kasa WHERE kasa_no = $1 FOR UPDATE`,
          [proc.kasa_no]
        );
        if (lockedVault.length === 0 || lockedVault[0].durum !== 'ONAY_SURECINDE') return false;

        await client.query(
          `UPDATE yasam_kaniti_sureci
           SET durum = 'SURE_DOLDU', kapanis_zamani = $2
           WHERE surec_no = $1`,
          [proc.surec_no, now]
        );

        await client.query(
          `UPDATE dijital_kasa SET durum = 'TALEBE_ACIK' WHERE kasa_no = $1`,
          [proc.kasa_no]
        );

        await logAudit(
          {
            olayTuru: 'SUREC_SURE_DOLDU',
            aktorRolu: 'ZAMANLAYICI',
            kasaNo: proc.kasa_no,
            sonuc: 'BASARILI',
            ekMeta: { surecNo: proc.surec_no },
          },
          client
        );

        const { rows: activeHeirs } = await client.query(
          `SELECT m.eposta
           FROM mirasci m
           JOIN erisim_yetkisi y ON y.mirasci_no = m.mirasci_no
           WHERE m.kasa_no = $1 AND y.durum = 'AKTIF'`,
          [proc.kasa_no]
        );
        heirEmailsToNotify = activeHeirs.map((h) => h.eposta);
        return true;
      });

      if (opened) {
        summary.openedForClaims += 1;
        // Yetkili mirasçılara içeriksiz bildirim e-postası (BR-06, Tablo 4.10 A3)
        for (const heirEmail of heirEmailsToNotify) {
          await sendTemplatedEmail(
            {
              aliciEposta: heirEmail,
              sablonAnahtari: 'KASA_TALEBE_ACILDI',
              parametreler: {
                sahipEposta: proc.sahip_eposta,
                kisaKod: proc.kisa_kod,
              },
              kasaNo: proc.kasa_no,
            },
            pool
          );
        }
      }
      continue;
    }

    // 7, 14, 21, 28. gün hatırlatmaları (FR-4.5.4, FR-4.5.5)
    const { rows: sentStagesRows } = await pool.query(
      `SELECT kademe FROM surec_hatirlatmasi WHERE surec_no = $1`,
      [proc.surec_no]
    );
    const sentSet = new Set(sentStagesRows.map((r) => r.kademe));

    for (const stage of [7, 14, 21, 28]) {
      if (elapsedDays >= stage && !sentSet.has(stage)) {
        const remainingDays = Math.max(0, APPROVAL_PERIOD_DAYS - elapsedDays);
        const mailRes = await sendTemplatedEmail(
          {
            aliciEposta: proc.sahip_eposta,
            sablonAnahtari: 'YASAM_KANITI_HATIRLATMA',
            parametreler: {
              kisaKod: proc.kisa_kod,
              kademe: stage,
              kalanGun: remainingDays,
              sonTarih: formatIstanbulDate(endDate),
            },
            kasaNo: proc.kasa_no,
            enqueueOnTransient: false,
          },
          pool
        );

        if (!mailRes.accepted) {
          summary.smtpFailures += 1;
          continue;
        }

        try {
          await withTransaction(pool, async (client) => {
            await client.query(
              `INSERT INTO surec_hatirlatmasi (surec_no, kademe, gonderim_zamani, smtp_yanit_kodu)
               VALUES ($1, $2, $3, $4)`,
              [proc.surec_no, stage, now, mailRes.smtpCode]
            );
            await client.query(
              `UPDATE yasam_kaniti_sureci
               SET son_gonderilen_kademe = GREATEST(son_gonderilen_kademe, $2)
               WHERE surec_no = $1`,
              [proc.surec_no, stage]
            );
            await logAudit(
              {
                olayTuru: 'SUREC_KADEME_GONDERILDI',
                aktorRolu: 'ZAMANLAYICI',
                kasaNo: proc.kasa_no,
                sonuc: 'BASARILI',
                ekMeta: { surecNo: proc.surec_no, kademe: stage },
              },
              client
            );
          });
          summary.sentStageReminders += 1;
        } catch (err) {
          if (err?.code !== '23505') {
            logger.error('DMS_KADEME_KAYIT_HATASI', { surecNo: proc.surec_no, stage });
          }
        }
      }
    }
  }

  return summary;
}

export async function runEmailRetries({ pool = cronPool } = {}) {
  return processEmailRetryQueue(pool);
}

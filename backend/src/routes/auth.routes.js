import crypto from 'node:crypto';
import express from 'express';
import argon2 from 'argon2';
import { appPool, withTransaction } from '../config/db.js';
import { env } from '../config/env.js';
import { AppError, tMessage } from '../utils/errors.js';
import { isValidEmail, normalizeEmail } from '../utils/emailNormalize.js';
import { clearSessionCookie, issueSessionCookie, requireAuth } from '../middleware/auth.js';
import { assertNotRateLimited, recordAuthAttempt } from '../middleware/rateLimit.js';
import { logAudit } from '../services/auditService.js';
import { sendTemplatedEmail } from '../services/mailService.js';

const router = express.Router();

// Argon2id v1.3 sunucu parametreleri (RFC 9106, Tablo 2.2)
export const SERVER_ARGON2_OPTIONS = {
  type: argon2.argon2id,
  version: 0x13,
  memoryCost: 65536, // 64 MiB
  timeCost: 3,
  parallelism: 1,
};

function sha256Hex(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function fakeSaltForEmail(eposta) {
  return crypto
    .createHmac('sha256', env.jwtSecret)
    .update(`fake-salt:${eposta}`)
    .digest()
    .subarray(0, 16)
    .toString('base64');
}

// ----------------------------------------------------------------------------
// GET /api/auth/consent/current — Güncel KVKK Aydınlatma Metni (Dİ-6.1.6)
// ----------------------------------------------------------------------------
router.get('/consent/current', async (_req, res, next) => {
  try {
    const { rows } = await appPool.query(
      `SELECT metin_surumu, baslik, icerik, yayin_zamani
       FROM aydinlatma_metni
       WHERE etkin = TRUE
       ORDER BY yayin_zamani DESC
       LIMIT 1`
    );
    if (rows.length === 0) {
      throw new AppError(500, 'GENEL_HATA');
    }
    res.json({
      metinSurumu: rows[0].metin_surumu,
      baslik: rows[0].baslik,
      icerik: rows[0].icerik,
      yayinZamani: rows[0].yayin_zamani,
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// POST /api/auth/register — UC-01 Hesap Oluştur (FR-4.1.1..FR-4.1.4)
// ----------------------------------------------------------------------------
router.post('/register', async (req, res, next) => {
  try {
    const { eposta: rawEmail, girisDogrulayici, istemciTuzu, acikRizaOnayi, metinSurumu } = req.body || {};

    // FR-4.1.1: Açık rıza kutusu zorunlu
    if (acikRizaOnayi !== true) {
      throw new AppError(400, 'AYDINLATMA_ONAYI_GEREKLI');
    }

    const eposta = normalizeEmail(rawEmail);
    if (!isValidEmail(eposta)) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }

    // FR-4.1.3: Sunucu düz parola değil, istemcide türetilen doğrulayıcı ve tuz alır
    if (
      typeof girisDogrulayici !== 'string' ||
      girisDogrulayici.length < 32 ||
      typeof istemciTuzu !== 'string' ||
      istemciTuzu.length < 16
    ) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }

    // Aktif aydınlatma metni sürümünü doğrula (FR-4.1.4)
    const { rows: consentRows } = await appPool.query(
      `SELECT metin_surumu FROM aydinlatma_metni WHERE etkin = TRUE ORDER BY yayin_zamani DESC LIMIT 1`
    );
    if (consentRows.length === 0) {
      throw new AppError(500, 'GENEL_HATA');
    }
    const activeVersion = consentRows[0].metin_surumu;
    const acceptedVersion = metinSurumu === activeVersion ? activeVersion : null;
    if (!acceptedVersion) {
      throw new AppError(400, 'YENI_AYDINLATMA_ONAYI_GEREKLI');
    }

    // Tablo 4.2 A2: E-posta zaten kayıtlıysa yeni hesap açma, aynı bilgilendirmeyi döndür
    const { rows: existing } = await appPool.query(
      `SELECT kullanici_no FROM kullanici WHERE eposta = $1`,
      [eposta]
    );
    if (existing.length > 0) {
      return res.status(201).json({
        mesaj: tMessage('KAYIT_BASARILI'),
        smtpBasarisiz: false,
      });
    }

    const verifierHash = await argon2.hash(girisDogrulayici, SERVER_ARGON2_OPTIONS);
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const kullaniciNo = await withTransaction(appPool, async (client) => {
      const { rows: userRows } = await client.query(
        `INSERT INTO kullanici (eposta, rol, durum, giris_dogrulayici_ozeti, istemci_tuzu)
         VALUES ($1, 'KASA_SAHIBI', 'DOGRULAMA_BEKLIYOR', $2, $3)
         RETURNING kullanici_no`,
        [eposta, verifierHash, istemciTuzu]
      );
      const uNo = userRows[0].kullanici_no;

      // FR-4.1.4: Aydınlatma metni sürüm numarası ve onay zamanı birlikte kaydedilir
      await client.query(
        `INSERT INTO aydinlatma_onayi (kullanici_no, metin_surumu)
         VALUES ($1, $2)`,
        [uNo, acceptedVersion]
      );

      await client.query(
        `INSERT INTO eposta_dogrulama (kullanici_no, belirtec_ozeti, son_gecerlilik)
         VALUES ($1, $2, $3)`,
        [uNo, tokenHash, expiresAt]
      );

      await logAudit(
        {
          olayTuru: 'HESAP_OLUSTURULDU',
          aktorRolu: 'KASA_SAHIBI',
          aktorNo: uNo,
          sonuc: 'BASARILI',
          ekMeta: { aydinlatmaSurumu: acceptedVersion },
        },
        client
      );

      return uNo;
    });

    const dogrulamaLinki = `${env.appBaseUrl}/eposta-dogrula?token=${rawToken}`;
    const mailRes = await sendTemplatedEmail({
      aliciEposta: eposta,
      sablonAnahtari: 'EPOSTA_DOGRULAMA',
      parametreler: { dogrulamaLinki },
      enqueueOnTransient: false,
    });

    // Tablo 4.2 A3: SMTP kabul etmezse hesap DOGRULAMA_BEKLIYOR kalır ve Yeniden Gönder sunulur
    return res.status(201).json({
      mesaj: mailRes.accepted ? tMessage('KAYIT_BASARILI') : tMessage('KAYIT_BASARILI'),
      smtpBasarisiz: !mailRes.accepted,
      ...(env.nodeEnv === 'test' ? { _testDogrulamaToken: rawToken, _testKullaniciNo: kullaniciNo } : {}),
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// POST /api/auth/resend-verification — Tablo 4.2 A3 yeniden gönderim
// ----------------------------------------------------------------------------
router.post('/resend-verification', async (req, res, next) => {
  try {
    const eposta = normalizeEmail(req.body?.eposta);
    if (!isValidEmail(eposta)) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }

    const { rows } = await appPool.query(
      `SELECT kullanici_no, durum FROM kullanici WHERE eposta = $1 AND rol = 'KASA_SAHIBI'`,
      [eposta]
    );

    if (rows.length === 0 || rows[0].durum !== 'DOGRULAMA_BEKLIYOR') {
      return res.json({ mesaj: tMessage('KAYIT_BASARILI'), smtpBasarisiz: false });
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    await appPool.query(
      `INSERT INTO eposta_dogrulama (kullanici_no, belirtec_ozeti, son_gecerlilik)
       VALUES ($1, $2, $3)`,
      [rows[0].kullanici_no, tokenHash, expiresAt]
    );

    const dogrulamaLinki = `${env.appBaseUrl}/eposta-dogrula?token=${rawToken}`;
    const mailRes = await sendTemplatedEmail({
      aliciEposta: eposta,
      sablonAnahtari: 'EPOSTA_DOGRULAMA',
      parametreler: { dogrulamaLinki },
      enqueueOnTransient: false,
    });

    if (!mailRes.accepted) {
      throw new AppError(503, 'SMTP_GONDERIM_HATASI');
    }

    return res.json({
      mesaj: tMessage('KAYIT_BASARILI'),
      smtpBasarisiz: false,
      ...(env.nodeEnv === 'test' ? { _testDogrulamaToken: rawToken } : {}),
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// GET /api/auth/verify-email — Hesabı ETKİN yapar (Tablo 4.2 adım 3)
// ----------------------------------------------------------------------------
router.get('/verify-email', async (req, res, next) => {
  try {
    const rawToken = String(req.query?.token || '');
    if (rawToken.length < 32) {
      throw new AppError(400, 'DOGRULAMA_BAGLANTISI_GECERSIZ');
    }
    const tokenHash = sha256Hex(rawToken);

    await withTransaction(appPool, async (client) => {
      const { rows } = await client.query(
        `SELECT dogrulama_no, kullanici_no, son_gecerlilik, kullanildi
         FROM eposta_dogrulama
         WHERE belirtec_ozeti = $1
         FOR UPDATE`,
        [tokenHash]
      );

      if (rows.length === 0 || rows[0].kullanildi || new Date(rows[0].son_gecerlilik) < new Date()) {
        throw new AppError(400, 'DOGRULAMA_BAGLANTISI_GECERSIZ');
      }

      await client.query(
        `UPDATE eposta_dogrulama SET kullanildi = TRUE WHERE dogrulama_no = $1`,
        [rows[0].dogrulama_no]
      );

      await client.query(
        `UPDATE kullanici SET durum = 'ETKIN' WHERE kullanici_no = $1`,
        [rows[0].kullanici_no]
      );

      await logAudit(
        {
          olayTuru: 'EPOSTA_DOGRULANDI',
          aktorRolu: 'KASA_SAHIBI',
          aktorNo: rows[0].kullanici_no,
          sonuc: 'BASARILI',
        },
        client
      );
    });

    return res.json({ mesaj: tMessage('DOGRULAMA_BASARILI') });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// POST /api/auth/kdf-params — Kasa sahibi istemci KDF tuzu (enumeration-safe)
// ----------------------------------------------------------------------------
router.post('/kdf-params', async (req, res, next) => {
  try {
    const eposta = normalizeEmail(req.body?.eposta);
    if (!isValidEmail(eposta)) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }

    const { rows } = await appPool.query(
      `SELECT istemci_tuzu, rol FROM kullanici WHERE eposta = $1`,
      [eposta]
    );

    if (rows.length > 0 && rows[0].rol === 'KASA_SAHIBI' && rows[0].istemci_tuzu) {
      return res.json({ istemciTuzu: rows[0].istemci_tuzu });
    }

    return res.json({ istemciTuzu: fakeSaltForEmail(eposta) });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// POST /api/auth/login — Kasa Sahibi (girisDogrulayici) veya Yönetici (parola)
// FR-4.1.3, FR-4.1.5, NFR-5.2.1, NFR-5.2.2, Dİ-6.1.6
// ----------------------------------------------------------------------------
router.post('/login', async (req, res, next) => {
  try {
    const { eposta: rawEmail, girisDogrulayici, parola, girisTipi } = req.body || {};
    const eposta = normalizeEmail(rawEmail);
    if (!isValidEmail(eposta)) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }

    // FR-4.1.5 & NFR-5.2.2: 15 dakikada 5 başarısız deneme sonrası 15 dk kilit
    await assertNotRateLimited(eposta, 'PAROLA');

    const { rows } = await appPool.query(
      `SELECT kullanici_no, eposta, rol, durum, giris_dogrulayici_ozeti, oturum_surumu
       FROM kullanici
       WHERE eposta = $1`,
      [eposta]
    );

    if (rows.length === 0) {
      await recordAuthAttempt(eposta, 'PAROLA', false);
      await logAudit({
        olayTuru: 'GIRIS_BASARISIZ',
        aktorRolu: girisTipi === 'YONETICI' ? 'SISTEM_YONETICISI' : 'KASA_SAHIBI',
        sonuc: 'RED',
      });
      throw new AppError(401, 'GIRIS_BASARISIZ');
    }

    const user = rows[0];
    const secretToVerify = user.rol === 'SISTEM_YONETICISI' ? parola : girisDogrulayici;

    if (typeof secretToVerify !== 'string' || secretToVerify.length < 12) {
      await recordAuthAttempt(eposta, 'PAROLA', false);
      await logAudit({
        olayTuru: 'GIRIS_BASARISIZ',
        aktorRolu: user.rol,
        aktorNo: user.kullanici_no,
        sonuc: 'RED',
      });
      throw new AppError(401, 'GIRIS_BASARISIZ');
    }

    const verified = await argon2.verify(user.giris_dogrulayici_ozeti, secretToVerify);
    if (!verified) {
      await recordAuthAttempt(eposta, 'PAROLA', false);
      await logAudit({
        olayTuru: 'GIRIS_BASARISIZ',
        aktorRolu: user.rol,
        aktorNo: user.kullanici_no,
        sonuc: 'RED',
      });
      throw new AppError(401, 'GIRIS_BASARISIZ');
    }

    if (user.durum !== 'ETKIN') {
      throw new AppError(403, 'EPOSTA_DOGRULANMADI');
    }

    await recordAuthAttempt(eposta, 'PAROLA', true);
    await appPool.query(`UPDATE kullanici SET son_giris = NOW() WHERE kullanici_no = $1`, [
      user.kullanici_no,
    ]);

    // Dİ-6.1.6: Yeni sürüm aydınlatma metni kontrolü (Kasa Sahibi için)
    let yeniAydinlatmaGerekli = false;
    let guncelAydinlatma = null;
    if (user.rol === 'KASA_SAHIBI') {
      const { rows: latestConsent } = await appPool.query(
        `SELECT metin_surumu, baslik, icerik
         FROM aydinlatma_metni
         WHERE etkin = TRUE
         ORDER BY yayin_zamani DESC
         LIMIT 1`
      );
      if (latestConsent.length > 0) {
        const { rows: accepted } = await appPool.query(
          `SELECT 1 FROM aydinlatma_onayi WHERE kullanici_no = $1 AND metin_surumu = $2`,
          [user.kullanici_no, latestConsent[0].metin_surumu]
        );
        if (accepted.length === 0) {
          yeniAydinlatmaGerekli = true;
          guncelAydinlatma = {
            metinSurumu: latestConsent[0].metin_surumu,
            baslik: latestConsent[0].baslik,
            icerik: latestConsent[0].icerik,
          };
        }
      }
    }

    issueSessionCookie(res, {
      rol: user.rol,
      kullaniciNo: user.kullanici_no,
      eposta: user.eposta,
      oturumSurumu: user.oturum_surumu,
    });

    await logAudit({
      olayTuru: 'GIRIS_BASARILI',
      aktorRolu: user.rol,
      aktorNo: user.kullanici_no,
      sonuc: 'BASARILI',
    });

    return res.json({
      kullanici: {
        kullaniciNo: user.kullanici_no,
        eposta: user.eposta,
        rol: user.rol,
      },
      yeniAydinlatmaGerekli,
      guncelAydinlatma,
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// POST /api/auth/consent/accept — Dİ-6.1.6 yeni sürüm aydınlatma metni onayı
// ----------------------------------------------------------------------------
router.post('/consent/accept', requireAuth, async (req, res, next) => {
  try {
    if (req.user.rol !== 'KASA_SAHIBI') {
      throw new AppError(403, 'YETKISIZ_ERISIM');
    }
    const { metinSurumu } = req.body || {};
    const { rows } = await appPool.query(
      `SELECT metin_surumu FROM aydinlatma_metni WHERE metin_surumu = $1 AND etkin = TRUE`,
      [metinSurumu]
    );
    if (rows.length === 0) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }
    await appPool.query(
      `INSERT INTO aydinlatma_onayi (kullanici_no, metin_surumu)
       VALUES ($1, $2)
       ON CONFLICT (kullanici_no, metin_surumu) DO NOTHING`,
      [req.user.kullaniciNo, metinSurumu]
    );
    await logAudit({
      olayTuru: 'AYDINLATMA_ONAYLANDI',
      aktorRolu: 'KASA_SAHIBI',
      aktorNo: req.user.kullaniciNo,
      sonuc: 'BASARILI',
      ekMeta: { aydinlatmaSurumu: metinSurumu },
    });
    res.json({ onaylandi: true, metinSurumu });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// POST /api/auth/otp/request — FR-4.7.1: Mirasçı / Güvenilir Kişi 6 haneli OTP
// ----------------------------------------------------------------------------
router.post('/otp/request', async (req, res, next) => {
  try {
    const eposta = normalizeEmail(req.body?.eposta);
    const rol = req.body?.rol;
    if (!isValidEmail(eposta) || !['MIRASCI', 'GUVENILIR_KISI'].includes(rol)) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }

    // Adres gerçekten kayıtlı mı?
    const table = rol === 'MIRASCI' ? 'mirasci' : 'guvenilir_kisi';
    const { rows: found } = await appPool.query(
      `SELECT 1 FROM ${table} WHERE eposta = $1 LIMIT 1`,
      [eposta]
    );

    if (found.length === 0) {
      // Adres sayımını engellemek için aynı mesajı döndür
      return res.json({ mesaj: tMessage('OTP_GONDERILDI') });
    }

    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const codeHash = sha256Hex(code);
    // FR-4.7.1: 10 dakika geçerli
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    await appPool.query(
      `INSERT INTO otp_kodu (eposta, hedef_rol, kod_ozeti, son_gecerlilik)
       VALUES ($1, $2, $3, $4)`,
      [eposta, rol, codeHash, expiresAt]
    );

    await sendTemplatedEmail({
      aliciEposta: eposta,
      sablonAnahtari: 'PORTAL_OTP',
      parametreler: { otpKodu: code },
    });

    return res.json({
      mesaj: tMessage('OTP_GONDERILDI'),
      ...(env.nodeEnv === 'test' ? { _testOtpKodu: code } : {}),
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// POST /api/auth/otp/verify — FR-4.7.1 & NFR-5.2.2 OTP doğrulama
// ----------------------------------------------------------------------------
router.post('/otp/verify', async (req, res, next) => {
  try {
    const eposta = normalizeEmail(req.body?.eposta);
    const rol = req.body?.rol;
    const kod = String(req.body?.kod || '').trim();

    if (!isValidEmail(eposta) || !['MIRASCI', 'GUVENILIR_KISI'].includes(rol) || !/^\d{6}$/.test(kod)) {
      throw new AppError(400, 'OTP_GECERSIZ');
    }

    await assertNotRateLimited(eposta, 'OTP');

    const codeHash = sha256Hex(kod);
    const verified = await withTransaction(appPool, async (client) => {
      const { rows } = await client.query(
        `SELECT otp_no, son_gecerlilik, kullanildi
         FROM otp_kodu
         WHERE eposta = $1 AND hedef_rol = $2 AND kod_ozeti = $3
         ORDER BY olusturma_zamani DESC
         LIMIT 1
         FOR UPDATE`,
        [eposta, rol, codeHash]
      );

      if (rows.length === 0 || rows[0].kullanildi || new Date(rows[0].son_gecerlilik) < new Date()) {
        return false;
      }

      await client.query(`UPDATE otp_kodu SET kullanildi = TRUE WHERE otp_no = $1`, [rows[0].otp_no]);
      return true;
    });

    if (!verified) {
      await recordAuthAttempt(eposta, 'OTP', false);
      await logAudit({
        olayTuru: 'GIRIS_BASARISIZ',
        aktorRolu: rol,
        sonuc: 'RED_OTP',
      });
      throw new AppError(401, 'OTP_GECERSIZ');
    }

    await recordAuthAttempt(eposta, 'OTP', true);

    issueSessionCookie(res, {
      rol,
      eposta,
      authMethod: 'OTP',
    });

    await logAudit({
      olayTuru: 'GIRIS_BASARILI',
      aktorRolu: rol,
      sonuc: 'BASARILI',
    });

    return res.json({
      kullanici: {
        eposta,
        rol,
      },
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// GET /api/auth/me & POST /api/auth/logout
// ----------------------------------------------------------------------------
router.get('/me', requireAuth, async (req, res, next) => {
  try {
    let yeniAydinlatmaGerekli = false;
    let guncelAydinlatma = null;

    if (req.user.rol === 'KASA_SAHIBI') {
      const { rows: latest } = await appPool.query(
        `SELECT metin_surumu, baslik, icerik FROM aydinlatma_metni WHERE etkin = TRUE ORDER BY yayin_zamani DESC LIMIT 1`
      );
      if (latest.length > 0) {
        const { rows: acc } = await appPool.query(
          `SELECT 1 FROM aydinlatma_onayi WHERE kullanici_no = $1 AND metin_surumu = $2`,
          [req.user.kullaniciNo, latest[0].metin_surumu]
        );
        if (acc.length === 0) {
          yeniAydinlatmaGerekli = true;
          guncelAydinlatma = {
            metinSurumu: latest[0].metin_surumu,
            baslik: latest[0].baslik,
            icerik: latest[0].icerik,
          };
        }
      }
    }

    res.json({
      kullanici: {
        kullaniciNo: req.user.kullaniciNo || null,
        eposta: req.user.eposta,
        rol: req.user.rol,
      },
      yeniAydinlatmaGerekli,
      guncelAydinlatma,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/logout', (req, res) => {
  clearSessionCookie(res);
  res.json({ cikis: true });
});

export default router;

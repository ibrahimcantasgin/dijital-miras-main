import express from 'express';
import argon2 from 'argon2';
import { appPool, withTransaction } from '../config/db.js';
import { issueSessionCookie, requireAuth } from '../middleware/auth.js';
import { requireRoles } from '../middleware/rbac.js';
import { AppError, tMessage } from '../utils/errors.js';
import { addDaysUtc, formatIstanbulDate } from '../utils/time.js';
import { logAudit } from '../services/auditService.js';
import { assertVaultNotLocked } from '../services/vaultStateService.js';
import { SERVER_ARGON2_OPTIONS } from './auth.routes.js';
import { assertNotRateLimited, recordAuthAttempt } from '../middleware/rateLimit.js';

const router = express.Router();
router.use(requireAuth, requireRoles('KASA_SAHIBI'));

const ALLOWED_INTERVALS = new Set([30, 60, 90, 180]);

// ----------------------------------------------------------------------------
// PATCH /api/security/vaults/:kasaNo/interval — UC-08 Yaşam Kanıtı Aralığı
// FR-4.6.1 (30, 60, 90, 180 gün), FR-4.6.2 (kilitliyken HTTP 409)
// ----------------------------------------------------------------------------
router.patch('/vaults/:kasaNo/interval', async (req, res, next) => {
  try {
    const kasaNo = Number(req.params.kasaNo);
    const aralikGun = Number(req.body?.aralikGun);

    if (!Number.isInteger(kasaNo)) throw new AppError(400, 'GECERSIZ_ISTEK');
    // FR-4.6.1: Yalnız 30, 60, 90 veya 180 gün kabul edilir
    if (!ALLOWED_INTERVALS.has(aralikGun)) {
      throw new AppError(400, 'GECERSIZ_ARALIK');
    }

    const updated = await withTransaction(appPool, async (client) => {
      const { rows } = await client.query(
        `SELECT kasa_no, sahip_no, durum, son_yasam_kaniti
         FROM dijital_kasa
         WHERE kasa_no = $1
         FOR UPDATE`,
        [kasaNo]
      );
      if (rows.length === 0) throw new AppError(404, 'KASA_BULUNAMADI');
      if (rows[0].sahip_no !== req.user.kullaniciNo) throw new AppError(403, 'KASA_YETKISIZ');

      // FR-4.6.2 & BR-09: Kasa kilitliyken HTTP 409
      assertVaultNotLocked(rows[0]);

      await client.query(
        `UPDATE dijital_kasa SET yasam_kaniti_araligi_gun = $2 WHERE kasa_no = $1`,
        [kasaNo, aralikGun]
      );

      await logAudit(
        {
          olayTuru: 'ARALIK_GUNCELLENDI',
          aktorRolu: 'KASA_SAHIBI',
          aktorNo: req.user.kullaniciNo,
          kasaNo,
          sonuc: 'BASARILI',
          ekMeta: { aralikGun },
        },
        client
      );

      return {
        yasamKanitiAraligiGun: aralikGun,
        sonrakiSonTarihIstanbul: formatIstanbulDate(addDaysUtc(rows[0].son_yasam_kaniti, aralikGun)),
      };
    });

    res.json(updated);
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// POST /api/security/change-password — UC-08 Ana Parola Değişikliği
// FR-4.6.3: Mevcut ana parola doğrulanmadan kabul edilmez
// FR-4.6.4: Sahibin tüm kasa anahtarları tarayıcıda yeniden sarmalanır
// FR-4.6.5: Yeni doğrulayıcı özeti ve sarmalanmış anahtarlar TEK DB işleminde kaydedilir,
//           diğer oturumlar oturum_surumu artırılarak kapatılır.
// ----------------------------------------------------------------------------
router.post('/change-password', async (req, res, next) => {
  try {
    const {
      mevcutDogrulayici,
      yeniDogrulayici,
      yeniIstemciTuzu,
      sarmalanmisKasalar, // [{ kasaNo, sarmalanmisKasaAnahtari }]
    } = req.body || {};

    if (
      typeof mevcutDogrulayici !== 'string' ||
      mevcutDogrulayici.length < 32 ||
      typeof yeniDogrulayici !== 'string' ||
      yeniDogrulayici.length < 32 ||
      typeof yeniIstemciTuzu !== 'string' ||
      yeniIstemciTuzu.length < 16 ||
      !Array.isArray(sarmalanmisKasalar)
    ) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }

    await assertNotRateLimited(req.user.eposta, 'PAROLA');

    const { rows: userRows } = await appPool.query(
      `SELECT kullanici_no, eposta, giris_dogrulayici_ozeti
       FROM kullanici
       WHERE kullanici_no = $1`,
      [req.user.kullaniciNo]
    );
    if (userRows.length === 0) throw new AppError(401, 'OTURUM_GEREKLI');

    // FR-4.6.3: Mevcut ana parola doğrulaması
    const verified = await argon2.verify(userRows[0].giris_dogrulayici_ozeti, mevcutDogrulayici);
    if (!verified) {
      await recordAuthAttempt(req.user.eposta, 'PAROLA', false);
      throw new AppError(401, 'MEVCUT_PAROLA_HATALI');
    }
    await recordAuthAttempt(req.user.eposta, 'PAROLA', true);

    const yeniOzet = await argon2.hash(yeniDogrulayici, SERVER_ARGON2_OPTIONS);

    // FR-4.6.5: Tek atomik veritabanı işlemi (hata olursa eski parola ve eski sarmalanmış anahtarlar kalır!)
    const newSessionVersion = await withTransaction(appPool, async (client) => {
      const { rows: ownedVaults } = await client.query(
        `SELECT kasa_no FROM dijital_kasa WHERE sahip_no = $1 FOR UPDATE`,
        [req.user.kullaniciNo]
      );

      const providedMap = new Map(sarmalanmisKasalar.map((v) => [Number(v.kasaNo), v.sarmalanmisKasaAnahtari]));
      if (ownedVaults.length !== providedMap.size) {
        throw new AppError(400, 'GECERSIZ_ISTEK');
      }

      for (const v of ownedVaults) {
        const wrappedB64 = providedMap.get(v.kasa_no);
        if (typeof wrappedB64 !== 'string' || wrappedB64.length < 44) {
          throw new AppError(400, 'GECERSIZ_ISTEK');
        }
        const wrappedBuf = Buffer.from(wrappedB64, 'base64');
        await client.query(
          `UPDATE dijital_kasa SET sarmalanmis_kasa_anahtari = $2 WHERE kasa_no = $1 AND sahip_no = $3`,
          [v.kasa_no, wrappedBuf, req.user.kullaniciNo]
        );
      }

      const { rows: uRows } = await client.query(
        `UPDATE kullanici
         SET giris_dogrulayici_ozeti = $2,
             istemci_tuzu = $3,
             oturum_surumu = oturum_surumu + 1
         WHERE kullanici_no = $1
         RETURNING oturum_surumu`,
        [req.user.kullaniciNo, yeniOzet, yeniIstemciTuzu]
      );

      await logAudit(
        {
          olayTuru: 'PAROLA_DEGISTIRILDI',
          aktorRolu: 'KASA_SAHIBI',
          aktorNo: req.user.kullaniciNo,
          sonuc: 'BASARILI',
          ekMeta: { yenidenSarmalananKasa: ownedVaults.length },
        },
        client
      );

      return uRows[0].oturum_surumu;
    });

    // Mevcut oturumu yeni sürümle yenile; diğer tüm oturumlar otomatik geçersiz!
    issueSessionCookie(res, {
      rol: 'KASA_SAHIBI',
      kullaniciNo: req.user.kullaniciNo,
      eposta: req.user.eposta,
      oturumSurumu: newSessionVersion,
    });

    res.json({ mesaj: tMessage('PAROLA_DEGISTIRILDI') });
  } catch (err) {
    next(err);
  }
});

export default router;

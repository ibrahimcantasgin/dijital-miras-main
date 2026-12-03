import express from 'express';
import argon2 from 'argon2';
import { appPool, withTransaction } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { requireRoles } from '../middleware/rbac.js';
import { AppError, tMessage } from '../utils/errors.js';
import { addDaysUtc, diffWholeDaysUtc, formatIstanbulDate, formatIstanbulDateTime } from '../utils/time.js';
import { logAudit } from '../services/auditService.js';
import { sendTemplatedEmail } from '../services/mailService.js';
import { APPROVAL_PERIOD_DAYS, REMINDER_STAGES } from '../services/dmsService.js';
import { assertNotRateLimited, recordAuthAttempt } from '../middleware/rateLimit.js';

const router = express.Router();
router.use(requireAuth, requireRoles('KASA_SAHIBI'));

// ----------------------------------------------------------------------------
// GET /api/vaults/:kasaNo/life-proof — Kasa yaşam kanıtı & kademe çizelgesi (Şekil 3.4)
// ----------------------------------------------------------------------------
router.get('/:kasaNo/life-proof', async (req, res, next) => {
  try {
    const kasaNo = Number(req.params.kasaNo);
    if (!Number.isInteger(kasaNo)) throw new AppError(400, 'GECERSIZ_ISTEK');

    const { rows: kasaRows } = await appPool.query(
      `SELECT kasa_no, sahip_no, kisa_kod, durum, yasam_kaniti_araligi_gun, son_yasam_kaniti
       FROM dijital_kasa
       WHERE kasa_no = $1`,
      [kasaNo]
    );
    if (kasaRows.length === 0) throw new AppError(404, 'KASA_BULUNAMADI');
    if (kasaRows[0].sahip_no !== req.user.kullaniciNo) throw new AppError(403, 'KASA_YETKISIZ');

    const kasa = kasaRows[0];
    const { rows: procRows } = await appPool.query(
      `SELECT surec_no, durum, baslangic, son_gonderilen_kademe, kapanis_zamani
       FROM yasam_kaniti_sureci
       WHERE kasa_no = $1 AND durum IN ('SURUYOR', 'SURE_DOLDU')
       ORDER BY baslangic DESC
       LIMIT 1`,
      [kasaNo]
    );

    let acikSurec = null;
    if (procRows.length > 0) {
      const p = procRows[0];
      const { rows: remRows } = await appPool.query(
        `SELECT kademe, gonderim_zamani FROM surec_hatirlatmasi WHERE surec_no = $1 ORDER BY kademe ASC`,
        [p.surec_no]
      );
      const sentMap = new Map(remRows.map((r) => [r.kademe, r.gonderim_zamani]));
      const bitis = addDaysUtc(p.baslangic, APPROVAL_PERIOD_DAYS);
      const kalanGun = Math.max(0, APPROVAL_PERIOD_DAYS - diffWholeDaysUtc(p.baslangic, new Date()));

      acikSurec = {
        surecNo: p.surec_no,
        durum: p.durum,
        baslangicUtc: p.baslangic,
        baslangicIstanbul: formatIstanbulDateTime(p.baslangic),
        bitisTarihiIstanbul: formatIstanbulDate(bitis),
        kalanGun,
        gonderilenSayisi: remRows.length,
        bekleyenSayisi: REMINDER_STAGES.length - remRows.length,
        kademeler: REMINDER_STAGES.map((k) => ({
          gun: k,
          gonderildi: sentMap.has(k),
          gonderimZamaniIstanbul: sentMap.has(k) ? formatIstanbulDateTime(sentMap.get(k)) : null,
        })),
      };
    }

    const sonrakiSonTarih = addDaysUtc(kasa.son_yasam_kaniti, kasa.yasam_kaniti_araligi_gun);

    res.json({
      kasaNo: kasa.kasa_no,
      kisaKod: kasa.kisa_kod,
      kasaDurum: kasa.durum,
      yasamKanitiAraligiGun: kasa.yasam_kaniti_araligi_gun,
      sonYasamKanitiUtc: kasa.son_yasam_kaniti,
      sonYasamKanitiIstanbul: formatIstanbulDateTime(kasa.son_yasam_kaniti),
      sonrakiSonTarihIstanbul: formatIstanbulDate(sonrakiSonTarih),
      acikSurec,
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// POST /api/vaults/:kasaNo/life-proof/confirm — UC-07 "Hayattayım — Süreci Durdur"
// FR-4.5.6: Ana parolayla yeniden kimlik doğrulama ZORUNLU (yalnız linkle onay reddedilir!)
// FR-4.5.7: Açık süreç -> SAHIP_TARAFINDAN_IPTAL, kasa -> HAZIR
// FR-4.5.8: Kasanın tüm açık talepleri -> IPTAL
// FR-4.5.9: İPTAL olan taleplerin şifreli parça sunumları SİLİNİR
// Dİ-6.1.4: Satır kilitli (FOR UPDATE) tek atomik veritabanı işlemi
// ----------------------------------------------------------------------------
router.post('/:kasaNo/life-proof/confirm', async (req, res, next) => {
  try {
    const kasaNo = Number(req.params.kasaNo);
    if (!Number.isInteger(kasaNo)) throw new AppError(400, 'GECERSIZ_ISTEK');

    const { girisDogrulayici } = req.body || {};
    // FR-4.5.6: Yeniden kimlik doğrulama olmadan onay kesinlikle reddedilir
    if (typeof girisDogrulayici !== 'string' || girisDogrulayici.length < 32) {
      throw new AppError(401, 'MEVCUT_PAROLA_HATALI');
    }

    await assertNotRateLimited(req.user.eposta, 'PAROLA');

    const { rows: userRows } = await appPool.query(
      `SELECT giris_dogrulayici_ozeti FROM kullanici WHERE kullanici_no = $1`,
      [req.user.kullaniciNo]
    );
    if (userRows.length === 0) throw new AppError(401, 'OTURUM_GEREKLI');

    const ok = await argon2.verify(userRows[0].giris_dogrulayici_ozeti, girisDogrulayici);
    if (!ok) {
      await recordAuthAttempt(req.user.eposta, 'PAROLA', false);
      throw new AppError(401, 'MEVCUT_PAROLA_HATALI');
    }
    await recordAuthAttempt(req.user.eposta, 'PAROLA', true);

    const outcome = await withTransaction(appPool, async (client) => {
      // Dİ-6.1.4: Satır kilitli geçiş (süre dolması ile eşzamanlı gelirse yalnız biri uygulanır)
      const { rows: kasaRows } = await client.query(
        `SELECT kasa_no, sahip_no, kisa_kod, durum, yasam_kaniti_araligi_gun
         FROM dijital_kasa
         WHERE kasa_no = $1
         FOR UPDATE`,
        [kasaNo]
      );
      if (kasaRows.length === 0) throw new AppError(404, 'KASA_BULUNAMADI');
      if (kasaRows[0].sahip_no !== req.user.kullaniciNo) throw new AppError(403, 'KASA_YETKISIZ');

      const kasa = kasaRows[0];
      const now = new Date();
      let cancelledProcess = false;
      let cancelledClaimsCount = 0;
      let deletedSharesCount = 0;
      const notifyEmails = new Set();

      // Açık süreci kilitle ve iptal et (FR-4.5.7)
      const { rows: procRows } = await client.query(
        `SELECT surec_no, durum
         FROM yasam_kaniti_sureci
         WHERE kasa_no = $1 AND durum IN ('SURUYOR', 'SURE_DOLDU')
         FOR UPDATE`,
        [kasaNo]
      );

      if (procRows.length > 0) {
        cancelledProcess = true;
        const surecNo = procRows[0].surec_no;

        await client.query(
          `UPDATE yasam_kaniti_sureci
           SET durum = 'SAHIP_TARAFINDAN_IPTAL', kapanis_zamani = $2
           WHERE surec_no = $1`,
          [surecNo, now]
        );

        // FR-4.5.8: Kasanın açık taleplerini İPTAL yap
        const { rows: cancelledClaims } = await client.query(
          `UPDATE miras_erisim_talebi
           SET durum = 'IPTAL'
           WHERE kasa_no = $1 AND durum IN ('PARCA_BEKLIYOR', 'ERISIME_HAZIR')
           RETURNING talep_no, mirasci_no`,
          [kasaNo]
        );
        cancelledClaimsCount = cancelledClaims.length;

        if (cancelledClaims.length > 0) {
          const claimIds = cancelledClaims.map((c) => c.talep_no);

          // FR-4.5.9: İPTAL olan taleplerin şifreli parça sunumlarını SİL!
          const delRes = await client.query(
            `DELETE FROM parca_sunumu WHERE talep_no = ANY($1::int[])`,
            [claimIds]
          );
          deletedSharesCount = delRes.rowCount;

          // İlgili mirasçı ve güvenilir kişilere "süreç durduruldu" e-postası için adresleri topla
          const { rows: heirEmails } = await client.query(
            `SELECT eposta FROM mirasci WHERE mirasci_no = ANY($1::int[])`,
            [cancelledClaims.map((c) => c.mirasci_no)]
          );
          heirEmails.forEach((r) => notifyEmails.add(r.eposta));

          const { rows: guardianEmails } = await client.query(
            `SELECT DISTINCT g.eposta
             FROM guvenilir_kisi g
             JOIN anahtar_parcasi p ON p.kisi_no = g.kisi_no
             WHERE p.kasa_no = $1 AND p.durum = 'DAGITILDI'`,
            [kasaNo]
          );
          guardianEmails.forEach((r) => notifyEmails.add(r.eposta));
        }
      }

      // Kasayı yeniden HAZIR yap (ONAY_SURECINDE veya TALEBE_ACIK ise; TASLAK ise TASLAK kalır)
      const nextVaultStatus =
        kasa.durum === 'ONAY_SURECINDE' || kasa.durum === 'TALEBE_ACIK' ? 'HAZIR' : kasa.durum;

      await client.query(
        `UPDATE dijital_kasa
         SET durum = $2, son_yasam_kaniti = $3
         WHERE kasa_no = $1`,
        [kasaNo, nextVaultStatus, now]
      );

      await logAudit(
        {
          olayTuru: cancelledProcess ? 'SUREC_SAHIP_IPTAL' : 'YASAM_KANITI_ONAYLANDI',
          aktorRolu: 'KASA_SAHIBI',
          aktorNo: req.user.kullaniciNo,
          kasaNo,
          sonuc: 'BASARILI',
          ekMeta: {
            iptalEdilenTalep: cancelledClaimsCount,
            silinenSunum: deletedSharesCount,
          },
        },
        client
      );

      const nextDeadline = addDaysUtc(now, kasa.yasam_kaniti_araligi_gun);
      return {
        kisaKod: kasa.kisa_kod,
        kasaDurum: nextVaultStatus,
        sonYasamKanitiUtc: now,
        sonrakiSonTarihIstanbul: formatIstanbulDate(nextDeadline),
        iptalEdilenTalepSayisi: cancelledClaimsCount,
        silinenSunumSayisi: deletedSharesCount,
        notifyEmails: Array.from(notifyEmails),
      };
    });

    // Tablo 4.10 A4: İlgililere "süreç durduruldu" e-postası gönder
    for (const email of outcome.notifyEmails) {
      await sendTemplatedEmail({
        aliciEposta: email,
        sablonAnahtari: 'SUREC_SAHIP_IPTAL',
        parametreler: { kisaKod: outcome.kisaKod },
        kasaNo,
      });
    }

    res.json({
      mesaj: tMessage('YASAM_KANITI_ONAYLANDI'),
      kasaDurum: outcome.kasaDurum,
      sonYasamKanitiUtc: outcome.sonYasamKanitiUtc,
      sonrakiSonTarihIstanbul: outcome.sonrakiSonTarihIstanbul,
      iptalEdilenTalepSayisi: outcome.iptalEdilenTalepSayisi,
      silinenSunumSayisi: outcome.silinenSunumSayisi,
    });
  } catch (err) {
    next(err);
  }
});

export default router;

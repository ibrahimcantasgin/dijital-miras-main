import express from 'express';
import { appPool, withTransaction } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { requireRoles } from '../middleware/rbac.js';
import { AppError } from '../utils/errors.js';
import { isValidEmail, normalizeEmail } from '../utils/emailNormalize.js';
import { formatIstanbulDateTime } from '../utils/time.js';
import { logAudit } from '../services/auditService.js';
import { sendTemplatedEmail } from '../services/mailService.js';
import { assertVaultNotLocked, recalculateVaultReadiness } from '../services/vaultStateService.js';

const router = express.Router();

router.use(requireAuth, requireRoles('KASA_SAHIBI'));

async function assertOwnedVault(client, kasaNo, sahipNo) {
  const { rows } = await client.query(
    `SELECT kasa_no, sahip_no, kisa_kod, durum FROM dijital_kasa WHERE kasa_no = $1`,
    [kasaNo]
  );
  if (rows.length === 0) throw new AppError(404, 'KASA_BULUNAMADI');
  // FR-4.3.4 & BR-01: Kasa sahibi dışındaki kullanıcı HTTP 403 alır
  if (rows[0].sahip_no !== sahipNo) {
    await logAudit({
      olayTuru: 'YETKISIZ_ERISIM_DENEMESI',
      aktorRolu: 'KASA_SAHIBI',
      aktorNo: sahipNo,
      kasaNo,
      sonuc: 'RED_403',
    });
    throw new AppError(403, 'KASA_YETKISIZ');
  }
  return rows[0];
}

// ----------------------------------------------------------------------------
// GET /api/vaults/:kasaNo/heirs — Mirasçıları ve yetki durumlarını listele
// ----------------------------------------------------------------------------
router.get('/:kasaNo/heirs', async (req, res, next) => {
  try {
    const kasaNo = Number(req.params.kasaNo);
    if (!Number.isInteger(kasaNo)) throw new AppError(400, 'GECERSIZ_ISTEK');

    await assertOwnedVault(appPool, kasaNo, req.user.kullaniciNo);

    const { rows } = await appPool.query(
      `SELECT m.mirasci_no, m.eposta, m.sifreli_ad_soyad, m.bildirim_durumu, m.olusturma_zamani,
              y.durum AS yetki_durumu, y.verilme_zamani, y.geri_alinma_zamani
       FROM mirasci m
       JOIN erisim_yetkisi y ON y.mirasci_no = m.mirasci_no
       WHERE m.kasa_no = $1
       ORDER BY m.olusturma_zamani ASC`,
      [kasaNo]
    );

    res.json({
      mirascilar: rows.map((r) => ({
        mirasciNo: r.mirasci_no,
        eposta: r.eposta,
        sifreliAdSoyad: r.sifreli_ad_soyad.toString('base64'),
        bildirimDurumu: r.bildirim_durumu,
        yetkiDurumu: r.yetki_durumu,
        verilmeZamaniIstanbul: r.verilme_zamani ? formatIstanbulDateTime(r.verilme_zamani) : null,
        geriAlinmaZamaniIstanbul: r.geri_alinma_zamani ? formatIstanbulDateTime(r.geri_alinma_zamani) : null,
      })),
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// POST /api/vaults/:kasaNo/heirs — UC-04 Mirasçı Belirle
// FR-4.3.1, FR-4.3.2, FR-4.3.3, FR-4.3.4, FR-4.3.7, Dİ-6.1.8, Dİ-6.1.11
// ----------------------------------------------------------------------------
router.post('/:kasaNo/heirs', async (req, res, next) => {
  try {
    const kasaNo = Number(req.params.kasaNo);
    if (!Number.isInteger(kasaNo)) throw new AppError(400, 'GECERSIZ_ISTEK');

    const eposta = normalizeEmail(req.body?.eposta);
    const sifreliAdSoyad = req.body?.sifreliAdSoyad;

    // FR-4.3.1: Ad soyad (şifreli) ve e-posta zorunlu
    if (!isValidEmail(eposta) || typeof sifreliAdSoyad !== 'string' || sifreliAdSoyad.length < 28) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }
    const encNameBuf = Buffer.from(sifreliAdSoyad, 'base64');

    const { kasa, mirasci } = await withTransaction(appPool, async (client) => {
      const vault = await assertOwnedVault(client, kasaNo, req.user.kullaniciNo);
      // FR-4.3.7 & BR-09: Kilitliyken HTTP 409
      assertVaultNotLocked(vault);

      // FR-4.3.2 & Dİ-6.1.11: Aynı kasada aynı e-posta (ASCII küçük harf) reddedilir
      const { rows: dup } = await client.query(
        `SELECT 1 FROM mirasci WHERE kasa_no = $1 AND eposta = $2`,
        [kasaNo, eposta]
      );
      if (dup.length > 0) {
        throw new AppError(409, 'MIRASCI_ZATEN_KAYITLI');
      }

      const { rows: mRows } = await client.query(
        `INSERT INTO mirasci (kasa_no, eposta, sifreli_ad_soyad, bildirim_durumu)
         VALUES ($1, $2, $3, 'BEKLIYOR')
         RETURNING mirasci_no, eposta, sifreli_ad_soyad, olusturma_zamani`,
        [kasaNo, eposta, encNameBuf]
      );

      // Başlangıç yetkisi YOK (UC-05 ile ayrı veya onaylı verilir — Tablo 4.1)
      await client.query(
        `INSERT INTO erisim_yetkisi (mirasci_no, kasa_no, durum)
         VALUES ($1, $2, 'YOK')`,
        [mRows[0].mirasci_no, kasaNo]
      );

      await logAudit(
        {
          olayTuru: 'MIRASCI_EKLENDI',
          aktorRolu: 'KASA_SAHIBI',
          aktorNo: req.user.kullaniciNo,
          kasaNo,
          sonuc: 'BASARILI',
        },
        client
      );

      return { kasa: vault, mirasci: mRows[0] };
    });

    // FR-4.3.3 & Dİ-6.1.8: Kasa içeriği içermeyen, kim tarafından kaydedildiği ve aydınlatma bağlantılı e-posta
    const mailRes = await sendTemplatedEmail({
      aliciEposta: eposta,
      sablonAnahtari: 'MIRASCI_BILGILENDIRME',
      parametreler: {
        sahipEposta: req.user.eposta,
        kisaKod: kasa.kisa_kod,
      },
      kasaNo,
    });

    const bildirimDurumu = mailRes.accepted ? 'GONDERILDI' : 'GONDERILEMEDI';
    await appPool.query(`UPDATE mirasci SET bildirim_durumu = $2 WHERE mirasci_no = $1`, [
      mirasci.mirasci_no,
      bildirimDurumu,
    ]);

    res.status(201).json({
      mirasci: {
        mirasciNo: mirasci.mirasci_no,
        eposta: mirasci.eposta,
        sifreliAdSoyad: mirasci.sifreli_ad_soyad.toString('base64'),
        bildirimDurumu,
        yetkiDurumu: 'YOK',
      },
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// POST /api/vaults/:kasaNo/heirs/:mirasciNo/resend-notification — Bildirim tekrarı (Şekil 3.2)
// ----------------------------------------------------------------------------
router.post('/:kasaNo/heirs/:mirasciNo/resend-notification', async (req, res, next) => {
  try {
    const kasaNo = Number(req.params.kasaNo);
    const mirasciNo = Number(req.params.mirasciNo);
    const kasa = await assertOwnedVault(appPool, kasaNo, req.user.kullaniciNo);

    const { rows } = await appPool.query(
      `SELECT eposta FROM mirasci WHERE mirasci_no = $1 AND kasa_no = $2`,
      [mirasciNo, kasaNo]
    );
    if (rows.length === 0) throw new AppError(404, 'MIRASCI_BULUNAMADI');

    const mailRes = await sendTemplatedEmail({
      aliciEposta: rows[0].eposta,
      sablonAnahtari: 'MIRASCI_BILGILENDIRME',
      parametreler: {
        sahipEposta: req.user.eposta,
        kisaKod: kasa.kisa_kod,
      },
      kasaNo,
    });

    const bildirimDurumu = mailRes.accepted ? 'GONDERILDI' : 'GONDERILEMEDI';
    await appPool.query(`UPDATE mirasci SET bildirim_durumu = $2 WHERE mirasci_no = $1`, [
      mirasciNo,
      bildirimDurumu,
    ]);

    res.json({ bildirimDurumu });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// PATCH /api/vaults/:kasaNo/heirs/:mirasciNo/permission — UC-05 Kasa Erişim Yetkisi Ata / Geri Al
// FR-4.3.5, FR-4.3.6, FR-4.3.7, BR-01, BR-02, BR-10
// ----------------------------------------------------------------------------
router.patch('/:kasaNo/heirs/:mirasciNo/permission', async (req, res, next) => {
  try {
    const kasaNo = Number(req.params.kasaNo);
    const mirasciNo = Number(req.params.mirasciNo);
    const { durum } = req.body || {};

    if (!Number.isInteger(kasaNo) || !Number.isInteger(mirasciNo) || !['AKTIF', 'GERI_ALINDI'].includes(durum)) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }

    const result = await withTransaction(appPool, async (client) => {
      const kasa = await assertOwnedVault(client, kasaNo, req.user.kullaniciNo);
      assertVaultNotLocked(kasa);

      const { rows: permRows } = await client.query(
        `SELECT yetki_no, durum FROM erisim_yetkisi WHERE mirasci_no = $1 AND kasa_no = $2 FOR UPDATE`,
        [mirasciNo, kasaNo]
      );
      if (permRows.length === 0) throw new AppError(404, 'MIRASCI_BULUNAMADI');

      if (durum === 'AKTIF') {
        await client.query(
          `UPDATE erisim_yetkisi SET durum = 'AKTIF', verilme_zamani = NOW() WHERE yetki_no = $1`,
          [permRows[0].yetki_no]
        );
      } else {
        await client.query(
          `UPDATE erisim_yetkisi SET durum = 'GERI_ALINDI', geri_alinma_zamani = NOW() WHERE yetki_no = $1`,
          [permRows[0].yetki_no]
        );
      }

      // FR-4.3.6 & BR-10: AKTİF mirasçı kalmazsa HAZIR kasa TASLAK olur; koşullar sağlanırsa HAZIR olur
      const yeniKasaDurumu = await recalculateVaultReadiness(client, kasaNo);

      await logAudit(
        {
          olayTuru: durum === 'AKTIF' ? 'YETKI_VERILDI' : 'YETKI_GERI_ALINDI',
          aktorRolu: 'KASA_SAHIBI',
          aktorNo: req.user.kullaniciNo,
          kasaNo,
          sonuc: 'BASARILI',
          ekMeta: { yeniKasaDurumu },
        },
        client
      );

      return { yetkiDurumu: durum, kasaDurum: yeniKasaDurumu };
    });

    res.json(result);
  } catch (err) {
    next(err);
  }
});

export default router;

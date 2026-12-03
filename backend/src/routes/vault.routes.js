import express from 'express';
import { appPool, withTransaction } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { requireRoles } from '../middleware/rbac.js';
import { AppError, tMessage } from '../utils/errors.js';
import { generateVaultShortCode } from '../utils/shortCode.js';
import { formatIstanbulDateTime, addDaysUtc } from '../utils/time.js';
import { logAudit } from '../services/auditService.js';
import { assertVaultNotLocked, recalculateVaultReadiness } from '../services/vaultStateService.js';

const router = express.Router();

// FR-4.2.4: 1 MB düz içerik üst sınırı + şifreleme/JSON zarf payı
const MAX_ENCRYPTED_ASSET_BYTES = 1_572_864;

function decodeBase64Strict(str) {
  if (typeof str !== 'string' || str.length === 0) return null;
  try {
    const buf = Buffer.from(str, 'base64');
    if (buf.length === 0) return null;
    return buf;
  } catch {
    return null;
  }
}

async function getOwnedVault(client, kasaNo, sahipNo) {
  const { rows } = await client.query(
    `SELECT * FROM dijital_kasa WHERE kasa_no = $1`,
    [kasaNo]
  );
  if (rows.length === 0) {
    throw new AppError(404, 'KASA_BULUNAMADI');
  }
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

// Tüm kasa uç noktaları yalnızca KASA_SAHIBI içindir (FR-4.10.3: Yönetici 403 alır!)
router.use(requireAuth, requireRoles('KASA_SAHIBI'));

// ----------------------------------------------------------------------------
// GET /api/vaults — Sahibin kendi kasalarını listeler (UC-02)
// ----------------------------------------------------------------------------
router.get('/', async (req, res, next) => {
  try {
    const { rows } = await appPool.query(
      `SELECT k.*,
         (SELECT COUNT(*)::int FROM dijital_varlik v WHERE v.kasa_no = k.kasa_no) AS varlik_sayisi,
         (SELECT COUNT(*)::int FROM erisim_yetkisi y WHERE y.kasa_no = k.kasa_no AND y.durum = 'AKTIF') AS aktif_mirasci_sayisi,
         (SELECT COUNT(*)::int FROM anahtar_parcasi p WHERE p.kasa_no = k.kasa_no AND p.anahtar_surumu = k.anahtar_surumu AND p.durum = 'DAGITILDI') AS dagitilan_parca_sayisi,
         (SELECT s.baslangic FROM yasam_kaniti_sureci s WHERE s.kasa_no = k.kasa_no AND s.durum IN ('SURUYOR', 'SURE_DOLDU') LIMIT 1) AS acik_surec_baslangic,
         (SELECT s.durum FROM yasam_kaniti_sureci s WHERE s.kasa_no = k.kasa_no AND s.durum IN ('SURUYOR', 'SURE_DOLDU') LIMIT 1) AS acik_surec_durum
       FROM dijital_kasa k
       WHERE k.sahip_no = $1
       ORDER BY k.olusturma_zamani DESC`,
      [req.user.kullaniciNo]
    );

    res.json({
      kasalar: rows.map((k) => {
        const sonrakiSonTarih = addDaysUtc(k.son_yasam_kaniti, k.yasam_kaniti_araligi_gun);
        return {
          kasaNo: k.kasa_no,
          kisaKod: k.kisa_kod,
          sifreliAd: k.sifreli_ad.toString('base64'),
          sarmalanmisKasaAnahtari: k.sarmalanmis_kasa_anahtari.toString('base64'),
          durum: k.durum,
          anahtarSurumu: k.anahtar_surumu,
          esikK: k.esik_k,
          parcaSayisi: k.parca_sayisi,
          yasamKanitiAraligiGun: k.yasam_kaniti_araligi_gun,
          sonYasamKanitiUtc: k.son_yasam_kaniti,
          sonYasamKanitiIstanbul: formatIstanbulDateTime(k.son_yasam_kaniti),
          sonrakiSonTarihUtc: sonrakiSonTarih,
          sonrakiSonTarihIstanbul: formatIstanbulDateTime(sonrakiSonTarih),
          varlikSayisi: k.varlik_sayisi,
          aktifMirasciSayisi: k.aktif_mirasci_sayisi,
          dagitilanParcaSayisi: k.dagitilan_parca_sayisi,
          acikSurecBaslangic: k.acik_surec_baslangic,
          acikSurecDurum: k.acik_surec_durum,
          olusturmaZamani: k.olusturma_zamani,
        };
      }),
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// POST /api/vaults — UC-02 Dijital Kasa Oluştur (FR-4.2.1)
// ----------------------------------------------------------------------------
router.post('/', async (req, res, next) => {
  try {
    const { sifreliAd, sarmalanmisKasaAnahtari } = req.body || {};
    const encNameBuf = decodeBase64Strict(sifreliAd);
    const wrappedKeyBuf = decodeBase64Strict(sarmalanmisKasaAnahtari);

    // AES-256-GCM sarmalanmış 32-bayt anahtar: 12B IV + 32B CT + 16B TAG = 60 bayt (en az 44 bayt)
    if (!encNameBuf || encNameBuf.length < 28 || !wrappedKeyBuf || wrappedKeyBuf.length < 44) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }

    const created = await withTransaction(appPool, async (client) => {
      let kisaKod;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const candidate = generateVaultShortCode();
        const { rows: exists } = await client.query(
          `SELECT 1 FROM dijital_kasa WHERE kisa_kod = $1`,
          [candidate]
        );
        if (exists.length === 0) {
          kisaKod = candidate;
          break;
        }
      }
      if (!kisaKod) throw new AppError(500, 'GENEL_HATA');

      const { rows } = await client.query(
        `INSERT INTO dijital_kasa (sahip_no, kisa_kod, sifreli_ad, sarmalanmis_kasa_anahtari, durum)
         VALUES ($1, $2, $3, $4, 'TASLAK')
         RETURNING *`,
        [req.user.kullaniciNo, kisaKod, encNameBuf, wrappedKeyBuf]
      );

      await logAudit(
        {
          olayTuru: 'KASA_OLUSTURULDU',
          aktorRolu: 'KASA_SAHIBI',
          aktorNo: req.user.kullaniciNo,
          kasaNo: rows[0].kasa_no,
          sonuc: 'BASARILI',
        },
        client
      );

      return rows[0];
    });

    res.status(201).json({
      kasa: {
        kasaNo: created.kasa_no,
        kisaKod: created.kisa_kod,
        sifreliAd: created.sifreli_ad.toString('base64'),
        sarmalanmisKasaAnahtari: created.sarmalanmis_kasa_anahtari.toString('base64'),
        durum: created.durum,
        anahtarSurumu: created.anahtar_surumu,
        yasamKanitiAraligiGun: created.yasam_kaniti_araligi_gun,
        sonYasamKanitiUtc: created.son_yasam_kaniti,
        sonYasamKanitiIstanbul: formatIstanbulDateTime(created.son_yasam_kaniti),
      },
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// GET /api/vaults/:kasaNo/assets — Şifreli varlık listesi (UC-03)
// ----------------------------------------------------------------------------
router.get('/:kasaNo/assets', async (req, res, next) => {
  try {
    const kasaNo = Number(req.params.kasaNo);
    if (!Number.isInteger(kasaNo)) throw new AppError(400, 'GECERSIZ_ISTEK');

    await getOwnedVault(appPool, kasaNo, req.user.kullaniciNo);

    const { rows } = await appPool.query(
      `SELECT varlik_no, iv, sifreli_icerik, boyut, eklenme_zamani
       FROM dijital_varlik
       WHERE kasa_no = $1
       ORDER BY eklenme_zamani DESC`,
      [kasaNo]
    );

    res.json({
      varliklar: rows.map((v) => ({
        varlikNo: v.varlik_no,
        iv: v.iv.toString('base64'),
        sifreliIcerik: v.sifreli_icerik.toString('base64'),
        boyut: v.boyut,
        eklenmeZamaniUtc: v.eklenme_zamani,
        eklenmeZamaniIstanbul: formatIstanbulDateTime(v.eklenme_zamani),
      })),
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// POST /api/vaults/:kasaNo/assets — UC-03 Şifreli Varlık Ekle
// FR-4.2.2, FR-4.2.3 (96-bit IV), FR-4.2.4 (<= 1 MB), FR-4.2.5 (idempotency), FR-4.2.7 (BR-09)
// ----------------------------------------------------------------------------
router.post('/:kasaNo/assets', async (req, res, next) => {
  try {
    const kasaNo = Number(req.params.kasaNo);
    if (!Number.isInteger(kasaNo)) throw new AppError(400, 'GECERSIZ_ISTEK');

    const istekAnahtari =
      req.headers['idempotency-key'] || req.body?.istekAnahtari;
    const { iv, sifreliIcerik, duzBoyut } = req.body || {};

    if (typeof istekAnahtari !== 'string' || istekAnahtari.length < 8 || istekAnahtari.length > 128) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }

    // FR-4.2.4: 1 MB düz içerik üst sınırı (1.048.576 bayt)
    if (duzBoyut !== undefined && Number(duzBoyut) > 1_048_576) {
      throw new AppError(413, 'VARLIK_COK_BUYUK');
    }

    const ivBuf = decodeBase64Strict(iv);
    // FR-4.2.3: 96-bit (12 bayt) rastgele IV zorunlu
    if (!ivBuf || ivBuf.length !== 12) {
      throw new AppError(400, 'GECERSIZ_IV');
    }

    const contentBuf = decodeBase64Strict(sifreliIcerik);
    if (!contentBuf || contentBuf.length < 17) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }
    if (contentBuf.length > MAX_ENCRYPTED_ASSET_BYTES) {
      throw new AppError(413, 'VARLIK_COK_BUYUK');
    }

    const result = await withTransaction(appPool, async (client) => {
      const kasa = await getOwnedVault(client, kasaNo, req.user.kullaniciNo);
      // FR-4.2.7 & BR-09: Kasa kilitliyken HTTP 409
      assertVaultNotLocked(kasa);

      // FR-4.2.5: Aynı istek anahtarıyla yinelenen istekte ikinci kayıt oluşturma
      const { rows: existing } = await client.query(
        `SELECT varlik_no, iv, sifreli_icerik, boyut, eklenme_zamani
         FROM dijital_varlik
         WHERE kasa_no = $1 AND istek_anahtari = $2`,
        [kasaNo, istekAnahtari]
      );
      if (existing.length > 0) {
        return { asset: existing[0], created: false, kasaDurum: kasa.durum };
      }

      const { rows: inserted } = await client.query(
        `INSERT INTO dijital_varlik (kasa_no, istek_anahtari, iv, sifreli_icerik, boyut)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING varlik_no, iv, sifreli_icerik, boyut, eklenme_zamani`,
        [kasaNo, istekAnahtari, ivBuf, contentBuf, contentBuf.length]
      );

      const yeniDurum = await recalculateVaultReadiness(client, kasaNo);

      await logAudit(
        {
          olayTuru: 'VARLIK_EKLENDI',
          aktorRolu: 'KASA_SAHIBI',
          aktorNo: req.user.kullaniciNo,
          kasaNo,
          sonuc: 'BASARILI',
          ekMeta: { boyut: contentBuf.length },
        },
        client
      );

      return { asset: inserted[0], created: true, kasaDurum: yeniDurum };
    });

    res.status(result.created ? 201 : 200).json({
      mesaj: tMessage('VARLIK_KAYDEDILDI'),
      kasaDurum: result.kasaDurum,
      varlik: {
        varlikNo: result.asset.varlik_no,
        iv: result.asset.iv.toString('base64'),
        sifreliIcerik: result.asset.sifreli_icerik.toString('base64'),
        boyut: result.asset.boyut,
        eklenmeZamaniUtc: result.asset.eklenme_zamani,
        eklenmeZamaniIstanbul: formatIstanbulDateTime(result.asset.eklenme_zamani),
      },
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// DELETE /api/vaults/:kasaNo/assets/:varlikNo — Varlık silme (kilitli değilse)
// ----------------------------------------------------------------------------
router.delete('/:kasaNo/assets/:varlikNo', async (req, res, next) => {
  try {
    const kasaNo = Number(req.params.kasaNo);
    const varlikNo = Number(req.params.varlikNo);
    if (!Number.isInteger(kasaNo) || !Number.isInteger(varlikNo)) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }

    const yeniDurum = await withTransaction(appPool, async (client) => {
      const kasa = await getOwnedVault(client, kasaNo, req.user.kullaniciNo);
      assertVaultNotLocked(kasa);

      const { rowCount } = await client.query(
        `DELETE FROM dijital_varlik WHERE kasa_no = $1 AND varlik_no = $2`,
        [kasaNo, varlikNo]
      );
      if (rowCount === 0) throw new AppError(404, 'GECERSIZ_ISTEK');

      const nextStatus = await recalculateVaultReadiness(client, kasaNo);
      await logAudit(
        {
          olayTuru: 'VARLIK_SILINDI',
          aktorRolu: 'KASA_SAHIBI',
          aktorNo: req.user.kullaniciNo,
          kasaNo,
          sonuc: 'BASARILI',
        },
        client
      );
      return nextStatus;
    });

    res.json({ silindi: true, kasaDurum: yeniDurum });
  } catch (err) {
    next(err);
  }
});

export default router;

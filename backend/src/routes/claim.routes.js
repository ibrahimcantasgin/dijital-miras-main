import express from 'express';
import { appPool, withTransaction } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { requireRoles } from '../middleware/rbac.js';
import { AppError } from '../utils/errors.js';
import { formatIstanbulDateTime } from '../utils/time.js';
import { logAudit } from '../services/auditService.js';
import { sendTemplatedEmail } from '../services/mailService.js';

const router = express.Router();

// Yalnız OTP ile giriş yapmış MIRASCI erişebilir (FR-4.10.3: Yönetici 403 alır!)
router.use(requireAuth, requireRoles('MIRASCI'));

// ----------------------------------------------------------------------------
// GET /api/claims/my-vaults — Mirasçının kayıtlı olduğu kasalar (Şekil 3.5)
// ----------------------------------------------------------------------------
router.get('/my-vaults', async (req, res, next) => {
  try {
    const { rows } = await appPool.query(
      `SELECT k.kasa_no, k.kisa_kod, k.durum AS kasa_durumu, k.esik_k, k.anahtar_surumu,
              u.eposta AS sahip_eposta,
              m.mirasci_no,
              y.durum AS yetki_durumu,
              s.surec_no AS acik_surec_no,
              t.talep_no AS acik_talep_no,
              t.durum AS acik_talep_durumu,
              t.gecerli_parca_sayisi
       FROM mirasci m
       JOIN dijital_kasa k ON k.kasa_no = m.kasa_no
       JOIN kullanici u ON u.kullanici_no = k.sahip_no
       JOIN erisim_yetkisi y ON y.mirasci_no = m.mirasci_no
       LEFT JOIN yasam_kaniti_sureci s ON s.kasa_no = k.kasa_no AND s.durum IN ('SURUYOR', 'SURE_DOLDU')
       LEFT JOIN miras_erisim_talebi t
         ON t.surec_no = s.surec_no AND t.mirasci_no = m.mirasci_no
         AND t.durum IN ('PARCA_BEKLIYOR', 'ERISIME_HAZIR')
       WHERE m.eposta = $1
       ORDER BY k.olusturma_zamani DESC`,
      [req.user.eposta]
    );

    res.json({
      kasalar: rows.map((r) => ({
        kasaNo: r.kasa_no,
        kisaKod: r.kisa_kod,
        sahipEposta: r.sahip_eposta,
        kasaDurumu: r.kasa_durumu,
        yetkiDurumu: r.yetki_durumu,
        esikK: r.esik_k,
        anahtarSurumu: r.anahtar_surumu,
        acikTalepNo: r.acik_talep_no,
        acikTalepDurumu: r.acik_talep_durumu,
        gecerliParcaSayisi: r.gecerli_parca_sayisi ?? 0,
      })),
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// GET /api/claims — Mirasçının tüm talepleri
// ----------------------------------------------------------------------------
router.get('/', async (req, res, next) => {
  try {
    const { rows } = await appPool.query(
      `SELECT t.talep_no, t.kasa_no, t.durum, t.gecerli_parca_sayisi, t.anahtar_surumu,
              t.olusturma_zamani, t.ilk_goruntuleme_zamani,
              k.kisa_kod, k.esik_k, k.durum AS kasa_durumu,
              u.eposta AS sahip_eposta,
              y.durum AS yetki_durumu
       FROM miras_erisim_talebi t
       JOIN mirasci m ON m.mirasci_no = t.mirasci_no
       JOIN dijital_kasa k ON k.kasa_no = t.kasa_no
       JOIN kullanici u ON u.kullanici_no = k.sahip_no
       JOIN erisim_yetkisi y ON y.mirasci_no = m.mirasci_no
       WHERE m.eposta = $1
       ORDER BY t.olusturma_zamani DESC`,
      [req.user.eposta]
    );

    res.json({
      talepler: rows.map((r) => ({
        talepNo: r.talep_no,
        kasaNo: r.kasa_no,
        kisaKod: r.kisa_kod,
        sahipEposta: r.sahip_eposta,
        kasaDurumu: r.kasa_durumu,
        yetkiDurumu: r.yetki_durumu,
        durum: r.durum,
        anahtarSurumu: r.anahtar_surumu,
        gecerliParcaSayisi: r.gecerli_parca_sayisi,
        esikK: r.esik_k,
        olusturmaZamaniIstanbul: formatIstanbulDateTime(r.olusturma_zamani),
        ilkGoruntulemeZamaniIstanbul: r.ilk_goruntuleme_zamani
          ? formatIstanbulDateTime(r.ilk_goruntuleme_zamani)
          : null,
      })),
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// POST /api/claims — UC-09 Miras Erişim Talebi Oluştur
// FR-4.7.2: Kasa TALEBE_ACIK ve yetki AKTIF olmalı (kasa TALEBE_ACIK değilse HTTP 409)
// FR-4.7.3: Yetki AKTIF değilse HTTP 403 ("Bu kasa için erişim yetkiniz bulunmuyor.")
// FR-4.7.4: Reddedilen talep için sahibe ve güvenilir kişilere bildirim GÖNDERİLMEZ
// FR-4.7.5 & FR-4.7.6: RSA-OAEP 3072 açık anahtar + talep parolasıyla sarmalanmış özel anahtar
// FR-4.7.7 & BR-11: Aynı süreçte aynı mirasçı için tek açık talep
// ----------------------------------------------------------------------------
router.post('/', async (req, res, next) => {
  try {
    const kasaNo = Number(req.body?.kasaNo);
    const { talepAcikAnahtari, sarmalanmisTalepOzelAnahtari } = req.body || {};

    if (
      !Number.isInteger(kasaNo) ||
      typeof talepAcikAnahtari !== 'string' ||
      talepAcikAnahtari.length < 100 ||
      typeof sarmalanmisTalepOzelAnahtari !== 'string' ||
      sarmalanmisTalepOzelAnahtari.length < 100
    ) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }

    const pubKeyBuf = Buffer.from(talepAcikAnahtari, 'base64');
    const wrappedPrivBuf = Buffer.from(sarmalanmisTalepOzelAnahtari, 'base64');

    const result = await withTransaction(appPool, async (client) => {
      // Mirasçı ve yetki denetimi (FR-4.7.3: YOK veya GERI_ALINDI veya kayıtlı değilse HTTP 403!)
      const { rows: mRows } = await client.query(
        `SELECT m.mirasci_no, y.durum AS yetki_durumu
         FROM mirasci m
         JOIN erisim_yetkisi y ON y.mirasci_no = m.mirasci_no
         WHERE m.kasa_no = $1 AND m.eposta = $2`,
        [kasaNo, req.user.eposta]
      );

      if (mRows.length === 0 || mRows[0].yetki_durumu !== 'AKTIF') {
        await logAudit(
          {
            olayTuru: 'YETKISIZ_TALEP_DENEMESI',
            aktorRolu: 'MIRASCI',
            kasaNo,
            sonuc: 'RED_403',
            ekMeta: { yetkiDurumu: mRows[0]?.yetki_durumu || 'KAYITSIZ' },
          },
          client
        );
        // FR-4.7.3 & FR-4.7.4: HTTP 403, bildirim 0!
        throw new AppError(403, 'KASA_YETKISIZ');
      }

      // Kasayı satır kilidiyle oku (Dİ-6.1.4)
      const { rows: kRows } = await client.query(
        `SELECT k.kasa_no, k.kisa_kod, k.durum, k.anahtar_surumu, k.esik_k, u.eposta AS sahip_eposta
         FROM dijital_kasa k
         JOIN kullanici u ON u.kullanici_no = k.sahip_no
         WHERE k.kasa_no = $1
         FOR UPDATE`,
        [kasaNo]
      );
      if (kRows.length === 0) throw new AppError(404, 'KASA_BULUNAMADI');
      const kasa = kRows[0];

      // FR-4.7.2: Kasa TALEBE_ACIK değilse HTTP 409 (HAZIR/TASLAK/ONAY_SURECINDE)
      if (kasa.durum !== 'TALEBE_ACIK') {
        throw new AppError(409, 'KASA_TALEBE_ACIK_DEGIL');
      }

      const { rows: sRows } = await client.query(
        `SELECT surec_no FROM yasam_kaniti_sureci WHERE kasa_no = $1 AND durum = 'SURE_DOLDU' FOR UPDATE`,
        [kasaNo]
      );
      if (sRows.length === 0) {
        throw new AppError(409, 'KASA_TALEBE_ACIK_DEGIL');
      }
      const surecNo = sRows[0].surec_no;

      // FR-4.7.7 & Tablo 4.14 A3: Aynı süreçte açık talep varsa mevcut talebi döndür, ikinci oluşturma
      const { rows: existingClaim } = await client.query(
        `SELECT talep_no, durum, gecerli_parca_sayisi, anahtar_surumu
         FROM miras_erisim_talebi
         WHERE surec_no = $1 AND mirasci_no = $2 AND durum IN ('PARCA_BEKLIYOR', 'ERISIME_HAZIR')`,
        [surecNo, mRows[0].mirasci_no]
      );
      if (existingClaim.length > 0) {
        return {
          created: false,
          talep: {
            talepNo: existingClaim[0].talep_no,
            kasaNo,
            kisaKod: kasa.kisa_kod,
            durum: existingClaim[0].durum,
            gecerliParcaSayisi: existingClaim[0].gecerli_parca_sayisi,
            esikK: kasa.esik_k,
            anahtarSurumu: existingClaim[0].anahtar_surumu,
          },
          sahipEposta: null,
          guvenilirEpostalar: [],
        };
      }

      const { rows: inserted } = await client.query(
        `INSERT INTO miras_erisim_talebi
           (kasa_no, surec_no, mirasci_no, anahtar_surumu, durum, talep_acik_anahtari, sarmalanmis_talep_ozel_anahtari)
         VALUES ($1, $2, $3, $4, 'PARCA_BEKLIYOR', $5, $6)
         RETURNING talep_no, durum, gecerli_parca_sayisi, anahtar_surumu`,
        [kasaNo, surecNo, mRows[0].mirasci_no, kasa.anahtar_surumu, pubKeyBuf, wrappedPrivBuf]
      );

      // Güncel sürümdeki güvenilir kişileri al
      const { rows: gkRows } = await client.query(
        `SELECT g.eposta
         FROM anahtar_parcasi p
         JOIN guvenilir_kisi g ON g.kisi_no = p.kisi_no
         WHERE p.kasa_no = $1 AND p.anahtar_surumu = $2 AND p.durum = 'DAGITILDI'`,
        [kasaNo, kasa.anahtar_surumu]
      );

      await logAudit(
        {
          olayTuru: 'ERISIM_TALEBI_OLUSTURULDU',
          aktorRolu: 'MIRASCI',
          aktorNo: mRows[0].mirasci_no,
          kasaNo,
          sonuc: 'BASARILI',
          ekMeta: { talepNo: inserted[0].talep_no },
        },
        client
      );

      return {
        created: true,
        talep: {
          talepNo: inserted[0].talep_no,
          kasaNo,
          kisaKod: kasa.kisa_kod,
          durum: inserted[0].durum,
          gecerliParcaSayisi: inserted[0].gecerli_parca_sayisi,
          esikK: kasa.esik_k,
          anahtarSurumu: inserted[0].anahtar_surumu,
        },
        sahipEposta: kasa.sahip_eposta,
        guvenilirEpostalar: gkRows.map((g) => g.eposta),
      };
    });

    // Yalnız yeni ve kabul edilmiş talepte sahibe ve güncel sürüm güvenilir kişilere e-posta (Tablo 4.14 adım 3)
    if (result.created) {
      await sendTemplatedEmail({
        aliciEposta: result.sahipEposta,
        sablonAnahtari: 'TALEP_OLUSTURULDU_SAHIP',
        parametreler: { kisaKod: result.talep.kisaKod },
        kasaNo,
      });

      for (const gkEmail of result.guvenilirEpostalar) {
        await sendTemplatedEmail({
          aliciEposta: gkEmail,
          sablonAnahtari: 'TALEP_OLUSTURULDU_GUVENILIR',
          parametreler: {
            kisaKod: result.talep.kisaKod,
            anahtarSurumu: result.talep.anahtarSurumu,
          },
          kasaNo,
        });
      }
    }

    res.status(result.created ? 201 : 200).json({
      mevcutTalep: !result.created,
      talep: result.talep,
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// GET /api/claims/:talepNo/package — UC-10 Şifreli Kasa Paketi İndirme
// BR-07 (a)-(e) & FR-4.9.1 & FR-4.9.2:
//   (a) kasa TALEBE_ACIK
//   (b) mirasçı yetkisi AKTIF
//   (c) talep ERISIME_HAZIR
//   (d) güncel sürümden >= K farklı KABUL_EDILDI parça
//   (e) OTP ile giriş yapmış talep sahibi (başka mirasçı 403)
// Herhangi biri sağlanmazsa HTTP 403 ve paket GÖNDERİLMEZ!
// ----------------------------------------------------------------------------
router.get('/:talepNo/package', async (req, res, next) => {
  try {
    const talepNo = Number(req.params.talepNo);
    if (!Number.isInteger(talepNo)) throw new AppError(400, 'GECERSIZ_ISTEK');

    const { rows } = await appPool.query(
      `SELECT t.talep_no, t.kasa_no, t.durum AS talep_durumu, t.anahtar_surumu AS talep_surumu,
              t.sarmalanmis_talep_ozel_anahtari, t.mirasci_no,
              k.kisa_kod, k.durum AS kasa_durumu, k.anahtar_surumu AS kasa_surumu, k.esik_k, k.sifreli_ad,
              m.eposta AS talep_sahibi_eposta,
              y.durum AS yetki_durumu
       FROM miras_erisim_talebi t
       JOIN dijital_kasa k ON k.kasa_no = t.kasa_no
       JOIN mirasci m ON m.mirasci_no = t.mirasci_no
       JOIN erisim_yetkisi y ON y.mirasci_no = m.mirasci_no
       WHERE t.talep_no = $1`,
      [talepNo]
    );

    if (rows.length === 0) {
      throw new AppError(404, 'TALEP_BULUNAMADI');
    }

    const row = rows[0];

    // BR-07 (e) & FR-4.9.2: Paket yalnız talebi oluşturan OTP'li mirasçıya gönderilir
    if (row.talep_sahibi_eposta !== req.user.eposta || req.user.authMethod !== 'OTP') {
      await logAudit({
        olayTuru: 'YETKISIZ_PAKET_DENEMESI',
        aktorRolu: 'MIRASCI',
        kasaNo: row.kasa_no,
        sonuc: 'RED_403',
        ekMeta: { talepNo },
      });
      throw new AppError(403, 'KASA_YETKISIZ');
    }

    // Talep sahip tarafından iptal edilmişse özel açıklayıcı mesaj (Tablo 4.18 A1)
    if (row.talep_durumu === 'IPTAL') {
      throw new AppError(403, 'TALEP_SAHIP_IPTAL');
    }

    // BR-07 (a) & (b): Kasa TALEBE_ACIK ve yetki AKTIF olmalı
    if (row.kasa_durumu !== 'TALEBE_ACIK' || row.yetki_durumu !== 'AKTIF') {
      await logAudit({
        olayTuru: 'PAKET_KOSUL_RED',
        aktorRolu: 'MIRASCI',
        aktorNo: row.mirasci_no,
        kasaNo: row.kasa_no,
        sonuc: 'RED_403',
        ekMeta: { talepNo },
      });
      throw new AppError(403, 'KASA_YETKISIZ');
    }

    // BR-07 (d): Güncel sürümden geçerli farklı parça sunumlarını çek
    const { rows: shares } = await appPool.query(
      `SELECT ps.sunum_no, ps.parca_indeksi, ps.sifreli_parca, ap.taahhut_ozeti AS beklenen_taahhut_ozeti
       FROM parca_sunumu ps
       JOIN anahtar_parcasi ap ON ap.parca_no = ps.parca_no
       WHERE ps.talep_no = $1
         AND ps.durum = 'KABUL_EDILDI'
         AND ap.durum = 'DAGITILDI'
         AND ap.anahtar_surumu = $2
       ORDER BY ps.parca_indeksi ASC`,
      [talepNo, row.kasa_surumu]
    );

    const distinctValidCount = new Set(shares.map((s) => s.parca_indeksi)).size;

    // BR-07 (c) & (d) & FR-4.9.1 & FR-4.8.10: ERISIME_HAZIR ve >= K farklı geçerli parça şart!
    if (
      row.talep_durumu !== 'ERISIME_HAZIR' ||
      row.talep_surumu !== row.kasa_surumu ||
      distinctValidCount < row.esik_k
    ) {
      throw new AppError(403, 'ERISIM_KOSULLARI_SAGLANMADI', {
        gecerli: distinctValidCount,
        esik: row.esik_k,
      });
    }

    // Şifreli varlıkları getir
    const { rows: assets } = await appPool.query(
      `SELECT varlik_no, iv, sifreli_icerik, boyut, eklenme_zamani
       FROM dijital_varlik
       WHERE kasa_no = $1
       ORDER BY eklenme_zamani ASC`,
      [row.kasa_no]
    );

    res.json({
      kasa: {
        kasaNo: row.kasa_no,
        kisaKod: row.kisa_kod,
        anahtarSurumu: row.kasa_surumu,
        esikK: row.esik_k,
        sifreliAd: row.sifreli_ad.toString('base64'),
      },
      talep: {
        talepNo: row.talep_no,
        sarmalanmisTalepOzelAnahtari: row.sarmalanmis_talep_ozel_anahtari.toString('base64'),
      },
      parcalar: shares.map((s) => ({
        sunumNo: s.sunum_no,
        parcaIndeksi: s.parca_indeksi,
        sifreliParca: s.sifreli_parca.toString('base64'),
        beklenenTaahhutOzeti: s.beklenen_taahhut_ozeti,
      })),
      varliklar: assets.map((a) => ({
        varlikNo: a.varlik_no,
        iv: a.iv.toString('base64'),
        sifreliIcerik: a.sifreli_icerik.toString('base64'),
        boyut: a.boyut,
        eklenmeZamaniIstanbul: formatIstanbulDateTime(a.eklenme_zamani),
      })),
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// POST /api/claims/:talepNo/report-invalid-share — FR-4.9.6 & Tablo 4.18 A3
// Tarayıcıda taahhüt özeti eşleşmeyen bozuk parça bildirilir; geçerli sayı K'nın
// altına düşerse sunum GEÇERSİZ yapılır ve talep PARÇA_BEKLIYOR'a döner!
// ----------------------------------------------------------------------------
router.post('/:talepNo/report-invalid-share', async (req, res, next) => {
  try {
    const talepNo = Number(req.params.talepNo);
    const sunumNo = Number(req.body?.sunumNo);
    if (!Number.isInteger(talepNo) || !Number.isInteger(sunumNo)) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }

    const updated = await withTransaction(appPool, async (client) => {
      const { rows: claimRows } = await client.query(
        `SELECT t.talep_no, t.kasa_no, t.durum, m.eposta, m.mirasci_no, k.esik_k
         FROM miras_erisim_talebi t
         JOIN mirasci m ON m.mirasci_no = t.mirasci_no
         JOIN dijital_kasa k ON k.kasa_no = t.kasa_no
         WHERE t.talep_no = $1
         FOR UPDATE`,
        [talepNo]
      );
      if (claimRows.length === 0) throw new AppError(404, 'TALEP_BULUNAMADI');
      if (claimRows[0].eposta !== req.user.eposta) throw new AppError(403, 'KASA_YETKISIZ');

      await client.query(
        `UPDATE parca_sunumu SET durum = 'GECERSIZ' WHERE sunum_no = $1 AND talep_no = $2`,
        [sunumNo, talepNo]
      );

      const { rows: countRows } = await client.query(
        `SELECT COUNT(DISTINCT parca_indeksi)::int AS gecerli
         FROM parca_sunumu
         WHERE talep_no = $1 AND durum = 'KABUL_EDILDI'`,
        [talepNo]
      );
      const validCount = countRows[0].gecerli;
      const nextStatus = validCount < claimRows[0].esik_k ? 'PARCA_BEKLIYOR' : claimRows[0].durum;

      await client.query(
        `UPDATE miras_erisim_talebi
         SET gecerli_parca_sayisi = $2, durum = $3
         WHERE talep_no = $1`,
        [talepNo, validCount, nextStatus]
      );

      await logAudit(
        {
          olayTuru: 'BOZUK_PARCA_DISLANDI',
          aktorRolu: 'MIRASCI',
          aktorNo: claimRows[0].mirasci_no,
          kasaNo: claimRows[0].kasa_no,
          sonuc: nextStatus,
          ekMeta: { talepNo, gecerliSayi: validCount },
        },
        client
      );

      return { gecerliParcaSayisi: validCount, talepDurumu: nextStatus };
    });

    res.json(updated);
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// POST /api/claims/:talepNo/viewed — UC-10 Adım 3: İçeriksiz görüntüleme kaydı + ilk e-posta
// ----------------------------------------------------------------------------
router.post('/:talepNo/viewed', async (req, res, next) => {
  try {
    const talepNo = Number(req.params.talepNo);
    if (!Number.isInteger(talepNo)) throw new AppError(400, 'GECERSIZ_ISTEK');

    const info = await withTransaction(appPool, async (client) => {
      const { rows } = await client.query(
        `SELECT t.talep_no, t.kasa_no, t.ilk_goruntuleme_zamani, t.mirasci_no,
                m.eposta, k.kisa_kod, u.eposta AS sahip_eposta
         FROM miras_erisim_talebi t
         JOIN mirasci m ON m.mirasci_no = t.mirasci_no
         JOIN dijital_kasa k ON k.kasa_no = t.kasa_no
         JOIN kullanici u ON u.kullanici_no = k.sahip_no
         WHERE t.talep_no = $1
         FOR UPDATE`,
        [talepNo]
      );
      if (rows.length === 0) throw new AppError(404, 'TALEP_BULUNAMADI');
      if (rows[0].eposta !== req.user.eposta) throw new AppError(403, 'KASA_YETKISIZ');

      const now = new Date();
      const isFirstView = rows[0].ilk_goruntuleme_zamani === null;
      if (isFirstView) {
        await client.query(
          `UPDATE miras_erisim_talebi SET ilk_goruntuleme_zamani = $2 WHERE talep_no = $1`,
          [talepNo, now]
        );
      }

      await logAudit(
        {
          olayTuru: 'KASA_ICERIGI_GORUNTULENDI',
          aktorRolu: 'MIRASCI',
          aktorNo: rows[0].mirasci_no,
          kasaNo: rows[0].kasa_no,
          sonuc: 'BASARILI',
          ekMeta: { talepNo, ilkGoruntuleme: isFirstView },
        },
        client
      );

      return {
        isFirstView,
        kasaNo: rows[0].kasa_no,
        kisaKod: rows[0].kisa_kod,
        sahipEposta: rows[0].sahip_eposta,
        zaman: formatIstanbulDateTime(now),
      };
    });

    if (info.isFirstView) {
      await sendTemplatedEmail({
        aliciEposta: info.sahipEposta,
        sablonAnahtari: 'KASA_ILK_GORUNTULEME_SAHIP',
        parametreler: { kisaKod: info.kisaKod, zaman: info.zaman },
        kasaNo: info.kasaNo,
      });
    }

    res.json({ kaydedildi: true, ilkGoruntuleme: info.isFirstView });
  } catch (err) {
    next(err);
  }
});

export default router;

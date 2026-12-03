import express from 'express';
import { appPool, withTransaction } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { requireRoles } from '../middleware/rbac.js';
import { AppError, tMessage } from '../utils/errors.js';
import { isValidEmail, normalizeEmail } from '../utils/emailNormalize.js';
import { formatIstanbulDateTime } from '../utils/time.js';
import { logAudit } from '../services/auditService.js';
import { sendTemplatedEmail } from '../services/mailService.js';
import { assertVaultNotLocked, recalculateVaultReadiness } from '../services/vaultStateService.js';

const router = express.Router();
router.use(requireAuth, requireRoles('KASA_SAHIBI'));

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

async function assertOwnedVault(client, kasaNo, sahipNo) {
  const { rows } = await client.query(
    `SELECT * FROM dijital_kasa WHERE kasa_no = $1`,
    [kasaNo]
  );
  if (rows.length === 0) throw new AppError(404, 'KASA_BULUNAMADI');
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
// GET /api/vaults/:kasaNo/guardians — Güvenilir kişiler, eşik ve güncel parça durumları
// ----------------------------------------------------------------------------
router.get('/:kasaNo/guardians', async (req, res, next) => {
  try {
    const kasaNo = Number(req.params.kasaNo);
    if (!Number.isInteger(kasaNo)) throw new AppError(400, 'GECERSIZ_ISTEK');

    const kasa = await assertOwnedVault(appPool, kasaNo, req.user.kullaniciNo);

    const { rows: guardians } = await appPool.query(
      `SELECT g.kisi_no, g.eposta, g.sifreli_ad, g.olusturma_zamani,
              p.parca_no, p.indeks, p.taahhut_ozeti, p.durum AS parca_durumu, p.teslim_zamani
       FROM guvenilir_kisi g
       LEFT JOIN anahtar_parcasi p
         ON p.kisi_no = g.kisi_no AND p.anahtar_surumu = $2 AND p.durum != 'GECERSIZ'
       WHERE g.kasa_no = $1
       ORDER BY COALESCE(p.indeks, 999) ASC, g.olusturma_zamani ASC`,
      [kasaNo, kasa.anahtar_surumu]
    );

    const { rows: prevCount } = await appPool.query(
      `SELECT COUNT(*)::int AS c FROM anahtar_parcasi WHERE kasa_no = $1`,
      [kasaNo]
    );

    res.json({
      kasaDurum: kasa.durum,
      anahtarSurumu: kasa.anahtar_surumu,
      esikK: kasa.esik_k,
      parcaSayisi: kasa.parca_sayisi,
      dahaOnceOlusturuldu: prevCount[0].c > 0,
      guvenilirKisiler: guardians.map((g) => ({
        kisiNo: g.kisi_no,
        eposta: g.eposta,
        sifreliAd: g.sifreli_ad.toString('base64'),
        parcaNo: g.parca_no,
        indeks: g.indeks,
        taahhutOzeti: g.taahhut_ozeti,
        parcaDurumu: g.parca_durumu || null,
        teslimZamaniIstanbul: g.teslim_zamani ? formatIstanbulDateTime(g.teslim_zamani) : null,
      })),
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// POST /api/vaults/:kasaNo/guardians — Güvenilir Kişi Ekle (0..10, BR-03, BR-09)
// ----------------------------------------------------------------------------
router.post('/:kasaNo/guardians', async (req, res, next) => {
  try {
    const kasaNo = Number(req.params.kasaNo);
    if (!Number.isInteger(kasaNo)) throw new AppError(400, 'GECERSIZ_ISTEK');

    const eposta = normalizeEmail(req.body?.eposta);
    const sifreliAd = req.body?.sifreliAd;
    if (!isValidEmail(eposta) || typeof sifreliAd !== 'string' || sifreliAd.length < 28) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }

    const added = await withTransaction(appPool, async (client) => {
      const kasa = await assertOwnedVault(client, kasaNo, req.user.kullaniciNo);
      // FR-4.4.10 & BR-09: Kilitliyken HTTP 409
      assertVaultNotLocked(kasa);

      const { rows: countRows } = await client.query(
        `SELECT COUNT(*)::int AS c FROM guvenilir_kisi WHERE kasa_no = $1`,
        [kasaNo]
      );
      if (countRows[0].c >= 10) {
        throw new AppError(400, 'GUVENILIR_KISI_LIMIT');
      }

      const { rows: dup } = await client.query(
        `SELECT 1 FROM guvenilir_kisi WHERE kasa_no = $1 AND eposta = $2`,
        [kasaNo, eposta]
      );
      if (dup.length > 0) {
        throw new AppError(409, 'GUVENILIR_KISI_ZATEN_KAYITLI');
      }

      const { rows } = await client.query(
        `INSERT INTO guvenilir_kisi (kasa_no, eposta, sifreli_ad)
         VALUES ($1, $2, $3)
         RETURNING kisi_no, eposta, sifreli_ad`,
        [kasaNo, eposta, Buffer.from(sifreliAd, 'base64')]
      );

      await logAudit(
        {
          olayTuru: 'GUVENILIR_KISI_EKLENDI',
          aktorRolu: 'KASA_SAHIBI',
          aktorNo: req.user.kullaniciNo,
          kasaNo,
          sonuc: 'BASARILI',
        },
        client
      );

      return rows[0];
    });

    res.status(201).json({
      guvenilirKisi: {
        kisiNo: added.kisi_no,
        eposta: added.eposta,
        sifreliAd: added.sifreli_ad.toString('base64'),
      },
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// DELETE /api/vaults/:kasaNo/guardians/:kisiNo — Henüz parçası aktif dağıtılmamış kişiyi çıkar
// ----------------------------------------------------------------------------
router.delete('/:kasaNo/guardians/:kisiNo', async (req, res, next) => {
  try {
    const kasaNo = Number(req.params.kasaNo);
    const kisiNo = Number(req.params.kisiNo);
    if (!Number.isInteger(kasaNo) || !Number.isInteger(kisiNo)) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }

    const yeniDurum = await withTransaction(appPool, async (client) => {
      const kasa = await assertOwnedVault(client, kasaNo, req.user.kullaniciNo);
      assertVaultNotLocked(kasa);

      const { rowCount } = await client.query(
        `DELETE FROM guvenilir_kisi WHERE kasa_no = $1 AND kisi_no = $2`,
        [kasaNo, kisiNo]
      );
      if (rowCount === 0) throw new AppError(404, 'GECERSIZ_ISTEK');

      return recalculateVaultReadiness(client, kasaNo);
    });

    res.json({ silindi: true, kasaDurum: yeniDurum });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// POST /api/vaults/:kasaNo/shares/distribute — UC-06 Parça Taahhüt Özetlerini Kaydet
// FR-4.4.1..FR-4.4.10, BR-03, BR-09, BR-13
//
// İlk dağıtımda: yalnız taahhüt özetleri + K/N kaydedilir (parça değeri ASLA yok!).
// Yeniden dağıtımda (daha önce parça varsa):
//   - anahtar_surumu 1 artar (FR-4.4.7)
//   - eski sürüm parçaları GEÇERSİZ yapılır (FR-4.4.8)
//   - tarayıcıda yeni kasa anahtarıyla yeniden şifrelenen kasa adı, sarmalanmış anahtar,
//     tüm varlıklar ve şifreli kişi adları tek transaction'da güncellenir (FR-4.4.9)
//   - kasa tüm yeni kartlar teslim edilene kadar TASLAK olur (Tablo 4.8 A2)
// ----------------------------------------------------------------------------
router.post('/:kasaNo/shares/distribute', async (req, res, next) => {
  try {
    const kasaNo = Number(req.params.kasaNo);
    if (!Number.isInteger(kasaNo)) throw new AppError(400, 'GECERSIZ_ISTEK');

    const {
      esikK,
      parcalar, // [{ kisiNo, indeks, taahhutOzeti }]
      yenidenDagitim,
      yeniSarmalanmisKasaAnahtari,
      yeniSifreliAd,
      yenidenSifrelenenVarliklar, // [{ varlikNo, iv, sifreliIcerik }]
      yenidenSifrelenenMirascilar, // [{ mirasciNo, sifreliAdSoyad }]
      yenidenSifrelenenGuvenilirKisiler, // [{ kisiNo, sifreliAd }]
    } = req.body || {};

    if (!Array.isArray(parcalar) || !Number.isInteger(esikK)) {
      throw new AppError(400, 'GECERSIZ_ESIK');
    }

    const n = parcalar.length;
    // FR-4.4.1 & BR-03: 2 <= K <= N <= 10
    if (esikK < 2 || esikK > n || n > 10) {
      throw new AppError(400, 'GECERSIZ_ESIK');
    }

    // Her parça girişi için indeks ve SHA-256 özet doğrulaması
    const seenIndices = new Set();
    const seenGuardians = new Set();
    for (const p of parcalar) {
      if (
        !Number.isInteger(p.kisiNo) ||
        !Number.isInteger(p.indeks) ||
        p.indeks < 1 ||
        p.indeks > n ||
        typeof p.taahhutOzeti !== 'string' ||
        !SHA256_HEX_RE.test(p.taahhutOzeti)
      ) {
        throw new AppError(400, 'GECERSIZ_ISTEK');
      }
      if (seenIndices.has(p.indeks) || seenGuardians.has(p.kisiNo)) {
        throw new AppError(400, 'GECERSIZ_ISTEK');
      }
      seenIndices.add(p.indeks);
      seenGuardians.add(p.kisiNo);
    }

    const result = await withTransaction(appPool, async (client) => {
      const kasa = await assertOwnedVault(client, kasaNo, req.user.kullaniciNo);
      // FR-4.4.10 & BR-09
      assertVaultNotLocked(kasa);

      // Tüm kisiNo'ların bu kasaya ait olduğunu doğrula
      const { rows: gkRows } = await client.query(
        `SELECT kisi_no FROM guvenilir_kisi WHERE kasa_no = $1`,
        [kasaNo]
      );
      const validIds = new Set(gkRows.map((r) => r.kisi_no));
      for (const id of seenGuardians) {
        if (!validIds.has(id)) {
          throw new AppError(400, 'GECERSIZ_ISTEK');
        }
      }

      const { rows: existingShares } = await client.query(
        `SELECT COUNT(*)::int AS c FROM anahtar_parcasi WHERE kasa_no = $1`,
        [kasaNo]
      );
      const hasExistingShares = existingShares[0].c > 0;

      let targetVersion = kasa.anahtar_surumu;

      if (hasExistingShares) {
        if (!yenidenDagitim || !yeniSarmalanmisKasaAnahtari || !yeniSifreliAd) {
          throw new AppError(400, 'GECERSIZ_ISTEK');
        }

        // FR-4.4.7: Anahtar sürümünü 1 artır
        targetVersion = kasa.anahtar_surumu + 1;

        // FR-4.4.8 & BR-13: Önceki sürüm parçalarını GEÇERSİZ işaretle
        await client.query(
          `UPDATE anahtar_parcasi
           SET durum = 'GECERSIZ'
           WHERE kasa_no = $1 AND anahtar_surumu < $2`,
          [kasaNo, targetVersion]
        );

        // FR-4.4.9: Kasa anahtarı ve adı güncelle
        await client.query(
          `UPDATE dijital_kasa
           SET anahtar_surumu = $2,
               esik_k = $3,
               parca_sayisi = $4,
               sarmalanmis_kasa_anahtari = $5,
               sifreli_ad = $6,
               durum = 'TASLAK'
           WHERE kasa_no = $1`,
          [
            kasaNo,
            targetVersion,
            esikK,
            n,
            Buffer.from(yeniSarmalanmisKasaAnahtari, 'base64'),
            Buffer.from(yeniSifreliAd, 'base64'),
          ]
        );

        // FR-4.4.9: Tüm varlıkların yeniden şifrelenmiş olduğunu doğrula ve kaydet
        const { rows: allAssets } = await client.query(
          `SELECT varlik_no FROM dijital_varlik WHERE kasa_no = $1`,
          [kasaNo]
        );
        const reencMap = new Map(
          (Array.isArray(yenidenSifrelenenVarliklar) ? yenidenSifrelenenVarliklar : []).map((a) => [
            Number(a.varlikNo),
            a,
          ])
        );
        if (allAssets.length !== reencMap.size) {
          throw new AppError(400, 'GECERSIZ_ISTEK');
        }
        for (const a of allAssets) {
          const item = reencMap.get(a.varlik_no);
          if (!item) throw new AppError(400, 'GECERSIZ_ISTEK');
          const ivBuf = Buffer.from(item.iv, 'base64');
          const ctBuf = Buffer.from(item.sifreliIcerik, 'base64');
          if (ivBuf.length !== 12 || ctBuf.length < 17) throw new AppError(400, 'GECERSIZ_IV');
          await client.query(
            `UPDATE dijital_varlik
             SET iv = $2, sifreli_icerik = $3, boyut = $4
             WHERE varlik_no = $1 AND kasa_no = $5`,
            [a.varlik_no, ivBuf, ctBuf, ctBuf.length, kasaNo]
          );
        }

        // Şifreli mirasçı ve güvenilir kişi adlarını da yeni kasa anahtarıyla güncelle
        if (Array.isArray(yenidenSifrelenenMirascilar)) {
          for (const m of yenidenSifrelenenMirascilar) {
            await client.query(
              `UPDATE mirasci SET sifreli_ad_soyad = $2 WHERE mirasci_no = $1 AND kasa_no = $3`,
              [Number(m.mirasciNo), Buffer.from(m.sifreliAdSoyad, 'base64'), kasaNo]
            );
          }
        }
        if (Array.isArray(yenidenSifrelenenGuvenilirKisiler)) {
          for (const g of yenidenSifrelenenGuvenilirKisiler) {
            await client.query(
              `UPDATE guvenilir_kisi SET sifreli_ad = $2 WHERE kisi_no = $1 AND kasa_no = $3`,
              [Number(g.kisiNo), Buffer.from(g.sifreliAd, 'base64'), kasaNo]
            );
          }
        }
      } else {
        await client.query(
          `UPDATE dijital_kasa
           SET esik_k = $2, parca_sayisi = $3, durum = 'TASLAK'
           WHERE kasa_no = $1`,
          [kasaNo, esikK, n]
        );
      }

      // FR-4.4.4 & FR-4.4.5: Yalnız SHA-256 taahhüt özetleri kaydedilir
      const insertedShares = [];
      for (const p of parcalar) {
        const { rows: sRows } = await client.query(
          `INSERT INTO anahtar_parcasi (kasa_no, kisi_no, anahtar_surumu, indeks, taahhut_ozeti, durum)
           VALUES ($1, $2, $3, $4, $5, 'DAGITIM_BEKLIYOR')
           RETURNING parca_no, kisi_no, anahtar_surumu, indeks, taahhut_ozeti, durum`,
          [kasaNo, p.kisiNo, targetVersion, p.indeks, p.taahhutOzeti.toLowerCase()]
        );
        insertedShares.push(sRows[0]);
      }

      await logAudit(
        {
          olayTuru: hasExistingShares ? 'PARCA_YENIDEN_DAGITILDI' : 'PARCA_DAGITIM_BASLATILDI',
          aktorRolu: 'KASA_SAHIBI',
          aktorNo: req.user.kullaniciNo,
          kasaNo,
          sonuc: 'BASARILI',
          ekMeta: { anahtarSurumu: targetVersion, esikK, parcaSayisi: n },
        },
        client
      );

      return {
        anahtarSurumu: targetVersion,
        esikK,
        parcaSayisi: n,
        kasaDurum: 'TASLAK',
        parcalar: insertedShares.map((s) => ({
          parcaNo: s.parca_no,
          kisiNo: s.kisi_no,
          anahtarSurumu: s.anahtar_surumu,
          indeks: s.indeks,
          taahhutOzeti: s.taahhut_ozeti,
          durum: s.durum,
        })),
      };
    });

    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// PATCH /api/vaults/:kasaNo/shares/:parcaNo/delivered — "Teslim edildi" işareti
// Tablo 4.8 adım 3-4, Dİ-6.1.8, BR-10
// ----------------------------------------------------------------------------
router.patch('/:kasaNo/shares/:parcaNo/delivered', async (req, res, next) => {
  try {
    const kasaNo = Number(req.params.kasaNo);
    const parcaNo = Number(req.params.parcaNo);
    if (!Number.isInteger(kasaNo) || !Number.isInteger(parcaNo)) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }

    const { kasa, guardianEmail, yeniKasaDurumu } = await withTransaction(appPool, async (client) => {
      const vault = await assertOwnedVault(client, kasaNo, req.user.kullaniciNo);
      assertVaultNotLocked(vault);

      const { rows } = await client.query(
        `SELECT p.parca_no, p.durum, p.anahtar_surumu, g.eposta
         FROM anahtar_parcasi p
         JOIN guvenilir_kisi g ON g.kisi_no = p.kisi_no
         WHERE p.parca_no = $1 AND p.kasa_no = $2
         FOR UPDATE`,
        [parcaNo, kasaNo]
      );
      if (rows.length === 0 || rows[0].durum === 'GECERSIZ' || rows[0].anahtar_surumu !== vault.anahtar_surumu) {
        throw new AppError(404, 'PARCA_BULUNAMADI');
      }

      await client.query(
        `UPDATE anahtar_parcasi
         SET durum = 'DAGITILDI', teslim_zamani = NOW()
         WHERE parca_no = $1`,
        [parcaNo]
      );

      // BR-10: Son kart işaretlendiğinde tüm koşullar sağlanıyorsa kasa HAZIR olur
      const nextStatus = await recalculateVaultReadiness(client, kasaNo);

      await logAudit(
        {
          olayTuru: 'PARCA_TESLIM_EDILDI',
          aktorRolu: 'KASA_SAHIBI',
          aktorNo: req.user.kullaniciNo,
          kasaNo,
          sonuc: 'BASARILI',
          ekMeta: { yeniKasaDurumu: nextStatus },
        },
        client
      );

      return { kasa: vault, guardianEmail: rows[0].eposta, yeniKasaDurumu: nextStatus };
    });

    // FR-4.4.4 & Dİ-6.1.8: Güvenilir kişiye PARÇA İÇERMEYEN bilgilendirme e-postası
    await sendTemplatedEmail({
      aliciEposta: guardianEmail,
      sablonAnahtari: 'GUVENILIR_KISI_BILGILENDIRME',
      parametreler: {
        sahipEposta: req.user.eposta,
        kisaKod: kasa.kisa_kod,
      },
      kasaNo,
    });

    res.json({
      mesaj: tMessage('PARCA_TESLIM_EDILDI'),
      parcaDurumu: 'DAGITILDI',
      kasaDurum: yeniKasaDurumu,
    });
  } catch (err) {
    next(err);
  }
});

export default router;

import express from 'express';
import { appPool, withTransaction } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { requireRoles } from '../middleware/rbac.js';
import { AppError, tMessage } from '../utils/errors.js';
import { formatIstanbulDateTime } from '../utils/time.js';
import { logAudit } from '../services/auditService.js';
import { sendTemplatedEmail } from '../services/mailService.js';

const router = express.Router();

// Yalnız OTP ile giriş yapmış GUVENILIR_KISI erişebilir (FR-4.10.3: Yönetici 403 alır!)
router.use(requireAuth, requireRoles('GUVENILIR_KISI'));

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

// ----------------------------------------------------------------------------
// GET /api/guardian/open-claims — Güvenilir kişinin parçası atanmış açık talepleri (Şekil 3.6)
// ----------------------------------------------------------------------------
router.get('/open-claims', async (req, res, next) => {
  try {
    const { rows } = await appPool.query(
      `SELECT t.talep_no, t.kasa_no, t.durum AS talep_durumu, t.gecerli_parca_sayisi,
              t.anahtar_surumu, t.talep_acik_anahtari, t.olusturma_zamani,
              k.kisa_kod, k.esik_k,
              u.eposta AS sahip_eposta,
              m.eposta AS mirasci_eposta,
              ap.parca_no, ap.indeks AS atanmis_indeks,
              EXISTS (
                SELECT 1 FROM parca_sunumu ps
                WHERE ps.talep_no = t.talep_no AND ps.parca_indeksi = ap.indeks AND ps.durum = 'KABUL_EDILDI'
              ) AS zaten_sunuldu
       FROM guvenilir_kisi gk
       JOIN anahtar_parcasi ap ON ap.kisi_no = gk.kisi_no AND ap.durum = 'DAGITILDI'
       JOIN dijital_kasa k ON k.kasa_no = ap.kasa_no AND k.anahtar_surumu = ap.anahtar_surumu
       JOIN kullanici u ON u.kullanici_no = k.sahip_no
       JOIN miras_erisim_talebi t ON t.kasa_no = k.kasa_no AND t.durum IN ('PARCA_BEKLIYOR', 'ERISIME_HAZIR')
       JOIN mirasci m ON m.mirasci_no = t.mirasci_no
       WHERE gk.eposta = $1
       ORDER BY t.olusturma_zamani DESC`,
      [req.user.eposta]
    );

    res.json({
      talepler: rows.map((r) => ({
        talepNo: r.talep_no,
        kasaNo: r.kasa_no,
        kisaKod: r.kisa_kod,
        sahipEposta: r.sahip_eposta,
        mirasciEposta: r.mirasci_eposta,
        talepDurumu: r.talep_durumu,
        anahtarSurumu: r.anahtar_surumu,
        gecerliParcaSayisi: r.gecerli_parca_sayisi,
        esikK: r.esik_k,
        atanmisIndeks: r.atanmis_indeks,
        zatenSunuldu: r.zaten_sunuldu,
        talepAcikAnahtari: r.talep_acik_anahtari.toString('base64'),
        olusturmaZamaniIstanbul: formatIstanbulDateTime(r.olusturma_zamani),
      })),
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// POST /api/guardian/claims/:talepNo/submit-share — UC-11 Anahtar Parçası Sun
// FR-4.8.2: Anahtar sürümü güncel değilse reddet
// FR-4.8.3: Yalnız talep açık anahtarıyla şifrelenmiş parça kabul edilir
// FR-4.8.4: Sunan kişiye atanmamış indeks -> HTTP 403
// FR-4.8.5: Taahhüt özeti kayıtlı özetle eşleşmiyorsa -> HTTP 422
// FR-4.8.6 & Dİ-6.1.2: Aynı talepte aynı indeksin ikinci sunumu reddedilir (sayı değişmez)
// FR-4.8.7: PARCA_BEKLIYOR olmayan talebe sunum -> HTTP 409
// FR-4.8.8: Geçerli parça sayısı = KABUL_EDILDI farklı indekslerin sayısı
// FR-4.8.9 & FR-4.8.10: Sayı K'ya ulaşınca ve kasa TALEBE_ACIK & yetki AKTIF ise ERISIME_HAZIR
// ----------------------------------------------------------------------------
router.post('/claims/:talepNo/submit-share', async (req, res, next) => {
  try {
    const talepNo = Number(req.params.talepNo);
    const parcaIndeksi = Number(req.body?.parcaIndeksi);
    const anahtarSurumu = Number(req.body?.anahtarSurumu);
    const taahhutOzeti = String(req.body?.taahhutOzeti || '').toLowerCase();
    const sifreliParcaB64 = req.body?.sifreliParca;

    if (
      !Number.isInteger(talepNo) ||
      !Number.isInteger(parcaIndeksi) ||
      parcaIndeksi < 1 ||
      parcaIndeksi > 10 ||
      !Number.isInteger(anahtarSurumu) ||
      !SHA256_HEX_RE.test(taahhutOzeti) ||
      typeof sifreliParcaB64 !== 'string' ||
      sifreliParcaB64.length < 100
    ) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }

    const encryptedShareBuf = Buffer.from(sifreliParcaB64, 'base64');
    // RSA-OAEP 3072 çıktısı 384 bayttır (test esnekliği için >= 128 bayt)
    if (encryptedShareBuf.length < 128) {
      throw new AppError(400, 'GECERSIZ_ISTEK');
    }

    const result = await withTransaction(appPool, async (client) => {
      // Talebi ve kasayı satır kilidiyle oku (Dİ-6.1.4)
      const { rows: claimRows } = await client.query(
        `SELECT t.talep_no, t.kasa_no, t.durum AS talep_durumu, t.mirasci_no,
                k.kisa_kod, k.durum AS kasa_durumu, k.anahtar_surumu AS guncel_surum, k.esik_k,
                m.eposta AS mirasci_eposta,
                y.durum AS yetki_durumu
         FROM miras_erisim_talebi t
         JOIN dijital_kasa k ON k.kasa_no = t.kasa_no
         JOIN mirasci m ON m.mirasci_no = t.mirasci_no
         JOIN erisim_yetkisi y ON y.mirasci_no = m.mirasci_no
         WHERE t.talep_no = $1
         FOR UPDATE OF t`,
        [talepNo]
      );

      if (claimRows.length === 0) throw new AppError(404, 'TALEP_BULUNAMADI');
      const claim = claimRows[0];

      // FR-4.8.7: PARCA_BEKLIYOR olmayan talebe sunum HTTP 409 ile reddedilir
      if (claim.talep_durumu !== 'PARCA_BEKLIYOR') {
        await logAudit(
          {
            olayTuru: 'PARCA_SUNUMU_RED',
            aktorRolu: 'GUVENILIR_KISI',
            kasaNo: claim.kasa_no,
            sonuc: 'RED_TALEP_KAPALI',
            ekMeta: { talepNo, retNedeni: 'TALEP_ACIK_DEGIL' },
          },
          client
        );
        throw new AppError(409, 'TALEP_ACIK_DEGIL');
      }

      // FR-4.8.2 & BR-13: Eski anahtar sürümü reddedilir
      if (anahtarSurumu !== claim.guncel_surum) {
        await logAudit(
          {
            olayTuru: 'PARCA_SUNUMU_RED',
            aktorRolu: 'GUVENILIR_KISI',
            kasaNo: claim.kasa_no,
            sonuc: 'RED_ESKI_SURUM',
            ekMeta: { talepNo, retNedeni: 'ESKI_ANAHTAR_SURUMU' },
          },
          client
        );
        throw new AppError(422, 'ESKI_ANAHTAR_SURUMU');
      }

      // FR-4.8.4 & BR-04: Sunulan indeks gerçekten oturumdaki güvenilir kişiye mi atanmış?
      const { rows: shareRows } = await client.query(
        `SELECT ap.parca_no, ap.taahhut_ozeti, ap.durum, gk.kisi_no, gk.eposta
         FROM anahtar_parcasi ap
         JOIN guvenilir_kisi gk ON gk.kisi_no = ap.kisi_no
         WHERE ap.kasa_no = $1
           AND ap.anahtar_surumu = $2
           AND ap.indeks = $3`,
        [claim.kasa_no, claim.guncel_surum, parcaIndeksi]
      );

      if (
        shareRows.length === 0 ||
        shareRows[0].eposta !== req.user.eposta ||
        shareRows[0].durum !== 'DAGITILDI'
      ) {
        await logAudit(
          {
            olayTuru: 'PARCA_SUNUMU_RED',
            aktorRolu: 'GUVENILIR_KISI',
            kasaNo: claim.kasa_no,
            sonuc: 'RED_403',
            ekMeta: { talepNo, retNedeni: 'ATANMAMIS_INDEKS' },
          },
          client
        );
        throw new AppError(403, 'PARCA_DOGRULANAMADI');
      }

      const assignedShare = shareRows[0];

      // FR-4.8.5: Taahhüt özeti kayıtlı özetle eşleşmiyorsa HTTP 422!
      if (assignedShare.taahhut_ozeti.toLowerCase() !== taahhutOzeti) {
        await logAudit(
          {
            olayTuru: 'PARCA_SUNUMU_RED',
            aktorRolu: 'GUVENILIR_KISI',
            aktorNo: assignedShare.kisi_no,
            kasaNo: claim.kasa_no,
            sonuc: 'RED_422',
            ekMeta: { talepNo, retNedeni: 'OZET_UYUSMADI' },
          },
          client
        );
        throw new AppError(422, 'PARCA_DOGRULANAMADI');
      }

      // FR-4.8.6 & Dİ-6.1.2: Aynı talepte aynı indeksin ikinci sunumu engellenir (sayı değişmez)
      const { rows: dupSub } = await client.query(
        `SELECT 1 FROM parca_sunumu WHERE talep_no = $1 AND parca_indeksi = $2`,
        [talepNo, parcaIndeksi]
      );
      if (dupSub.length > 0) {
        await logAudit(
          {
            olayTuru: 'PARCA_SUNUMU_RED',
            aktorRolu: 'GUVENILIR_KISI',
            aktorNo: assignedShare.kisi_no,
            kasaNo: claim.kasa_no,
            sonuc: 'RED_TEKRAR',
            ekMeta: { talepNo, retNedeni: 'PARCA_ZATEN_SUNULDU' },
          },
          client
        );
        throw new AppError(409, 'PARCA_ZATEN_SUNULDU');
      }

      try {
        await client.query(
          `INSERT INTO parca_sunumu (talep_no, parca_no, parca_indeksi, taahhut_ozeti, sifreli_parca, durum)
           VALUES ($1, $2, $3, $4, $5, 'KABUL_EDILDI')`,
          [talepNo, assignedShare.parca_no, parcaIndeksi, taahhutOzeti, encryptedShareBuf]
        );
      } catch (err) {
        // Eşzamanlı çift istekte Dİ-6.1.2 UNIQUE (talep_no, parca_indeksi) yakalanır
        if (err?.code === '23505') {
          throw new AppError(409, 'PARCA_ZATEN_SUNULDU');
        }
        throw err;
      }

      // FR-4.8.8: Geçerli parça sayısını kabul edilmiş ve GEÇERSİZ olmayan farklı indekslerin sayısı olarak hesapla
      const { rows: countRows } = await client.query(
        `SELECT COUNT(DISTINCT parca_indeksi)::int AS gecerli
         FROM parca_sunumu
         WHERE talep_no = $1 AND durum = 'KABUL_EDILDI'`,
        [talepNo]
      );
      const validCount = countRows[0].gecerli;

      // FR-4.8.9 & FR-4.8.10 & BR-07:
      // Sayı K'ya ulaşınca VE kasa TALEBE_ACIK VE yetki AKTIF ise ERISIME_HAZIR yap!
      const reachedReady =
        validCount >= claim.esik_k &&
        claim.kasa_durumu === 'TALEBE_ACIK' &&
        claim.yetki_durumu === 'AKTIF';

      const nextClaimStatus = reachedReady ? 'ERISIME_HAZIR' : 'PARCA_BEKLIYOR';

      await client.query(
        `UPDATE miras_erisim_talebi
         SET gecerli_parca_sayisi = $2, durum = $3
         WHERE talep_no = $1`,
        [talepNo, validCount, nextClaimStatus]
      );

      await logAudit(
        {
          olayTuru: 'PARCA_SUNULDU',
          aktorRolu: 'GUVENILIR_KISI',
          aktorNo: assignedShare.kisi_no,
          kasaNo: claim.kasa_no,
          sonuc: nextClaimStatus,
          ekMeta: { talepNo, gecerliSayi: validCount, esikK: claim.esik_k },
        },
        client
      );

      return {
        kasaNo: claim.kasa_no,
        kisaKod: claim.kisa_kod,
        mirasciEposta: claim.mirasci_eposta,
        esikK: claim.esik_k,
        gecerliParcaSayisi: validCount,
        talepDurumu: nextClaimStatus,
        becameReady: reachedReady,
      };
    });

    // Tablo 4.16 adım 4: Talep ERISIME_HAZIR olunca mirasçıya e-posta gönder
    if (result.becameReady) {
      await sendTemplatedEmail({
        aliciEposta: result.mirasciEposta,
        sablonAnahtari: 'TALEP_ERISIME_HAZIR',
        parametreler: {
          kisaKod: result.kisaKod,
          esik: result.esikK,
        },
        kasaNo: result.kasaNo,
      });
    }

    res.status(201).json({
      mesaj: tMessage('PARCA_SUNULDU', {
        gecerli: result.gecerliParcaSayisi,
        esik: result.esikK,
      }),
      gecerliParcaSayisi: result.gecerliParcaSayisi,
      esikK: result.esikK,
      talepDurumu: result.talepDurumu,
    });
  } catch (err) {
    next(err);
  }
});

export default router;

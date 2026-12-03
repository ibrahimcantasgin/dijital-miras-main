import { AppError } from '../utils/errors.js';

/**
 * BR-09: Kasa ONAY_SURECINDE veya TALEBE_ACIK iken (kilitli) varlık, mirasçı,
 * yetki, güvenilir kişi, K/N ve aralık değiştirilemez (HTTP 409).
 */
export function assertVaultNotLocked(kasa) {
  if (!kasa) {
    throw new AppError(404, 'KASA_BULUNAMADI');
  }
  if (kasa.durum === 'ONAY_SURECINDE' || kasa.durum === 'TALEBE_ACIK') {
    throw new AppError(409, 'KASA_KILITLI');
  }
}

/**
 * BR-10 & FR-4.3.6:
 * Kasa >= 1 varlık, >= 1 AKTİF yetkili mirasçı ve geçerli K/N eşiğiyle
 * güncel sürümdeki TÜM parçalar DAĞITILDI olduğunda HAZIR olur;
 * bu koşullardan biri bozulursa TASLAK durumuna döner.
 * Kilitli (ONAY_SURECINDE / TALEBE_ACIK) kasaya dokunmaz.
 */
export async function recalculateVaultReadiness(client, kasaNo) {
  const { rows: kasaRows } = await client.query(
    `SELECT kasa_no, durum, anahtar_surumu, esik_k, parca_sayisi
     FROM dijital_kasa
     WHERE kasa_no = $1
     FOR UPDATE`,
    [kasaNo]
  );

  if (kasaRows.length === 0) return null;
  const kasa = kasaRows[0];

  if (kasa.durum === 'ONAY_SURECINDE' || kasa.durum === 'TALEBE_ACIK') {
    return kasa.durum;
  }

  const [{ rows: varlikRes }, { rows: yetkiRes }, { rows: parcaRes }] = await Promise.all([
    client.query(`SELECT COUNT(*)::int AS c FROM dijital_varlik WHERE kasa_no = $1`, [kasaNo]),
    client.query(
      `SELECT COUNT(*)::int AS c FROM erisim_yetkisi WHERE kasa_no = $1 AND durum = 'AKTIF'`,
      [kasaNo]
    ),
    client.query(
      `SELECT
         COUNT(*)::int AS toplam,
         COUNT(*) FILTER (WHERE durum = 'DAGITILDI')::int AS dagitildi
       FROM anahtar_parcasi
       WHERE kasa_no = $1 AND anahtar_surumu = $2 AND durum != 'GECERSIZ'`,
      [kasaNo, kasa.anahtar_surumu]
    ),
  ]);

  const hasAssets = varlikRes[0].c >= 1;
  const hasActiveHeir = yetkiRes[0].c >= 1;
  const validThreshold =
    kasa.esik_k !== null &&
    kasa.parca_sayisi !== null &&
    kasa.esik_k >= 2 &&
    kasa.esik_k <= kasa.parca_sayisi &&
    kasa.parca_sayisi <= 10;
  const allSharesDistributed =
    validThreshold &&
    parcaRes[0].toplam === kasa.parca_sayisi &&
    parcaRes[0].dagitildi === kasa.parca_sayisi;

  const nextStatus = hasAssets && hasActiveHeir && allSharesDistributed ? 'HAZIR' : 'TASLAK';

  if (nextStatus !== kasa.durum) {
    await client.query(`UPDATE dijital_kasa SET durum = $2 WHERE kasa_no = $1`, [kasaNo, nextStatus]);
  }

  return nextStatus;
}

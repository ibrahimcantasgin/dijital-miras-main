import { appPool } from '../config/db.js';
import { formatIstanbulDateTime } from '../utils/time.js';

// FR-4.10.2 & NFR-5.2.4: Denetim meta verisinde asla bulunmaması gereken anahtarlar
const FORBIDDEN_META_KEYS = new Set([
  'parola',
  'password',
  'dogrulayici',
  'verifier',
  'otp',
  'kod',
  'parca',
  'share',
  'icerik',
  'content',
  'anahtar',
  'key',
  'eposta',
  'email',
]);

function sanitizeMeta(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const clean = {};
  for (const [k, v] of Object.entries(meta)) {
    if (FORBIDDEN_META_KEYS.has(k.toLowerCase())) continue;
    if (typeof v === 'string' && v.length > 120) continue;
    clean[k] = v;
  }
  return Object.keys(clean).length > 0 ? clean : null;
}

/**
 * İçeriksiz denetim kaydı ekler (FR-4.10.2, FR-4.10.4, Dİ-6.1.5).
 * dbClient olarak appPool, cronPool veya aktif transaction client verilebilir.
 */
export async function logAudit(
  { olayTuru, aktorRolu, aktorNo = null, kasaNo = null, sonuc, ekMeta = null },
  dbClient = appPool
) {
  const safeMeta = sanitizeMeta(ekMeta);
  const { rows } = await dbClient.query(
    `INSERT INTO denetim_kaydi (olay_turu, aktor_rolu, aktor_no, kasa_no, sonuc, ek_meta)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING kayit_no, olay_no, zaman`,
    [olayTuru, aktorRolu, aktorNo, kasaNo, sonuc, safeMeta]
  );
  return rows[0];
}

/**
 * UC-12: Denetim günlüğünü yeniden eskiye, sayfa başına 50 kayıt olarak listeler.
 * Tarih aralığı, olay türü veya kasa no ile filtreleme destekler.
 */
export async function queryAuditLogs({ baslangic, bitis, olayTuru, kasaNo, sayfa = 1 }) {
  const limit = 50;
  const pageNum = Math.max(1, Number(sayfa) || 1);
  const offset = (pageNum - 1) * limit;

  const where = [];
  const params = [];

  if (baslangic) {
    params.push(new Date(baslangic));
    where.push(`zaman >= $${params.length}`);
  }
  if (bitis) {
    params.push(new Date(bitis));
    where.push(`zaman <= $${params.length}`);
  }
  if (olayTuru) {
    params.push(String(olayTuru));
    where.push(`olay_turu = $${params.length}`);
  }
  if (kasaNo !== undefined && kasaNo !== null && kasaNo !== '') {
    params.push(Number(kasaNo));
    where.push(`kasa_no = $${params.length}`);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const countRes = await appPool.query(
    `SELECT COUNT(*)::int AS toplam FROM denetim_kaydi ${whereSql}`,
    params
  );

  params.push(limit, offset);
  const dataRes = await appPool.query(
    `SELECT kayit_no, olay_no, zaman, olay_turu, aktor_rolu, aktor_no, kasa_no, sonuc, ek_meta
     FROM denetim_kaydi
     ${whereSql}
     ORDER BY zaman DESC, kayit_no DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );

  return {
    toplam: countRes.rows[0].toplam,
    sayfa: pageNum,
    sayfaBoyutu: limit,
    kayitlar: dataRes.rows.map((r) => ({
      kayitNo: Number(r.kayit_no),
      olayNo: r.olay_no,
      zamanUtc: r.zaman,
      zamanIstanbul: formatIstanbulDateTime(r.zaman),
      olayTuru: r.olay_turu,
      aktorRolu: r.aktor_rolu,
      aktorNo: r.aktor_no,
      kasaNo: r.kasa_no,
      sonuc: r.sonuc,
      ekMeta: r.ek_meta,
    })),
  };
}

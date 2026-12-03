import { appPool } from '../config/db.js';
import { AppError } from '../utils/errors.js';

const WINDOW_MINUTES = 15;
const MAX_FAILED_ATTEMPTS = 5;

/**
 * FR-4.1.5 & NFR-5.2.2:
 * Adres başına 15 dakika içinde 5 başarısız parola veya OTP denemesinden sonra
 * 15 dakika boyunca (6. denemede doğru parola/OTP bile olsa!) giriş izni vermez.
 */
export async function assertNotRateLimited(eposta, tur) {
  const { rows } = await appPool.query(
    `SELECT COUNT(*)::int AS basarisiz_sayisi, MAX(deneme_zamani) AS son_basarisiz
     FROM giris_denemesi
     WHERE eposta = $1
       AND tur = $2
       AND basarili = FALSE
       AND deneme_zamani >= NOW() - ($3 || ' minutes')::interval`,
    [eposta, tur, WINDOW_MINUTES]
  );

  if (rows[0].basarisiz_sayisi >= MAX_FAILED_ATTEMPTS) {
    throw new AppError(429, 'HESAP_KILITLI');
  }
}

export async function recordAuthAttempt(eposta, tur, basarili) {
  await appPool.query(
    `INSERT INTO giris_denemesi (eposta, tur, basarili)
     VALUES ($1, $2, $3)`,
    [eposta, tur, basarili]
  );
}

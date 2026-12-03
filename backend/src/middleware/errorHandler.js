import crypto from 'node:crypto';
import { AppError, tError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

/**
 * Tablo 3.2 & NFR-5.2.11:
 * Tüm hata yanıtları {"kod","mesaj","olayNo"} biçiminde döner.
 * Yığın izi (stack trace), düz içerik veya kişisel veri ASLA dışarı sızdırılmaz.
 */
export function errorHandler(err, req, res, _next) {
  if (err instanceof AppError) {
    return res.status(err.statusCode).json(err.toJSON());
  }

  // Express JSON body çok büyükse (413)
  if (err?.type === 'entity.too.large') {
    const appErr = new AppError(413, 'VARLIK_COK_BUYUK');
    return res.status(413).json(appErr.toJSON());
  }

  // Geçersiz JSON sözdizimi
  if (err?.type === 'entity.parse.failed') {
    const appErr = new AppError(400, 'GECERSIZ_ISTEK');
    return res.status(400).json(appErr.toJSON());
  }

  const olayNo = crypto.randomUUID();
  logger.error('BEKLENMEYEN_SUNUCU_HATASI', {
    olayNo,
    yol: req.path,
    yontem: req.method,
    pgKodu: err?.code || null,
  });

  return res.status(500).json({
    kod: 'GENEL_HATA',
    mesaj: tError('GENEL_HATA'),
    olayNo,
  });
}

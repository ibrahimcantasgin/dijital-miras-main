import { AppError } from '../utils/errors.js';
import { logAudit } from '../services/auditService.js';

/**
 * NFR-5.2.3, FR-4.10.1, FR-4.10.3, BR-12:
 * Rol bazlı yetkilendirme. Yetkisiz erişim girişimi HTTP 403 ile reddedilir ve
 * içeriksiz denetim kaydı oluşturulur (FR-4.10.4).
 */
export function requireRoles(...allowedRoles) {
  return async (req, res, next) => {
    if (!req.user) {
      return next(new AppError(401, 'OTURUM_GEREKLI'));
    }
    if (!allowedRoles.includes(req.user.rol)) {
      const kasaNoParam = req.params?.kasaNo ? Number(req.params.kasaNo) : null;
      try {
        await logAudit({
          olayTuru: 'YETKISIZ_ERISIM_DENEMESI',
          aktorRolu: req.user.rol,
          aktorNo: req.user.kullaniciNo || null,
          kasaNo: Number.isInteger(kasaNoParam) ? kasaNoParam : null,
          sonuc: 'RED_403',
          ekMeta: { yol: req.baseUrl + req.path, yontem: req.method },
        });
      } catch {
        // Denetim kaydı hatası 403 yanıtını engellemesin
      }
      return next(new AppError(403, 'YETKISIZ_ERISIM'));
    }
    return next();
  };
}

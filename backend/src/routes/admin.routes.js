import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireRoles } from '../middleware/rbac.js';
import { queryAuditLogs } from '../services/auditService.js';

const router = express.Router();

// FR-4.10.1 & BR-12: Denetim günlüğü YALNIZCA Sistem Yöneticisi rolüne açıktır (diğer roller 403!)
router.use(requireAuth, requireRoles('SISTEM_YONETICISI'));

// ----------------------------------------------------------------------------
// GET /api/admin/audit-logs — UC-12 Denetim Günlüğünü Görüntüle
// Yeniden eskiye, sayfa başı 50 kayıt; tarih aralığı, olay türü, kasa no filtreli
// ----------------------------------------------------------------------------
router.get('/audit-logs', async (req, res, next) => {
  try {
    const { baslangic, bitis, olayTuru, kasaNo, sayfa } = req.query || {};
    const data = await queryAuditLogs({ baslangic, bitis, olayTuru, kasaNo, sayfa });
    res.json(data);
  } catch (err) {
    next(err);
  }
});

export default router;

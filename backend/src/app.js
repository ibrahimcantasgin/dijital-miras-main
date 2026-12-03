import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { env } from './config/env.js';
import { appPool } from './config/db.js';
import { errorHandler } from './middleware/errorHandler.js';
import { AppError } from './utils/errors.js';

import authRoutes from './routes/auth.routes.js';
import vaultRoutes from './routes/vault.routes.js';
import heirRoutes from './routes/heir.routes.js';
import sharesRoutes from './routes/shares.routes.js';
import lifeProofRoutes from './routes/lifeProof.routes.js';
import securityRoutes from './routes/security.routes.js';
import claimRoutes from './routes/claim.routes.js';
import guardianRoutes from './routes/guardian.routes.js';
import adminRoutes from './routes/admin.routes.js';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: false, // Nginx/Frontend CSP yönetir
      hsts: env.nodeEnv === 'production' ? { maxAge: 31536000, includeSubDomains: true } : false,
    })
  );

  app.use(
    cors({
      origin: env.nodeEnv === 'development' ? ['http://localhost:5173', 'https://localhost', env.appBaseUrl] : env.appBaseUrl,
      credentials: true,
    })
  );

  app.use(cookieParser());
  // 1 MB düz varlık + Base64 kodlama (~1.34 MB) + JSON zarfı için 2 MB tavan
  app.use(express.json({ limit: '2mb' }));

  // Sağlık kontrolü (NFR-5.3.3 & Docker healthcheck)
  app.get('/api/health', async (_req, res) => {
    try {
      await appPool.query('SELECT 1');
      res.json({ durum: 'SAGLIKLI', zaman: new Date().toISOString() });
    } catch {
      res.status(503).json({ durum: 'HATA' });
    }
  });

  // REST API Rotaları
  app.use('/api/auth', authRoutes);
  app.use('/api/vaults', vaultRoutes);
  app.use('/api/vaults', heirRoutes);
  app.use('/api/vaults', sharesRoutes);
  app.use('/api/vaults', lifeProofRoutes);
  app.use('/api/security', securityRoutes);
  app.use('/api/claims', claimRoutes);
  app.use('/api/guardian', guardianRoutes);
  app.use('/api/admin', adminRoutes);

  // Bulunamayan API uç noktası
  app.use('/api/*', (_req, _res, next) => {
    next(new AppError(404, 'GECERSIZ_ISTEK'));
  });

  // Global hata yakalayıcı (Tablo 3.2 & NFR-5.2.11: yığın izi / içerik sızıntısı 0)
  app.use(errorHandler);

  return app;
}

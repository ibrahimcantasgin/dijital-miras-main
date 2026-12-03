import cron from 'node-cron';
import argon2 from 'argon2';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { appPool, closePools } from './config/db.js';
import { normalizeEmail } from './utils/emailNormalize.js';
import { logger } from './utils/logger.js';
import { runDeadManSwitchScan, runEmailRetries } from './services/dmsService.js';
import { SERVER_ARGON2_OPTIONS } from './routes/auth.routes.js';

async function bootstrapAdminAccount() {
  const adminEmail = normalizeEmail(env.adminEmail);
  if (!adminEmail || !env.adminPassword || env.adminPassword.length < 12) return;

  const { rows } = await appPool.query(
    `SELECT kullanici_no FROM kullanici WHERE eposta = $1`,
    [adminEmail]
  );
  if (rows.length === 0) {
    const hash = await argon2.hash(env.adminPassword, SERVER_ARGON2_OPTIONS);
    await appPool.query(
      `INSERT INTO kullanici (eposta, rol, durum, giris_dogrulayici_ozeti)
       VALUES ($1, 'SISTEM_YONETICISI', 'ETKIN', $2)`,
      [adminEmail, hash]
    );
    logger.info('YONETICI_HESABI_OLUSTURULDU');
  }
}

async function start() {
  await bootstrapAdminAccount();

  const app = createApp();
  const server = app.listen(env.port, () => {
    logger.info('SUNUCU_BASLATILDI', { port: env.port, ortam: env.nodeEnv });
  });

  // node-cron v3.0.3: API sürecinde çalışan Dead Man's Switch zamanlayıcısı (Tablo 2.2 & 2.3)
  let dmsTask = null;
  let retryTask = null;

  if (env.cronEnabled) {
    dmsTask = cron.schedule(env.cronSchedule, async () => {
      try {
        const res = await runDeadManSwitchScan();
        logger.info('DMS_TARAMA_TAMAMLANDI', res);
      } catch (err) {
        logger.error('DMS_TARAMA_HATASI', { kod: err?.code || 'ERR' });
      }
    });

    retryTask = cron.schedule(env.cronRetrySchedule, async () => {
      try {
        const count = await runEmailRetries();
        if (count > 0) logger.info('EPOSTA_KUYRUK_ISLEDI', { adet: count });
      } catch (err) {
        logger.error('EPOSTA_KUYRUK_HATASI', { kod: err?.code || 'ERR' });
      }
    });

    logger.info('ZAMANLAYICI_ETKIN', {
      dmsTakvim: env.cronSchedule,
      kuyrukTakvim: env.cronRetrySchedule,
    });
  }

  async function shutdown() {
    logger.info('SUNUCU_KAPATILIYOR');
    if (dmsTask) dmsTask.stop();
    if (retryTask) retryTask.stop();
    server.close(async () => {
      await closePools();
      process.exit(0);
    });
  }

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

start().catch((err) => {
  logger.error('BASLATMA_HATASI', { kod: err?.code || 'ERR' });
  process.exit(1);
});

import dotenv from 'dotenv';

dotenv.config();

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT || 4000),
  appBaseUrl: (process.env.APP_BASE_URL || 'https://localhost').replace(/\/$/, ''),

  databaseUrl: process.env.DATABASE_URL || 'postgresql://dm_app:dm_app_dev_password_change_me@localhost:5432/dijital_miras',
  cronDatabaseUrl: process.env.CRON_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://dm_cron:dm_cron_dev_password_change_me@localhost:5432/dijital_miras',

  jwtSecret: process.env.JWT_SECRET || 'dev_secret_key_change_in_production_minimum_64_characters_required',
  cookieSecure: process.env.COOKIE_SECURE !== 'false',
  ownerIdleTimeoutMinutes: Number(process.env.OWNER_IDLE_TIMEOUT_MINUTES || 30),
  otherIdleTimeoutMinutes: Number(process.env.OTHER_IDLE_TIMEOUT_MINUTES || 15),

  smtp: {
    host: process.env.SMTP_HOST || 'localhost',
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    requireTLS: process.env.SMTP_REQUIRE_TLS !== 'false',
    rejectUnauthorized: process.env.SMTP_REJECT_UNAUTHORIZED !== 'false',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.SMTP_FROM || 'Dijital Miras <bildirim@dijitalmiras.local>',
  },

  cronSchedule: process.env.CRON_SCHEDULE || '0 3 * * *',
  cronRetrySchedule: process.env.CRON_RETRY_SCHEDULE || '*/5 * * * *',
  cronEnabled: process.env.CRON_ENABLED !== 'false',

  adminEmail: process.env.ADMIN_EMAIL || 'yonetici@dijitalmiras.local',
  adminPassword: process.env.ADMIN_PASSWORD || 'Yonetici!GucluParola2026',
};

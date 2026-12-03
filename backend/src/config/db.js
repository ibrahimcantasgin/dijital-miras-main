import pg from 'pg';
import { env } from './env.js';

const { Pool } = pg;

// Uygulama havuzu (dm_app rolü: denetim_kaydi yalnız INSERT/SELECT — Dİ-6.1.5)
export const appPool = new Pool({
  connectionString: env.databaseUrl,
  max: 20,
  idleTimeoutMillis: 30000,
});

// Zamanlayıcı havuzu (dm_cron rolü: dijital_varlik & parca_sunumu yasak — FR-4.5.11)
export const cronPool = new Pool({
  connectionString: env.cronDatabaseUrl,
  max: 5,
  idleTimeoutMillis: 30000,
});

/**
 * Satır kilitli (FOR UPDATE) atomik durum geçişleri için transaction yardımcısı (Dİ-6.1.4).
 */
export async function withTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Rollback hatasını yut, asıl hatayı fırlat
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function closePools() {
  await Promise.all([appPool.end(), cronPool.end()]);
}

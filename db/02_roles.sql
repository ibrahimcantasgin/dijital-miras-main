-- ============================================================================
-- Dijital Miras: En Az Yetki (Least Privilege) PostgreSQL Rolleri
-- Dİ-6.1.5 & NFR-5.2.7: Uygulama rolü denetim_kaydi üzerinde yalnız INSERT/SELECT
-- FR-4.5.11 & BR-06: Zamanlayıcı rolü dijital_varlik ve parca_sunumu tablolarına erişemez!
-- ============================================================================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dm_app') THEN
    CREATE ROLE dm_app LOGIN PASSWORD 'dm_app_dev_password_change_me';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dm_cron') THEN
    CREATE ROLE dm_cron LOGIN PASSWORD 'dm_cron_dev_password_change_me';
  END IF;
END
$$;

-- Önce tüm varsayılan izinleri temizle
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM dm_app, dm_cron;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM dm_app, dm_cron;
GRANT USAGE ON SCHEMA public TO dm_app, dm_cron;

-- ----------------------------------------------------------------------------
-- dm_app (REST API uygulama rolü)
-- ----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
  aydinlatma_metni,
  kullanici,
  aydinlatma_onayi,
  eposta_dogrulama,
  otp_kodu,
  giris_denemesi,
  dijital_kasa,
  dijital_varlik,
  mirasci,
  erisim_yetkisi,
  guvenilir_kisi,
  anahtar_parcasi,
  yasam_kaniti_sureci,
  surec_hatirlatmasi,
  eposta_kuyrugu,
  miras_erisim_talebi,
  parca_sunumu
TO dm_app;

-- Dİ-6.1.5 & NFR-5.2.7: Denetim günlüğü YALNIZ eklenebilir (UPDATE/DELETE yasak!)
GRANT SELECT, INSERT ON denetim_kaydi TO dm_app;
REVOKE UPDATE, DELETE, TRUNCATE ON denetim_kaydi FROM dm_app;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO dm_app;

-- ----------------------------------------------------------------------------
-- dm_cron (Zamanlayıcı / Dead Man's Switch rolü — FR-4.5.11 & BR-06)
-- dijital_varlik ve parca_sunumu tablolarına HİÇBİR YETKİ VERİLMEZ!
-- ----------------------------------------------------------------------------
GRANT SELECT ON kullanici, mirasci, erisim_yetkisi TO dm_cron;
GRANT SELECT, UPDATE ON dijital_kasa TO dm_cron;
GRANT SELECT, INSERT, UPDATE ON yasam_kaniti_sureci, surec_hatirlatmasi, eposta_kuyrugu TO dm_cron;
GRANT SELECT, INSERT ON denetim_kaydi TO dm_cron;

REVOKE ALL ON dijital_varlik FROM dm_cron;
REVOKE ALL ON parca_sunumu FROM dm_cron;
REVOKE UPDATE, DELETE, TRUNCATE ON denetim_kaydi FROM dm_cron;

GRANT USAGE, SELECT ON SEQUENCE
  yasam_kaniti_sureci_surec_no_seq,
  surec_hatirlatmasi_hatirlatma_no_seq,
  eposta_kuyrugu_kuyruk_no_seq,
  denetim_kaydi_kayit_no_seq
TO dm_cron;

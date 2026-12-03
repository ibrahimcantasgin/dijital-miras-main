-- ============================================================================
-- Dijital Miras: Sıfır Bilgi Dijital Miras Kasası
-- PostgreSQL 16.2 Veritabanı Şeması
-- İsterler: Dİ-6.1.1, Dİ-6.1.2, Dİ-6.1.3, Dİ-6.1.4, Dİ-6.1.5, Şekil 6.1
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- Enum Türleri (Tablo 4.1 & Şekil 6.1)
-- ----------------------------------------------------------------------------
DO $$ BEGIN
  CREATE TYPE hesap_durumu AS ENUM ('DOGRULAMA_BEKLIYOR', 'ETKIN');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE kullanici_rolu AS ENUM ('KASA_SAHIBI', 'SISTEM_YONETICISI');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE kasa_durumu AS ENUM ('TASLAK', 'HAZIR', 'ONAY_SURECINDE', 'TALEBE_ACIK');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE yetki_durumu AS ENUM ('YOK', 'AKTIF', 'GERI_ALINDI');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE parca_durumu AS ENUM ('DAGITIM_BEKLIYOR', 'DAGITILDI', 'GECERSIZ');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE surec_durumu AS ENUM ('SURUYOR', 'SURE_DOLDU', 'SAHIP_TARAFINDAN_IPTAL');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE talep_durumu AS ENUM ('PARCA_BEKLIYOR', 'ERISIME_HAZIR', 'IPTAL');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE sunum_durumu AS ENUM ('KABUL_EDILDI', 'GECERSIZ');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ----------------------------------------------------------------------------
-- 1. Aydınlatma Metni Sürümleri (Dİ-6.1.6, FR-4.1.4)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS aydinlatma_metni (
  metin_surumu      VARCHAR(32) PRIMARY KEY,
  baslik            TEXT NOT NULL,
  icerik            TEXT NOT NULL,
  etkin             BOOLEAN NOT NULL DEFAULT FALSE,
  yayin_zamani      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 2. Kullanıcılar (Kasa Sahibi ve Sistem Yöneticisi) (Şekil 6.1)
--    Sıfır Bilgi: Ana parola asla saklanmaz; yalnız Argon2id özeti tutulur.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS kullanici (
  kullanici_no            SERIAL PRIMARY KEY,
  eposta                  VARCHAR(320) NOT NULL UNIQUE,
  rol                     kullanici_rolu NOT NULL DEFAULT 'KASA_SAHIBI',
  durum                   hesap_durumu NOT NULL DEFAULT 'DOGRULAMA_BEKLIYOR',
  -- Kasa Sahibi: istemcide türetilen giriş doğrulayıcısının Argon2id özeti
  -- Yönetici: yönetici parolasının Argon2id özeti
  giris_dogrulayici_ozeti TEXT NOT NULL,
  -- Kasa Sahibi: istemci Argon2id tuz değeri (Base64)
  istemci_tuzu            VARCHAR(128),
  oturum_surumu           INTEGER NOT NULL DEFAULT 1,
  son_giris               TIMESTAMPTZ,
  olusturma_zamani        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_eposta_ascii_kucuk CHECK (eposta = LOWER(eposta))
);

-- ----------------------------------------------------------------------------
-- 3. Aydınlatma Onayları (FR-4.1.4, Dİ-6.1.6, Şekil 6.1)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS aydinlatma_onayi (
  onay_no       SERIAL PRIMARY KEY,
  kullanici_no  INTEGER NOT NULL REFERENCES kullanici(kullanici_no) ON DELETE CASCADE,
  metin_surumu  VARCHAR(32) NOT NULL REFERENCES aydinlatma_metni(metin_surumu),
  onay_zamani   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (kullanici_no, metin_surumu)
);

-- ----------------------------------------------------------------------------
-- 4. E-posta Doğrulama ve Tek Kullanımlık Bağlantı / OTP Kayıtları (FR-4.7.1)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS eposta_dogrulama (
  dogrulama_no    SERIAL PRIMARY KEY,
  kullanici_no    INTEGER NOT NULL REFERENCES kullanici(kullanici_no) ON DELETE CASCADE,
  belirtec_ozeti  CHAR(64) NOT NULL UNIQUE, -- SHA-256 hex
  son_gecerlilik  TIMESTAMPTZ NOT NULL,
  kullanildi      BOOLEAN NOT NULL DEFAULT FALSE,
  olusturma_zamani TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS otp_kodu (
  otp_no           SERIAL PRIMARY KEY,
  eposta           VARCHAR(320) NOT NULL,
  hedef_rol        VARCHAR(32) NOT NULL CHECK (hedef_rol IN ('MIRASCI', 'GUVENILIR_KISI')),
  kod_ozeti        CHAR(64) NOT NULL, -- SHA-256 hex (düz OTP asla saklanmaz)
  son_gecerlilik   TIMESTAMPTZ NOT NULL,
  kullanildi       BOOLEAN NOT NULL DEFAULT FALSE,
  olusturma_zamani TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_otp_eposta_rol ON otp_kodu (eposta, hedef_rol, son_gecerlilik DESC);

-- ----------------------------------------------------------------------------
-- 5. Kaba Kuvvet Koruma (FR-4.1.5, NFR-5.2.2)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS giris_denemesi (
  deneme_no       SERIAL PRIMARY KEY,
  eposta          VARCHAR(320) NOT NULL,
  tur             VARCHAR(32) NOT NULL CHECK (tur IN ('PAROLA', 'OTP')),
  basarili        BOOLEAN NOT NULL,
  deneme_zamani   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_giris_denemesi_pencere
  ON giris_denemesi (eposta, tur, deneme_zamani DESC);

-- ----------------------------------------------------------------------------
-- 6. Dijital Kasa (Şekil 6.1, Dİ-6.1.1, Dİ-6.1.3)
--    Sıfır Bilgi: Kasa adı ve anahtarı BYTEA (şifreli/sarmalanmış).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dijital_kasa (
  kasa_no                   SERIAL PRIMARY KEY,
  sahip_no                  INTEGER NOT NULL REFERENCES kullanici(kullanici_no) ON DELETE CASCADE,
  kisa_kod                  VARCHAR(16) NOT NULL UNIQUE, -- örn: DM1-7QK2
  sifreli_ad                BYTEA NOT NULL,               -- 12B IV || AES-256-GCM ciphertext+tag
  sarmalanmis_kasa_anahtari BYTEA NOT NULL,               -- masterKey ile sarmalanmış 256-bit vaultKey
  durum                     kasa_durumu NOT NULL DEFAULT 'TASLAK',
  anahtar_surumu            INTEGER NOT NULL DEFAULT 1 CHECK (anahtar_surumu >= 1),
  esik_k                    INTEGER,
  parca_sayisi              INTEGER,
  yasam_kaniti_araligi_gun  INTEGER NOT NULL DEFAULT 90 CHECK (yasam_kaniti_araligi_gun IN (30, 60, 90, 180)),
  son_yasam_kaniti          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  olusturma_zamani          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Dİ-6.1.3 & BR-03: 2 <= K <= N <= 10 denetim kısıtı (ayarlandığında)
  CONSTRAINT chk_esik_araligi CHECK (
    (esik_k IS NULL AND parca_sayisi IS NULL)
    OR (esik_k >= 2 AND esik_k <= parca_sayisi AND parca_sayisi <= 10)
  )
);

CREATE INDEX IF NOT EXISTS idx_dijital_kasa_sahip ON dijital_kasa (sahip_no);
CREATE INDEX IF NOT EXISTS idx_dijital_kasa_tarama ON dijital_kasa (durum, son_yasam_kaniti);

-- ----------------------------------------------------------------------------
-- 7. Dijital Varlık (Şekil 6.1, Dİ-6.1.1, FR-4.2.2, FR-4.2.3, FR-4.2.5)
--    Sıfır Bilgi: İçerik, başlık ve tür düz metin olarak YOKTUR; yalnız BYTEA.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dijital_varlik (
  varlik_no        SERIAL PRIMARY KEY,
  kasa_no          INTEGER NOT NULL REFERENCES dijital_kasa(kasa_no) ON DELETE CASCADE,
  istek_anahtari   VARCHAR(128) NOT NULL, -- FR-4.2.5 idempotency key
  iv               BYTEA NOT NULL CHECK (octet_length(iv) = 12), -- FR-4.2.3: 96-bit IV
  sifreli_icerik   BYTEA NOT NULL,
  boyut            INTEGER NOT NULL CHECK (boyut > 0 AND boyut <= 1572864), -- 1 MB düz içerik + şifreleme payı
  eklenme_zamani   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (kasa_no, istek_anahtari)
);

CREATE INDEX IF NOT EXISTS idx_dijital_varlik_kasa ON dijital_varlik (kasa_no);

-- ----------------------------------------------------------------------------
-- 8. Mirasçı ve Erişim Yetkisi (Şekil 6.1, FR-4.3.1..FR-4.3.7)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS mirasci (
  mirasci_no       SERIAL PRIMARY KEY,
  kasa_no          INTEGER NOT NULL REFERENCES dijital_kasa(kasa_no) ON DELETE CASCADE,
  eposta           VARCHAR(320) NOT NULL,
  sifreli_ad_soyad BYTEA NOT NULL, -- Ad soyad ve yakınlık bilgisi şifreli (KVKK)
  bildirim_durumu  VARCHAR(32) NOT NULL DEFAULT 'GONDERILDI',
  olusturma_zamani TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_mirasci_eposta_kucuk CHECK (eposta = LOWER(eposta)),
  UNIQUE (kasa_no, eposta) -- FR-4.3.2
);

CREATE TABLE IF NOT EXISTS erisim_yetkisi (
  yetki_no           SERIAL PRIMARY KEY,
  mirasci_no         INTEGER NOT NULL UNIQUE REFERENCES mirasci(mirasci_no) ON DELETE CASCADE,
  kasa_no            INTEGER NOT NULL REFERENCES dijital_kasa(kasa_no) ON DELETE CASCADE,
  durum              yetki_durumu NOT NULL DEFAULT 'YOK',
  verilme_zamani     TIMESTAMPTZ,
  geri_alinma_zamani TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_erisim_yetkisi_kasa_durum ON erisim_yetkisi (kasa_no, durum);

-- ----------------------------------------------------------------------------
-- 9. Güvenilir Kişi ve Anahtar Parçası (Şekil 6.1, FR-4.4.1..FR-4.4.10)
--    Sıfır Bilgi: Parça değeri ASLA saklanmaz; yalnız SHA-256 taahhüt özeti!
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS guvenilir_kisi (
  kisi_no          SERIAL PRIMARY KEY,
  kasa_no          INTEGER NOT NULL REFERENCES dijital_kasa(kasa_no) ON DELETE CASCADE,
  eposta           VARCHAR(320) NOT NULL,
  sifreli_ad       BYTEA NOT NULL,
  olusturma_zamani TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_gk_eposta_kucuk CHECK (eposta = LOWER(eposta)),
  UNIQUE (kasa_no, eposta)
);

CREATE TABLE IF NOT EXISTS anahtar_parcasi (
  parca_no         SERIAL PRIMARY KEY,
  kasa_no          INTEGER NOT NULL REFERENCES dijital_kasa(kasa_no) ON DELETE CASCADE,
  kisi_no          INTEGER NOT NULL REFERENCES guvenilir_kisi(kisi_no) ON DELETE CASCADE,
  anahtar_surumu   INTEGER NOT NULL CHECK (anahtar_surumu >= 1),
  indeks           INTEGER NOT NULL CHECK (indeks >= 1 AND indeks <= 10),
  taahhut_ozeti    CHAR(64) NOT NULL, -- SHA-256 hex
  durum            parca_durumu NOT NULL DEFAULT 'DAGITIM_BEKLIYOR',
  teslim_zamani    TIMESTAMPTZ,
  olusturma_zamani TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (kasa_no, anahtar_surumu, indeks),
  UNIQUE (kasa_no, anahtar_surumu, kisi_no) -- BR-03: her güvenilir kişiye sürüm başına 1 parça
);

CREATE INDEX IF NOT EXISTS idx_anahtar_parcasi_kasa_surum ON anahtar_parcasi (kasa_no, anahtar_surumu, durum);

-- ----------------------------------------------------------------------------
-- 10. Yaşam Kanıtı Süreci ve Kademe Hatırlatmaları (FR-4.5.1..FR-4.5.10, Dİ-6.1.3)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS yasam_kaniti_sureci (
  surec_no              SERIAL PRIMARY KEY,
  kasa_no               INTEGER NOT NULL REFERENCES dijital_kasa(kasa_no) ON DELETE CASCADE,
  durum                 surec_durumu NOT NULL DEFAULT 'SURUYOR',
  baslangic             TIMESTAMPTZ NOT NULL, -- İlk hatırlatmanın SMTP 2xx kabul anı (FR-4.5.2)
  son_gonderilen_kademe INTEGER NOT NULL DEFAULT 0,
  kapanis_zamani        TIMESTAMPTZ
);

-- Dİ-6.1.3: Kasa başına en fazla tek açık süreç (SURUYOR veya SURE_DOLDU)
CREATE UNIQUE INDEX IF NOT EXISTS uq_kasa_tek_acik_surec
  ON yasam_kaniti_sureci (kasa_no)
  WHERE durum IN ('SURUYOR', 'SURE_DOLDU');

CREATE TABLE IF NOT EXISTS surec_hatirlatmasi (
  hatirlatma_no    SERIAL PRIMARY KEY,
  surec_no         INTEGER NOT NULL REFERENCES yasam_kaniti_sureci(surec_no) ON DELETE CASCADE,
  kademe           INTEGER NOT NULL CHECK (kademe IN (0, 7, 14, 21, 28)),
  gonderim_zamani  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  smtp_yanit_kodu  VARCHAR(16) NOT NULL,
  -- Dİ-6.1.3 & FR-4.5.5: (süreç, kademe) başına tek hatırlatma
  UNIQUE (surec_no, kademe)
);

-- Geçici SMTP 4xx hatalarında 5, 15, 60 dk yeniden deneme kuyruğu (NFR-5.3.3)
CREATE TABLE IF NOT EXISTS eposta_kuyrugu (
  kuyruk_no        SERIAL PRIMARY KEY,
  alici_eposta     VARCHAR(320) NOT NULL,
  sablon_anahtari  VARCHAR(64) NOT NULL,
  parametreler     JSONB NOT NULL DEFAULT '{}'::jsonb,
  deneme_sayisi    INTEGER NOT NULL DEFAULT 0,
  sonraki_deneme   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  son_hata_kodu    VARCHAR(32),
  tamamlandi       BOOLEAN NOT NULL DEFAULT FALSE,
  olusturma_zamani TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 11. Miras Erişim Talebi ve Parça Sunumu (FR-4.7, FR-4.8, FR-4.9, Dİ-6.1.2, Dİ-6.1.3)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS miras_erisim_talebi (
  talep_no                        SERIAL PRIMARY KEY,
  kasa_no                         INTEGER NOT NULL REFERENCES dijital_kasa(kasa_no) ON DELETE CASCADE,
  surec_no                        INTEGER NOT NULL REFERENCES yasam_kaniti_sureci(surec_no) ON DELETE CASCADE,
  mirasci_no                      INTEGER NOT NULL REFERENCES mirasci(mirasci_no) ON DELETE CASCADE,
  anahtar_surumu                  INTEGER NOT NULL,
  durum                           talep_durumu NOT NULL DEFAULT 'PARCA_BEKLIYOR',
  gecerli_parca_sayisi            INTEGER NOT NULL DEFAULT 0,
  talep_acik_anahtari             BYTEA NOT NULL, -- RSA-OAEP 3072 SPKI
  sarmalanmis_talep_ozel_anahtari BYTEA NOT NULL, -- Talep parolasıyla sarmalanmış PKCS#8
  ilk_goruntuleme_zamani          TIMESTAMPTZ,
  olusturma_zamani                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Dİ-6.1.3 & BR-11 & FR-4.7.7: (süreç, mirasçı) başına tek açık talep
CREATE UNIQUE INDEX IF NOT EXISTS uq_surec_mirasci_tek_acik_talep
  ON miras_erisim_talebi (surec_no, mirasci_no)
  WHERE durum IN ('PARCA_BEKLIYOR', 'ERISIME_HAZIR');

CREATE TABLE IF NOT EXISTS parca_sunumu (
  sunum_no       SERIAL PRIMARY KEY,
  talep_no       INTEGER NOT NULL REFERENCES miras_erisim_talebi(talep_no) ON DELETE CASCADE,
  parca_no       INTEGER NOT NULL REFERENCES anahtar_parcasi(parca_no) ON DELETE CASCADE,
  parca_indeksi  INTEGER NOT NULL CHECK (parca_indeksi >= 1 AND parca_indeksi <= 10),
  taahhut_ozeti  CHAR(64) NOT NULL,
  sifreli_parca  BYTEA NOT NULL, -- Talebin RSA-OAEP 3072 açık anahtarıyla şifrelenmiş parça
  durum          sunum_durumu NOT NULL DEFAULT 'KABUL_EDILDI',
  sunum_zamani   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Dİ-6.1.2 & BR-04 & FR-4.8.6: Aynı talepte aynı parça indeksi yalnız bir kez sunulabilir
  UNIQUE (talep_no, parca_indeksi)
);

CREATE INDEX IF NOT EXISTS idx_parca_sunumu_talep ON parca_sunumu (talep_no, durum);

-- ----------------------------------------------------------------------------
-- 12. Denetim Günlüğü (UC-12, FR-4.10.1..FR-4.10.4, NFR-5.2.7, Dİ-6.1.5)
--     Sıfır Bilgi: İçerik, parça değeri, parola, doğrulayıcı veya OTP YOKTUR.
--     Yalnız eklenebilir (INSERT/SELECT); UPDATE/DELETE rol yetkisiyle yasak!
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS denetim_kaydi (
  kayit_no     BIGSERIAL PRIMARY KEY,
  olay_no      UUID NOT NULL DEFAULT gen_random_uuid(),
  zaman        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  olay_turu    VARCHAR(64) NOT NULL,
  aktor_rolu   VARCHAR(32) NOT NULL,
  aktor_no     INTEGER,
  kasa_no      INTEGER REFERENCES dijital_kasa(kasa_no) ON DELETE SET NULL,
  sonuc        VARCHAR(64) NOT NULL,
  ek_meta      JSONB -- Yalnız içeriksiz kodlar (ör. kademe, retNedeni, httpKodu)
);

CREATE INDEX IF NOT EXISTS idx_denetim_kaydi_zaman ON denetim_kaydi (zaman DESC);
CREATE INDEX IF NOT EXISTS idx_denetim_kaydi_olay ON denetim_kaydi (olay_turu);
CREATE INDEX IF NOT EXISTS idx_denetim_kaydi_kasa ON denetim_kaydi (kasa_no);

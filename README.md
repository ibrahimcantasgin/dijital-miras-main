# Dijital Miras: Sıfır Bilgi Dijital Miras Kasası

T.C. Gazi Üniversitesi Teknoloji Fakültesi Bilgisayar Mühendisliği Bölümü **BMT-315 Yazılım Mühendisliği** (Şube-2) proje fizibilite raporu ve IEEE 830 Yazılım Gereksinim Belirtimi (İsterler Raporu) ile %100 tutarlı uçtan uca referans uygulaması.

## Mimari ve Sıfır Bilgi (Zero-Knowledge) Sınırı

- **İstemci (`frontend/`)**: React 18.2.0 + Vite + Tailwind CSS. Tüm kriptografi tek modülde (`frontend/src/crypto/`):
  - **AES-256-GCM** (Web Crypto API, her şifrelemede yeni 96-bit rastgele IV)
  - **Argon2id v1.3** (`hash-wasm`) ile ana parola ve talep parolası türetme (ana parola sunucuya ASLA gönderilmez)
  - **Shamir Secret Sharing** (`secrets.js-grempe` v2.0, `2 ≤ K ≤ N ≤ 10`) ve **SHA-256** taahhüt özetleri
  - **RSA-OAEP 3072 (SHA-256)** mirasçı talep anahtar çifti
- **Sunucu (`backend/`)**: Node.js 20.11.0 LTS + Express 4.19 + `node-cron` 3.0.3 + `nodemailer` 6.9.13 + `jsonwebtoken` 9.0.2 + `argon2`.
  - Sunucuda hiçbir şifre çözme kodu yoktur; yalnızca şifreli `BYTEA` bloblar, sarmalanmış anahtarlar, SHA-256 taahhüt özetleri ve bildirim için gereken işletim üst verileri tutulur.
- **Veritabanı (`db/`)**: PostgreSQL 16.2 (dış ağa kapalı konteyner).
  - `dm_app` rolü: `denetim_kaydi` üzerinde yalnızca `INSERT` ve `SELECT` (`UPDATE`/`DELETE` yasak — Dİ-6.1.5).
  - `dm_cron` rolü: Dead Man's Switch zamanlayıcısı `dijital_varlik` ve `parca_sunumu` tablolarına erişemez (FR-4.5.11).
- **Ağ & Taşıma (`nginx/`)**: Yalnızca **TLS 1.3**, `HTTP → HTTPS 301`, HSTS, `HttpOnly + Secure + SameSite=Strict` çerez oturumları.

## Hızlı Başlangıç

### 1) Docker Compose ile Çalıştırma (Önerilen — Staging / Pilot)

```bash
cp .env.example .env
# Yerel test için self-signed sertifika oluşturun (üretimde Let's Encrypt):
mkdir -p nginx/certs
openssl req -x509 -nodes -days 365 -newkey rsa:2048 \
  -keyout nginx/certs/privkey.pem -out nginx/certs/fullchain.pem \
  -subj "/CN=localhost"

# Geliştirme SMTP (Mailpit) profiliyle başlat:
docker compose --profile dev up --build
```

- Uygulama: `https://localhost`
- Mailpit e-posta kutusu (dev profili): `http://localhost:8025`

### 2) Yerel Geliştirme (Docker'sız)

Gereksinimler: **Node.js v20.11.0 LTS** ve **PostgreSQL 16.2**.

```bash
# 1. PostgreSQL veritabanını ve en az yetkili rolleri oluşturun:
createdb -U postgres dijital_miras
psql -U postgres -d dijital_miras -f db/01_schema.sql
psql -U postgres -d dijital_miras -f db/02_roles.sql
psql -U postgres -d dijital_miras -f db/seed.sql

# 2. Backend:
cd backend
cp ../.env.example .env   # Yerel HTTP geliştirme için COOKIE_SECURE=false yapın
npm install
npm run dev

# 3. Frontend (yeni terminal):
cd frontend
npm install
npm run dev
```

## Testler ve Kapsam Doğrulaması

```bash
# İstemci kriptografi birim + K/N alt küme + 1000 IV + p95 < 500ms performans + %80 kapsam testi
cd frontend && npm run test:coverage

# Sunucu birim testleri
cd backend && npm test

# PostgreSQL üzerinde uçtan uca entegrasyon + rol kısıtı + DMS saat simülasyonu testi
cd backend && RUN_DB_TESTS=true npm test
```

## Belgeler

- [KB-5 Yönetici Kılavuzu](docs/KB-5-Yonetici-Kilavuzu.md) — Docker, SMTP/SPF/DKIM/DMARC, günlük yedekleme ve geri yükleme
- [İzlenebilirlik Matrisi](docs/IZLENEBILIRLIK-MATRISI.md) — UC-01..UC-12, FR-4.1..4.10, BR-01..13, NFR-5.x, Dİ-6.1.x eşlemesi
- [Belirlenecek Konular (BK-01..BK-09)](docs/BK-KARARLARI.md)

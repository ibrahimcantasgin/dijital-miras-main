# Belirlenecek Konular (BK-01 .. BK-09) — Uygulanan Teknik Kararlar

SRS Tablo 6.2'de listelenen tüm açık konular için Sürüm 1.0 uygulamasında net ve tutarlı kararlar alınmıştır:

| Kimlik | Karar | Uygulama Konumu |
|---|---|---|
| **BK-01** | Parça kartı elden/sahip tarafından indirilebilir `.txt` belge olarak iletilir; talep anahtar algoritması **RSA-OAEP 3072 (SHA-256)** olarak uygulanmıştır. | `frontend/src/crypto/shamir.js`, `frontend/src/crypto/rsa.js` |
| **BK-02** | Sürüm 1.0'da bildirim kanalı yalnızca TLS korumalı SMTP e-postadır; SMS kapsam dışıdır. | `backend/src/services/mailService.js` |
| **BK-03** | Kademe günleri `0, 7, 14, 21, 28`; aralık seçenekleri `30, 60, 90, 180` (varsayılan `90`); eşik sınırları `2 ≤ K ≤ N ≤ 10`. | `db/01_schema.sql`, `backend/src/services/dmsService.js`, `backend/src/routes/security.routes.js` |
| **BK-04** | İstemci Argon2id v1.3 (`hash-wasm`): `memorySize = 32768` (32 MiB), `iterations = 3`, `parallelism = 1` (türetme ≤ 2 s). Sunucu Argon2id v1.3 (`argon2`): 64 MiB, `t = 3`, `p = 1`. | `frontend/src/crypto/kdf.js`, `backend/src/routes/auth.routes.js` |
| **BK-05** | Docker konteynerli Ubuntu 24.04 LTS / Hetzner VPS referans kurulumu, dış ağa kapalı PostgreSQL 16.2 ve Nginx TLS 1.3. | `docker-compose.yml`, `nginx/default.conf`, `docs/KB-5-Yonetici-Kilavuzu.md` |
| **BK-06** | SUS hedefi ortalama puan > 90 (0–100); "aktif kullanıcı" tanımı doğrulanmış hesap + ≥ 1 kasa + ≥ 1 varlık. | Pilot ölçüm raporu kapsamı |
| **BK-07** | 500 ms performans testi 10 KB metin ve ~1 MB dosya üzerinde 30 ölçüm p95 değeriyle doğrulanır. | `frontend/src/crypto/__tests__/crypto.test.js` |
| **BK-08** | Varlık boyut sınırı düz metin/dosya `≤ 1 MB` (`1.048.576` bayt); günlük yedekleme ≥ 7 gün (varsayılan 14 gün) saklama. Hesap silme Sürüm 1.0 sonrasıdır. | `frontend/src/crypto/aes.js`, `backend/src/routes/vault.routes.js`, `scripts/backup.sh` |
| **BK-09** | Pilot Sistem Yöneticisi hesabı `.env` dosyasındaki `ADMIN_EMAIL` / `ADMIN_PASSWORD` değişkenleriyle açılışta otomatik oluşturulur. | `backend/src/index.js` |

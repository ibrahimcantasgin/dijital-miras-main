# KB-5: Sistem Yöneticisi Kılavuzu

Bu kılavuz, SRS Bölüm 2.6, NFR-5.2.8, NFR-5.2.9 ve NFR-5.2.10 isterleri doğrultusunda **Dijital Miras** platformunun Docker üzerinde kurulumu, SMTP/TLS yapılandırması, DNS e-posta doğrulama kayıtları (SPF/DKIM/DMARC) ve yedekleme/geri yükleme adımlarını açıklar.

## 1. Sunucu ve Docker Kurulumu (Tablo 2.2)

- **Önerilen VPS**: Ubuntu Server 24.04 LTS, 2 vCPU, 4 GB RAM, 40 GB disk (Hetzner Cloud / AWS EC2).
- **NTP Saat Eşitleme** (Tablo 2.4): Süre hesapları sunucu saatine dayandığından `systemd-timesyncd` veya `chrony` etkin olmalıdır (`timedatectl status`).
- **Ağ İzolasyonu**: `docker-compose.yml` içindeki `dm_internal` ağı `internal: true` olarak tanımlıdır; PostgreSQL 16.2 dış ağa kapalıdır.

## 2. TLS 1.3 ve Let's Encrypt Sertifikaları (NFR-5.2.10)

`nginx/default.conf` dosyası:
- 80 portundan gelen tüm istekleri `301` ile HTTPS'ye yönlendirir.
- Yalnızca `ssl_protocols TLSv1.3;` kabul eder (TLS 1.2 ve altı reddedilir).
- `Strict-Transport-Security` (HSTS) başlığını ekler.

Let's Encrypt sertifikaları `/etc/letsencrypt/live/<alan-adi>/fullchain.pem` ve `privkey.pem` yollarından `./nginx/certs/` altına bağlanır.

## 3. SMTP, TLS ve SPF / DKIM / DMARC Yapılandırması

`backend/src/services/mailService.js` STARTTLS (587) veya örtük TLS (465) zorunlu kılar; TLS kurulamayan SMTP sunucularına gönderim yapmaz. E-postaların spama düşmesini önlemek için (Fizibilite Bölüm 9) alan adında şu DNS kayıtları yapılandırılmalıdır:

```dns
; SPF
@               IN TXT "v=spf1 include:_spf.kurumsal-smtp.ornek -all"

; DKIM (sağlayıcının verdiği genel anahtar ile)
dm._domainkey   IN TXT "v=DKIM1; k=rsa; p=<GENEL_ANAHTAR>"

; DMARC
_dmarc          IN TXT "v=DMARC1; p=quarantine; rua=mailto:dmarc@dijitalmiras.tr; pct=100"
```

## 4. Günlük Yedekleme (NFR-5.2.8)

`scripts/backup.sh` betiğini sunucu cron tablosuna ekleyin (her gece 02:30 UTC, en az 7 gün saklama, varsayılan 14 gün):

```cron
30 2 * * * BACKUP_DIR=/var/backups/dijital-miras BACKUP_REMOTE_DIR=/mnt/offsite-backups RETENTION_DAYS=14 /opt/dijital-miras/scripts/backup.sh >> /var/log/dm-backup.log 2>&1
```

Sıfır bilgi doğrulaması: Yedek dosyası içinde kanarya düz metinleri 0 kez geçmelidir:
```bash
zgrep -c "KANARYA-7Q2X" /var/backups/dijital-miras/dm_dijital_miras_*.sql.gz
```

## 5. Geri Yükleme Tatbikatı (NFR-5.2.9 — Hedef ≤ 30 dk)

1. Yedek al: `./scripts/backup.sh`
2. Boş hedef veritabanına yükle ve satır sayılarını karşılaştır:
   ```bash
   ./scripts/restore.sh /var/backups/dijital-miras/dm_dijital_miras_YYYYMMDDTHHMMSSZ.sql.gz
   ```
3. Yeni bir tarayıcı oturumunda test kasa sahibiyle giriş yapıp kanarya varlığının çözüldüğünü ve süreç/talep durumlarının korunduğunu doğrulayın.

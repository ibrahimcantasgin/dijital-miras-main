#!/usr/bin/env bash
# ============================================================================
# Dijital Miras: PostgreSQL Geri Yükleme ve Doğrulama Betiği (NFR-5.2.9)
# Kullanım: ./scripts/restore.sh /var/backups/dijital-miras/dm_dijital_miras_YYYYMMDDTHHMMSSZ.sql.gz
# Hedef süre: <= 30 dakika
# ============================================================================
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "Kullanım: $0 <yedek_dosyasi.sql.gz>" >&2
  exit 1
fi

BACKUP_FILE="$1"
CONTAINER_NAME="${POSTGRES_CONTAINER:-dm_postgres}"
PG_USER="${POSTGRES_USER:-postgres}"
PG_DB="${POSTGRES_DB:-dijital_miras}"

if [[ ! -f "${BACKUP_FILE}" ]]; then
  echo "HATA: Yedek dosyası bulunamadı: ${BACKUP_FILE}" >&2
  exit 1
fi

if [[ -f "${BACKUP_FILE}.sha256" ]]; then
  echo "[1/4] Bütünlük özeti (SHA-256) doğrulanıyor..."
  sha256sum -c "${BACKUP_FILE}.sha256"
fi

START_TS=$(date +%s)

echo "[2/4] Hedef veritabanına geri yükleniyor (${PG_DB})..."
gunzip -c "${BACKUP_FILE}" | docker exec -i "${CONTAINER_NAME}" psql -U "${PG_USER}" -d "${PG_DB}" -v ON_ERROR_STOP=1 >/dev/null

echo "[3/4] Tablo satır sayıları ve süreç/talep durumları doğrulanıyor..."
docker exec "${CONTAINER_NAME}" psql -U "${PG_USER}" -d "${PG_DB}" -c "
SELECT 'kullanici' AS tablo, COUNT(*) FROM kullanici
UNION ALL SELECT 'dijital_kasa', COUNT(*) FROM dijital_kasa
UNION ALL SELECT 'dijital_varlik', COUNT(*) FROM dijital_varlik
UNION ALL SELECT 'mirasci', COUNT(*) FROM mirasci
UNION ALL SELECT 'guvenilir_kisi', COUNT(*) FROM guvenilir_kisi
UNION ALL SELECT 'anahtar_parcasi', COUNT(*) FROM anahtar_parcasi
UNION ALL SELECT 'yasam_kaniti_sureci', COUNT(*) FROM yasam_kaniti_sureci
UNION ALL SELECT 'miras_erisim_talebi', COUNT(*) FROM miras_erisim_talebi
UNION ALL SELECT 'parca_sunumu', COUNT(*) FROM parca_sunumu
UNION ALL SELECT 'denetim_kaydi', COUNT(*) FROM denetim_kaydi;
"

END_TS=$(date +%s)
ELAPSED=$((END_TS - START_TS))
echo "[4/4] Geri yükleme tamamlandı (${ELAPSED} saniye). Sıfır bilgi doğrulaması için test sahibiyle giriş yapıp kanarya varlığını çözün."

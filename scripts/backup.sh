#!/usr/bin/env bash
# ============================================================================
# Dijital Miras: Günlük PostgreSQL Yedekleme Betiği (NFR-5.2.8)
# - Günlük şifreli blob içeren veritabanı yedeği alır
# - >= 7 gün saklar (RETENTION_DAYS, varsayılan 14)
# - Opsiyonel olarak ayrı depolama hedefine (BACKUP_REMOTE_DIR) kopyalar
# ============================================================================
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/var/backups/dijital-miras}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
CONTAINER_NAME="${POSTGRES_CONTAINER:-dm_postgres}"
PG_USER="${POSTGRES_USER:-postgres}"
PG_DB="${POSTGRES_DB:-dijital_miras}"

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/dm_${PG_DB}_${TIMESTAMP}.sql.gz"

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

echo "[$(date -u +%FT%TZ)] Yedekleme başlatılıyor: ${OUT_FILE}"
docker exec "${CONTAINER_NAME}" pg_dump -U "${PG_USER}" --format=plain --no-owner --clean --if-exists "${PG_DB}" \
  | gzip -9 > "${OUT_FILE}"

sha256sum "${OUT_FILE}" > "${OUT_FILE}.sha256"

if [[ -n "${BACKUP_REMOTE_DIR:-}" ]]; then
  mkdir -p "${BACKUP_REMOTE_DIR}"
  cp -p "${OUT_FILE}" "${OUT_FILE}.sha256" "${BACKUP_REMOTE_DIR}/"
  echo "[$(date -u +%FT%TZ)] Ayrı depolamaya kopyalandı: ${BACKUP_REMOTE_DIR}"
fi

# >= 7 gün saklama (eski yedekleri temizle)
if [[ "${RETENTION_DAYS}" -lt 7 ]]; then
  echo "HATA: RETENTION_DAYS en az 7 olmalıdır (NFR-5.2.8)." >&2
  exit 1
fi
find "${BACKUP_DIR}" -name "dm_${PG_DB}_*.sql.gz*" -mtime +"${RETENTION_DAYS}" -delete

echo "[$(date -u +%FT%TZ)] Yedekleme tamamlandı: ${OUT_FILE}"

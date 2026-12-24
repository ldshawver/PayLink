#!/usr/bin/env bash
# Daily backup of the encrypted private documents (signed W-9s, agreements, IDs).
# Usage: private-documents-backup.sh <staging|production> <env-file>
#
# The archive holds the files exactly as stored (AES-256-GCM ciphertext) plus the
# matching database rows (ids, IV, tag, checksum), which are needed to decrypt
# them. It never holds the encryption key: without an offline copy of
# PRIVATE_DOCUMENT_ENCRYPTION_KEY the archive cannot be opened.
#
# Every run re-reads the finished archive and compares each document with the
# checksum in the database. A missing or altered document fails the run, and
# old archives are pruned only after a good one.
set -euo pipefail
umask 077
NAME="${1:?staging or production}"; ENV_FILE="${2:?env file}"
case "$NAME" in staging|production) ;; *) echo "unknown environment" >&2; exit 2 ;; esac
OUT="${PRIVATE_DOCUMENT_BACKUP_ROOT:-/var/backups/paylink/private-documents}/$NAME"
KEEP_DAYS="${PRIVATE_DOCUMENT_BACKUP_KEEP_DAYS:-30}"
value() { grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- | sed -E "s/^[\"'](.*)[\"']\$/\1/"; }
SRC="$(value PRIVATE_DOCUMENT_DIR)"; URL="$(value DATABASE_URL)"
[ -n "$SRC" ] && [ -d "$SRC" ] || { echo "FAIL: PRIVATE_DOCUMENT_DIR is not set or missing" >&2; exit 1; }
[ -n "$URL" ] || { echo "FAIL: DATABASE_URL is not set" >&2; exit 1; }
[ -d "$OUT" ] || { echo "FAIL: backup folder is missing" >&2; exit 1; }

WORK="$(mktemp -d "$OUT/.work.XXXXXX")"
trap 'rm -rf -- "${WORK:?}"' EXIT
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"; FINAL="$OUT/private-documents-$NAME-$STAMP.tar"

# Rows first, files second: a file is written before its row, so every row listed here has its file.
# The connection goes through a 0600 service file, so the password is never on a command line.
BK_URL="$URL" python3 -I - > "$WORK/pg_service.conf" <<'PY'
import os, sys, urllib.parse as u
x = u.urlsplit(os.environ["BK_URL"])
if not x.scheme.startswith("postgres") or not x.path.strip("/"): sys.exit("DATABASE_URL is not a PostgreSQL URL")
v = {"host": x.hostname or "localhost", "port": x.port or 5432, "user": u.unquote(x.username or ""), "password": u.unquote(x.password or ""), "dbname": u.unquote(x.path.strip("/"))}
print("[backup]"); [print(f"{k}={y}") for k, y in v.items()]
PY
PGSERVICEFILE="$WORK/pg_service.conf" PGSERVICE=backup psql -X -q -v ON_ERROR_STOP=1 -At -F $'\t' > "$WORK/documents.tsv" <<'SQL'
SET default_transaction_read_only = on;
SELECT id, company_id, worker_id, document_kind, status, mime_type, byte_size, ciphertext_sha256, enc_key_id, enc_iv, enc_tag FROM private_personnel_documents ORDER BY id;
SQL
tar -C "$SRC" --exclude='*.tmp' --transform='s,^\.,documents,' -cf "$WORK/out.tar" .
tar -C "$WORK" -rf "$WORK/out.tar" documents.tsv

# Verify from the archive itself, not from the live folder.
mkdir "$WORK/check"; tar -C "$WORK/check" -xf "$WORK/out.tar"
ROWS=0; BAD=0
while IFS=$'\t' read -r id _ _ _ _ _ _ sha _; do
  ROWS=$((ROWS + 1)); f="$WORK/check/documents/$id.bin"
  if [ ! -f "$f" ] || [ "$(sha256sum < "$f" | cut -d' ' -f1)" != "$sha" ]; then BAD=$((BAD + 1)); echo "FAIL: document $id is missing or altered" >&2; fi
done < "$WORK/check/documents.tsv"
if [ "$BAD" -gt 0 ]; then mv "$WORK/out.tar" "$FINAL.incomplete"; echo "FAIL: $NAME: $BAD of $ROWS documents did not verify; older archives kept" >&2; exit 1; fi

mv "$WORK/out.tar" "$FINAL"; (cd "$OUT" && sha256sum "$(basename "$FINAL")" > "$FINAL.sha256")
find "$OUT" -maxdepth 1 -type f -name "private-documents-$NAME-*" -mtime "+$KEEP_DAYS" -delete
echo "OK: $NAME: $ROWS documents backed up and verified: $(basename "$FINAL")"

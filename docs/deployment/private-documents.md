# Private documents: storage and backup

Signed W-9s, signed agreements and government IDs are stored encrypted (AES-256-GCM) outside the web root.

| | Staging | Production |
|---|---|---|
| Settings | `/etc/paylink/.env.staging` | `/etc/paylink/.env` |
| Files (`PRIVATE_DOCUMENT_DIR`) | `/var/lib/paylink-private/staging` | `/var/lib/paylink-private/production` |
| Backups, kept 30 days | `/var/backups/paylink/private-documents/staging` | `/var/backups/paylink/private-documents/production` |

Each environment has its own `PRIVATE_DOCUMENT_ENCRYPTION_KEY`. Never copy one to the other.

**Keep an offline copy of each key.** Backups do not contain it. If the key is lost, the documents cannot be opened.

## Daily backup

`paylink-private-documents-backup@staging.timer` and `@production.timer` run at about 03:20 UTC. Each archive has the encrypted files and `documents.tsv`, the database rows needed to decrypt them. The job checks every document in the finished archive against its stored checksum and fails if one is missing or altered.

Check the last run: `journalctl -u paylink-private-documents-backup@production -n 20`.

Install or update (the job runs a root-owned copy, so a deploy does not change it):

```
install -o root -g root -m 755 scripts/private-documents-backup.sh /usr/local/lib/paylink-backup/
install -o root -g root -m 644 scripts/backup/systemd/paylink-private-documents-backup@.* /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now paylink-private-documents-backup@staging.timer paylink-private-documents-backup@production.timer
```

## Restore

1. Extract the archive to an empty private folder and check it against its `.sha256` file.
2. Copy the needed `documents/<id>.bin` files into `PRIVATE_DOCUMENT_DIR`, owned by `paylinkssh`, mode 0600. Do not overwrite files that are intact.
3. If database rows were lost too, restore the database first. `documents.tsv` has each document's key id, IV, tag and checksum.

## Limits

- Backups are on the same server as the originals. They do not protect against losing the server.
- Nothing alerts on a failed run yet; it shows only in the journal.
- Staging and production run as the same system user, so the folders are separated by key and path, not by user.

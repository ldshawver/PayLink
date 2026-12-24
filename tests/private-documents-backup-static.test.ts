/** Encrypted private document backup job: contents, verification and unit hardening (source checks only). */
import fs from "node:fs";
import { execFileSync } from "node:child_process";
let failed = 0, passed = 0;
const check = (name: string, ok: boolean) => { if (ok) passed++; else failed++; console.log(`  ${ok ? "✓" : "✗"}  ${name}`); };
const file = "scripts/private-documents-backup.sh";
const sh = fs.readFileSync(file, "utf8");
const unit = fs.readFileSync("scripts/backup/systemd/paylink-private-documents-backup@.service", "utf8");
const timer = fs.readFileSync("scripts/backup/systemd/paylink-private-documents-backup@.timer", "utf8");
let parses = true; try { execFileSync("bash", ["-n", file]); } catch { parses = false; }
check("script parses and stops on errors", parses && /set -euo pipefail/.test(sh) && /umask 077/.test(sh));
check("never reads the encryption key", !/value PRIVATE_DOCUMENT_ENCRYPTION_KEY/.test(sh));
check("database is read only, password not on a command line", /default_transaction_read_only = on/.test(sh) && /PGSERVICEFILE/.test(sh) && !/psql[^\n]*\$URL/.test(sh));
check("archive carries the rows needed to decrypt (key id, IV, tag, checksum)", /ciphertext_sha256, enc_key_id, enc_iv, enc_tag FROM private_personnel_documents/.test(sh));
check("verified from the archive, by checksum, before old ones are pruned", sh.indexOf("sha256sum < \"$f\"") > 0 && sh.indexOf("sha256sum < \"$f\"") < sh.indexOf("-mtime"));
check("a bad document fails the run", /BAD" -gt 0[\s\S]*exit 1/.test(sh));
check("pruning is limited to this job's own files", /-name "private-documents-\$NAME-\*" -mtime/.test(sh));
check("unit runs unprivileged from the root-owned copy", /User=paylinkssh/.test(unit) && /\/usr\/local\/lib\/paylink-backup\//.test(unit) && /NoNewPrivileges=true/.test(unit) && /ProtectSystem=strict/.test(unit));
check("documents are read-only to the job", /ReadOnlyPaths=\/var\/lib\/paylink-private/.test(unit));
check("daily, and caught up after downtime", /OnCalendar=\*-\*-\* /.test(timer) && /Persistent=true/.test(timer));
console.log(`private documents backup static: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
exec node --input-type=commonjs <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { MONGODB_URI, ENV_FILE, BACKUP_ROOT, RETENTION_DAYS } = process.env;
const root = BACKUP_ROOT || "/var/backups/mongo";
const days = Number(RETENTION_DAYS || 30);
const now = new Date();
const day = [now.getFullYear(), String(now.getMonth()+1).padStart(2,"0"),
  String(now.getDate()).padStart(2,"0")].join("-");
let temp, secrets;
try {
  const uri = MONGODB_URI || require("dotenv").parse(fs.readFileSync(ENV_FILE || ".env")).MONGODB_URI;
  if (!/^mongodb(?:\+srv)?:\/\/[^/?#]+\/[^/?#\s]+(?:\?[^#]*)?$/.test(uri || "") ||
      !Number.isSafeInteger(days) || days < 1 || !path.isAbsolute(root) ||
      path.resolve(root) === "/") throw Error();
  fs.mkdirSync(root, {recursive:true,mode:0o700});
  if (fs.realpathSync(root) !== path.resolve(root)) throw Error();
  const dest = path.join(root,day);
  fs.mkdirSync(dest, {recursive:true,mode:0o700});
  if (!fs.lstatSync(dest).isDirectory()) throw Error();
  temp = fs.mkdtempSync(path.join(dest,".partial-"));
  secrets = fs.mkdtempSync(path.join(os.tmpdir(),"sw-dump-"));
  const cfg = path.join(secrets,"dump.yml"), archive = path.join(temp,"db.archive.gz");
  fs.writeFileSync(cfg, "uri: "+JSON.stringify(uri)+"\n", {flag:"wx",mode:0o600});
  // Never expose credentials in ps, cron mail or backup archives.
  const r = spawnSync("mongodump", ["--config="+cfg, "--gzip", "--archive="+archive], {
    stdio:"ignore", env:{PATH:process.env.PATH, HOME:os.homedir()}, timeout:3600000,
  });
  if (r.status !== 0 || !fs.lstatSync(archive).isFile() || fs.statSync(archive).size < 1024)
    throw Error();
  fs.renameSync(archive,path.join(dest,"db.archive.gz"));
  console.log("Saved database archive", day);
  // Only expire the named archive in real dated directories. Keep unrelated files.
  for (const item of fs.readdirSync(root,{withFileTypes:true})) {
    if (!item.isDirectory() || !/^20\d\d-\d\d-\d\d$/.test(item.name) || item.name === day) continue;
    const file = path.join(root,item.name,"db.archive.gz");
    const stat = fs.lstatSync(file,{throwIfNoEntry:false});
    if (stat?.isFile() && stat.mtimeMs < now.getTime()-days*86400000) fs.unlinkSync(file);
  }
} catch {
  console.error("Database backup or retention failed. Check configuration, disk and database tools.");
  process.exitCode = 1;
} finally {
  for (const dir of [secrets,temp]) if (dir) fs.rmSync(dir,{recursive:true,force:true});
}
NODE

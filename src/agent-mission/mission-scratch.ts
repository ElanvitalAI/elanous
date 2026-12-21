import { lstatSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Registration is the private directory itself. A killed worker leaves the same
// identity for HEAL. Never accept a deletion path from the child or its output.
const prefix = 'eln-mission-scratch-';
const base = process.platform === 'win32' ? tmpdir() : '/tmp';

export function registerMissionScratch(id: string, parent = base) {
  const path = mkdtempSync(join(parent, prefix + process.pid + '-' + encodeURIComponent(id) + '-'));
  const owner = lstatSync(path);
  return { path, release() {
    const current = lstatSync(path, { throwIfNoEntry: false });
    if (!current) return;
    if (current.dev !== owner.dev || current.ino !== owner.ino || !current.isDirectory())
      throw Error('Mission scratch identity changed');
    rmSync(path, { recursive: true, force: true });
  } };
}

// Run on the probed host. Only measure old registrations with a dead owner.
// du does not follow symlinks. A racing cleanup can only reduce the next sample.
export function missionScratchProbe(hours: number) {
  if (!Number.isSafeInteger(hours) || hours <= 0) throw Error('Invalid mission scratch age');
  return `node -e '
const fs = require("fs"), root = "/tmp", paths = [];
for (const name of fs.readdirSync(root)) {
  const match = /^${prefix}([1-9][0-9]*)-.*-[a-zA-Z0-9]{6}$/.exec(name);
  if (!match) continue;
  const path = root + "/" + name, stat = fs.lstatSync(path, {throwIfNoEntry:false});
  if (!stat?.isDirectory() || stat.uid !== process.getuid() || Date.now()-stat.mtimeMs <= ${hours}*3600000) continue;
  try { process.kill(Number(match[1]), 0); continue; } catch (e) { if (e.code !== "ESRCH") continue; }
  paths.push(path);
}
let kb = 0;
if (paths.length) {
  const r = require("child_process").spawnSync("du", ["-sk", ...paths], {encoding:"utf8"});
  if (r.status !== 0) process.exit(1);
  for (const line of r.stdout.trim().split("\\n")) kb += parseInt(line, 10);
}
fs.writeSync(1, "mission_scratch_kb=" + kb + "\\n");
' 2>/dev/null || echo mission_scratch_kb=unknown`;
}

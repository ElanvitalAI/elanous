// Many seeds of green-grid, one line each: bun src/ux-sim/sim-world/green-grid/run.ts <size> <from> <to> [-v | command]
// What they said, for `eln green width`: bun src/ux-sim/sim-world/green-grid/run.ts record <commit> <file with those lines> …
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { elanousStateRoot } from '../../../autopilot/state-paths.js';
import { seedRecord, seedRecordPath } from '../../../kit/grid/green-status.js';
import { runGrid } from './world.js';

if (process.argv[2] === 'record') {
  const [commit = '', ...files] = process.argv.slice(3); if (!/^[0-9a-f]{12,40}$/u.test(commit) || !files.length) throw new Error('record <commit> <file> …');
  const record = seedRecord(files.flatMap(f => readFileSync(f, 'utf8').split('\n')), commit, Date.now()), path = seedRecordPath(elanousStateRoot());
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(record)); console.log(path, JSON.stringify(record)); process.exit(0);
}
const [size = 'five', from = '1', to = from, loud] = process.argv.slice(2), root = mkdtempSync(join(tmpdir(), 'green-grid-'));
try { for (let seed = Number(from); seed <= Number(to); seed++) { const t = Date.now(); try { console.log(JSON.stringify({ ...await runGrid(root, seed, size, loud === 'command' ? { command: true, mixed: true } : loud ? { say: l => { console.error(l); } } : {}), sec: (Date.now() - t) / 1000 })); } catch (e) { console.log(JSON.stringify({ seed, size, fell: String(e instanceof Error ? e.stack : e).slice(0, 900) })); } } }
finally { rmSync(root, { recursive: true, force: true }); }
process.exit(0);

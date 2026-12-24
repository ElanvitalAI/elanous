// Many seeds of green-grid, one line each: bun src/ux-sim/sim-world/green-grid/run.ts <size> <from> <to> [-v]
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGrid } from './world.js';

const [size = 'five', from = '1', to = from, loud] = process.argv.slice(2), root = mkdtempSync(join(tmpdir(), 'green-grid-'));
try { for (let seed = Number(from); seed <= Number(to); seed++) { const t = Date.now(); try { console.log(JSON.stringify({ ...await runGrid(root, seed, size, loud ? { say: l => { console.error(l); } } : {}), sec: (Date.now() - t) / 1000 })); } catch (e) { console.log(JSON.stringify({ seed, size, fell: String(e instanceof Error ? e.stack : e).slice(0, 900) })); } } }
finally { rmSync(root, { recursive: true, force: true }); }
process.exit(0);

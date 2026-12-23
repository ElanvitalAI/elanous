// LEDGER-OF-ANOTHER-HOUSE (12-24): a measurement was given a copy as its state folder and still built an index in the operating checklist ledger,
// because that ledger does not follow ELANOUS_STATE_DIR. Here the operating house is a folder of this world.
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { prodInstanceRoot, releaseLedgerRoot, resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { add, evidenceAdd, exportJson, list, set } from '../../../release-loop/feature-store.js';
import type { SimWorldScenario } from '../types.js';

const V = '0.2.19';
type Said = { ok: true } | { ok: false; reason: string; diff: string };

/** Runs in its own process: the home of a process is fixed when it starts. */
function play(universeRoot: string): Said {
  const ops = join(universeRoot, 'home', '.elanous'), copy = join(universeRoot, 'copy'), path = join(ops, 'release', 'features.sqlite');
  const as = (state: string) => { process.env.ELANOUS_STATE_DIR = state; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit'; resetEffectiveInstanceRoot(); };
  const cell = (id: string) => ({ id, title: id, status: 'yellow' as const, updatedAt: '2026-12-24T00:00:00Z', updatedBy: 'OP' });
  const refused = (work: () => unknown): boolean => { try { work(); return false; } catch (e) { return e instanceof Error && e.message.includes(ops) && e.message.includes(copy); } };
  /** Everything the file holds: its schema and every row. */
  const image = () => { const db = new Database(path, { readonly: true }); try { return JSON.stringify([db.query('SELECT name, sql FROM sqlite_master ORDER BY name').all(), ...['features', 'assignments', 'events', 'evidence', 'imported_versions'].map(t => db.query(`SELECT * FROM ${t}`).all())]); } finally { db.close(); } };
  for (const d of [ops, copy]) mkdirSync(d, { recursive: true });
  as(copy);
  // never the machine's own house
  if (prodInstanceRoot() !== ops || releaseLedgerRoot() !== ops) return { ok: false, reason: 'the operating house of this world is not this world', diff: `${prodInstanceRoot()} · ${releaseLedgerRoot()}` };
  const got: Record<string, boolean> = { neverMakesOne: refused(() => add(V, cell('FIRST'))) && !existsSync(path) };
  as(ops); add(V, cell('A'));
  const old = new Database(path); old.exec('DROP INDEX assignments_version'); old.close(); // the state of 12-24: a ledger older than the code
  const before = image();
  as(copy);
  got.reads = list(V).items.map(i => i.id).join() === 'A';
  got.refusesEveryWrite = [() => add(V, cell('B')), () => set(V, 'A', { status: 'green' }, 'OP'), () => evidenceAdd('A', V, '#1', 'OP'), () => exportJson(V)].every(refused);
  got.unchanged = image() === before && !existsSync(join(ops, 'release', V, 'checklist.json'));
  setElanousConfigDir(copy); // the way to a ledger of one's own
  add(V, cell('MINE')); got.ownLedger = list(V).items.map(i => i.id).join() === 'MINE' && image() === before;
  resetElanousConfigDir(); as(ops); // the operating house itself writes as before, and brings the older ledger up to date
  add(V, cell('B')); got.houseWrites = list(V).items.map(i => i.id).join() === 'A,B' && image().includes('assignments_version');
  const wrong = Object.keys(got).filter(k => !got[k]);
  return wrong.length ? { ok: false, reason: 'the operating checklist ledger is open to a run of another house', diff: wrong.join(', ') } : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LEDGER-OF-ANOTHER-HOUSE', title: 'A run with its own state folder reads the operating checklist ledger and cannot write to it',
  async run(ctx) {
    const r = Bun.spawnSync([process.execPath, import.meta.path, ctx.universeRoot], { env: { PATH: process.env.PATH ?? '', HOME: join(ctx.universeRoot, 'home') }, stdout: 'pipe', stderr: 'pipe' });
    try { return JSON.parse(r.stdout.toString().trim().split('\n').at(-1)!) as Said; } catch { return { ok: false, reason: 'the run gave no answer', diff: r.stderr.toString().slice(-400) }; }
  },
}];
if (import.meta.main) console.log(JSON.stringify(play(process.argv[2]!)));

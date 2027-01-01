// CUSTOMER-NAMES-LOST: a list of customer names that was here and is gone holds no landing, is told once a day, and lets nothing go public.
// Real: the guard of the landing line, the manager's main tick with its letter, the public export. Synthetic: the names, the clock, the small repository.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { run } from '../../../../scripts/public-export.js';
import { cachedNameGuard } from '../../../kit/customer-name-guard/index.js';
import { verifyMainTick, type MainVerifier } from '../../../land-graph/train/main-red-kpi.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

const HOUR = 3_600_000, T0 = Date.parse('2026-12-31T00:00:00Z'), NAME = 'Fictional Zorpli';
const verifier = { ready: () => true, clock: () => new Date(T0), gate: { tip: () => 'b'.repeat(40), pin: async () => undefined }, check: async () => { throw Error('no room'); } } as unknown as MainVerifier;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CUSTOMER-NAMES-LOST', title: 'A lost list of customer names holds no landing, is told once a day, and stops the public copy',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state'), list = join(root, 'land-graph', 'customer-names.txt'), said: string[] = [];
    const put = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
    const guard = cachedNameGuard({ listPath: list, cacheDir: join(root, 'land-graph', 'name-guard'), note: event => said.push(event), read: pr => { if (pr.number > 50) throw Error('killed'); return pr.number > 40 ? null : { added: [] }; } });
    const lands = (number: number, title: string) => guard({ number, head: 'a'.repeat(40), title }) === null;
    const tick = async (h: number) => { try { await verifyMainTick(root, new Date(T0 + h * HOUR), verifier, false); } catch { /* the check of main did not run */ } };
    const letters = () => { const store = openMsgStore(join(root, 'msg', 'messages.db')); try { return store.list('OP').filter(m => m.body.includes('list of customer names')); } finally { store.close(); } };
    const repo = join(ctx.universeRoot, 'repo');
    let copies = 0;
    const goesPublic = (page: string, path = 'src/page.ts'): { ok: boolean; said: string; written: boolean } => {
      rmSync(join(repo, 'src'), { recursive: true, force: true }); put(join(repo, path), page); put(join(repo, 'release/public-export.yaml'), 'include: ["src/**"]\nexclude: []\nreplace: {}\n');
      spawnSync('git', ['init', '-q'], { cwd: repo }); spawnSync('git', ['add', '-A'], { cwd: repo });
      const before = { state: process.env.ELANOUS_STATE_DIR, table: process.env.ELANOUS_EXPORT_REDACTIONS }, log = console.log, error = console.error, lines: string[] = [];
      put(join(ctx.universeRoot, 'empty.tsv'), ''); process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_EXPORT_REDACTIONS = join(ctx.universeRoot, 'empty.tsv');
      console.log = console.error = (...a: unknown[]) => { lines.push(a.join(' ')); };
      const out = join(ctx.universeRoot, `out-${copies++}`);
      try { const ok = run(['--out', out], repo, []) === 0; return { ok, said: lines.join('\n'), written: existsSync(out) }; }
      finally {
        console.log = log; console.error = error;
        for (const [key, value] of [['ELANOUS_STATE_DIR', before.state], ['ELANOUS_EXPORT_REDACTIONS', before.table]] as const) if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    };
    // An install that never had a list.
    await tick(0);
    assert.deepEqual([lands(1, NAME), letters().length, goesPublic('export {};\n').ok], [true, 0, true], 'no list was ever here: nothing changes');
    // The list is here: a named title is held, and a named page does not go public. Neither says the name.
    put(list, `${NAME}\n`); chmodSync(list, 0o600);
    assert.deepEqual([lands(2, `Page for ${NAME}`), lands(3, 'A page')], [false, true]);
    assert.equal(statSync(`${list}.was-read`).mode & 0o777, 0o600);
    assert.ok(!readFileSync(`${list}.was-read`, 'utf8').includes('Zorpli'), 'the mark names nobody');
    const named = goesPublic(`// made for ${NAME}\nexport {};\n`);
    assert.deepEqual([named.ok, named.written, named.said.includes('customer #1'), named.said.includes('Zorpli'), goesPublic('export {};\n').written], [false, false, true, false, true]);
    // A short form under the name stops the public copy and holds no landing.
    put(list, `${NAME}\n# short: FZ, fz-\n`); chmodSync(list, 0o600);
    const short = goesPublic('// the FZ-3 hall\nexport {};\n');
    assert.deepEqual([lands(6, 'The FZ hall page'), short.ok, short.said.includes('customer #1 (short form)'), goesPublic('const fz = 1, fzone = fz;\n').ok, goesPublic('// see fz-hall\n').ok], [true, false, true, true, false]);
    // Only in the name of a file: it stops too, and neither the name nor the short form is said.
    const inPath = goesPublic('export {};\n', 'src/fz-hall-FZ.ts');
    assert.deepEqual([inPath.ok, inPath.written, inPath.said.includes('customer #1 (short form)'), /fz-|FZ/u.test(inPath.said)], [false, false, true, false]);
    // The list is gone, the copy answers.
    rmSync(list);
    await tick(1);
    assert.deepEqual([lands(4, `Page for ${NAME}`), letters().length, goesPublic('export {};\n').ok], [false, 0, true], 'the last good copy answers');
    // Both are gone.
    rmSync(`${list}.last-good`);
    assert.ok(lands(5, 'A page'), 'one missing file holds no landing');
    await tick(2); await tick(3); await tick(25);
    assert.equal(letters().length, 1, 'told once');
    const stopped = goesPublic('export {};\n');
    assert.equal(stopped.written, false);
    assert.deepEqual([stopped.ok, stopped.said.includes('Nothing goes public')], [false, true]);
    await tick(27);
    assert.equal(letters().length, 2, 'told again after a day');
    put(list, `${NAME}\n`); chmodSync(list, 0o600);
    await tick(60);
    assert.deepEqual([letters().length, goesPublic('export {};\n').ok, existsSync(join(root, 'land-graph', 'customer-names-lost.json'))], [2, true, false], 'the list is back: it ends by itself');
    // What was killed or could not be read is counted, and what the title says stands.
    said.length = 0;
    assert.deepEqual([lands(41, 'A page'), lands(41, 'A page'), lands(51, 'A page'), lands(52, `Page for ${NAME}`)], [true, true, true, false]);
    const counted = Object.values((JSON.parse(readFileSync(join(root, 'land-graph', 'not-found-out.json'), 'utf8')) as { days: Record<string, string[]> }).days).flat();
    assert.deepEqual([counted.length, said.filter(s => s === 'not-found-out').length], [3, 3], 'one line and one count for each pull request');
    ctx.recorder.event('customer-names.lost', { letters: letters().length, counted: counted.length });
    return { ok: true };
  },
}];

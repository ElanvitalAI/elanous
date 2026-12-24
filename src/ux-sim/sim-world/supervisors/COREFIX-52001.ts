import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { contractRowsState, draftRows } from '../../../kit/goal-contract/copied-rows.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'COREFIX-52001', title: 'A third machine draft enters through the hand registration door', async run(ctx) {
  const repo = resolve(import.meta.dir, '../../../..');
  const failures: string[] = [];
  const check = (part: string, what: string, got: unknown, want: unknown) => { if (JSON.stringify(got) !== JSON.stringify(want)) failures.push(`${part}: ${what}: expected ${JSON.stringify(want)}, observed ${JSON.stringify(got)}`); };
  const run = (draft: boolean) => {
    const root = join(ctx.universeRoot, `corefix-${ctx.seed}-${draft}`), version = '0.0.1';
    mkdirSync(join(root, 'release', version), { recursive: true });
    writeFileSync(join(root, 'release', version, 'checklist.json'), JSON.stringify({ version, items: [], history: [] }));
    const cli = (args: string[]) => spawnElanousSync(['--config-dir', root, 'release', 'checklist', ...args], { stateDir: root, bin: join(repo, 'bin/elanous.mjs'), cwd: repo, encoding: 'utf8', timeout: 60000, env: { ...process.env, ELANOUS_TRACK: 'OP', ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
    const rows = draftRows('the shared failure');
    const results = [];
    for (let i = 0; i < 3; i++) {
      const id = `FIX-${ctx.seed}-${draft ? 'D' : 'N'}${i}`;
      const proof = { kind: 'sim', ref: 'supervisors/COREFIX-52001', status: 'new' };
      const contract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: `Unique outcome ${i}`, security4: 'none', proof }], edges: [{ id: 'E1', case: draft ? rows.edge : 'The ordinary shared edge fails', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: draft ? rows.event : `Unique event ${i}`, proof }] };
      const file = join(root, `${id}.json`); writeFileSync(file, JSON.stringify(contract));
      results.push(cli(['add', id, id, '--version', version, '--priority', 'P1', '--contract', file]));
    }
    const listed = cli(['list', '--version', version, '--json']);
    let items: { id: string; contract?: unknown }[] = [];
    try { items = JSON.parse(listed.stdout as string).items; } catch { /* reported as count */ }
    return { results, items, listStatus: listed.status };
  };
  try {
    const draft = run(true), ordinary = run(false);
    for (const part of ['C1', 'U1']) {
      check(part, 'three machine drafts added through release checklist add', draft.results.map(r => r.status), [0, 0, 0]);
      check(part, 'shipped checklist list succeeds', draft.listStatus, 0);
      check(part, 'registered draft cells', draft.items.length, 3);
    }
    check('E1', 'first two ordinary shared rows are accepted and the third is refused', ordinary.results.map(r => r.status === 0), [true, true, false]);
    check('E1', 'ordinary third refusal identifies the shared edge', (ordinary.results[2]?.stderr as string).includes('The same edge is in 3 cells'), true);
    check('E1', 'ordinary board retains two cells', ordinary.items.length, 2);
    check('E1', 'copied drafts remain routed to row writing', draft.items.map(item => contractRowsState(item, draft.items).state), ['copied', 'copied', 'copied']);
    ctx.recorder.event('corefix.52001', { failures: failures.length });
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  } catch (error) { return { ok: false, diff: `scene: expected both CLI paths to execute, observed ${String(error).replaceAll('\n', ' ')}` }; }
} }];

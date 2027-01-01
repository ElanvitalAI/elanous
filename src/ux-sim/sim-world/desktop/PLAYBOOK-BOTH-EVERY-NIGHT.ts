import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nightlyPlaybooks } from '../../../kit/test-playbooks/nightly.js';
import { PlaybookRunner, type PlaybookDriver } from '../../../kit/test-playbooks/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLAYBOOK-BOTH-EVERY-NIGHT', title: 'Playbooks on both systems every night',
  async run(ctx) {
    const root = join(ctx.universeRoot, `nightly-${ctx.seed}`);
    const recipes = join(root, 'graphs/test-playbooks'); mkdirSync(recipes, { recursive: true });
    for (const id of ['one', 'two']) writeFileSync(join(recipes, `${id}.yaml`), `schema: recipe@1\nkind: test\nid: ${id}\ntitle: { en: Test, ko: 테스트 }\nwhy: Test\narea: chat\nmachines: [windows, mac]\nsteps:\n  - { id: check, do: look, expect: { contains: right }, within_s: 0 }\n`);
    let wrong = false;
    let windowsFree = true;
    const driver: PlaybookDriver = { name: 'fake', actions: ['look'], async look(_step, context) { return { text: wrong && context.machine.kind === 'windows' && currentRecipe === 'two' ? 'wrong' : 'right' }; } };
    let currentRecipe = '';
    const runner = new PlaybookRunner({ root, stateRoot: join(root, 'state'), commit: 'abcdef1', runLimitMs: 10000, drivers: { windows: driver, mac: driver },
      acquireMachine({ kind }) { if (kind === 'windows' && !windowsFree) return null; return { row: { id: `fake-${kind}`, kind, processor: 'arm64', entry: { ssh: 'fake' }, purposes: ['chat'], snapshot: 'clean', owner: 'SIM' }, reason: 'fake', lease: {} }; },
      releaseMachine() {},
      onRunCreated(row) { currentRecipe = row.playbook; },
    });
    const ready = async () => ({ ready: true as const });
    const first = await nightlyPlaybooks({ runner, night: '2026-12-01', finalAttempt: false, readiness: ready, previous: () => null });
    assert.equal(first?.state, 'measured', `expected first night measured, observed ${first?.state}`);
    if (!first || first.state !== 'measured') throw new Error('expected measured first table');
    const duplicate = await nightlyPlaybooks({ runner, night: '2026-12-01', finalAttempt: true, readiness: ready, previous: () => null });
    assert.deepEqual(duplicate, first, 'expected restart to reuse the first table; observed a different result');
    const journal = join(root, 'state/test-playbooks/nightly/2026-12-01.json');
    writeFileSync(journal, JSON.stringify({ night: '2026-12-01', state: 'publishing', rows: first.table.rows, previous: null }));
    const recovered = await nightlyPlaybooks({ runner, night: '2026-12-01', finalAttempt: true, readiness: ready, previous: () => null });
    assert.deepEqual(recovered, first, `expected recovery to reuse the published table, observed ${JSON.stringify(recovered)}`);
    writeFileSync(journal, JSON.stringify({ night: '2026-12-01', state: 'publishing', rows: first.table.rows, previous: null, tableId: first.table.id }));
    const recoveredById = await nightlyPlaybooks({ runner, night: '2026-12-01', finalAttempt: true, readiness: ready, previous: () => null });
    assert.deepEqual(recoveredById, first, `expected recovery by table ID to retain the first table, observed ${JSON.stringify(recoveredById)}`);
    wrong = true;
    const second = await nightlyPlaybooks({ runner, night: '2026-12-02', finalAttempt: false, readiness: ready, previous: () => first.table });
    assert.equal(second?.state, 'measured', `expected second night measured, observed ${second?.state}`);
    if (!second || second.state !== 'measured') throw new Error('expected measured second table');
    assert.deepEqual(second.changes, [{ recipe: 'two', system: 'windows', before: 'ok', after: 'wrong' }], `expected only Windows two ok → wrong; observed ${JSON.stringify(second.changes)}`);
    const unavailable = async () => ({ ready: false as const, reason: 'no free Windows machine' });
    const retry = await nightlyPlaybooks({ runner, night: '2026-12-03', finalAttempt: false, readiness: unavailable, previous: () => second.table });
    assert.equal(retry, null, `expected retry before final attempt, observed ${JSON.stringify(retry)}`);
    windowsFree = false;
    const last = await nightlyPlaybooks({ runner, night: '2026-12-03', finalAttempt: true, readiness: ready, previous: () => second.table });
    assert.equal(last?.state, 'not-measured', `expected no table when Windows lease fails, observed ${JSON.stringify(last)}`);
    assert.ok(last?.state === 'not-measured' && last.reason.includes('no free test machine for windows'), `expected Windows unavailability reason, observed ${JSON.stringify(last)}`);
    const tables = readdirSync(join(root, 'state/test-playbooks/tables')).filter(name => name.endsWith('.json'));
    assert.equal(tables.length, 2, `expected exactly two tables for two measured nights, observed ${tables.length}`);
    ctx.recorder.event('desktop.playbook-nightly', { first: first.state, changes: second.changes, last, tables: tables.length });
    return { ok: true };
  },
}];

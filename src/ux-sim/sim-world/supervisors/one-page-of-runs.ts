import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { readLedger, saveLedger, type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { readRunTable } from '../../../kit/run-table/index.js';
import type { SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-23T11:00:00.000Z');
const at = (min: number): string => new Date(T0 + min * 60_000).toISOString();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-PAGE-OF-RUNS',
  title: 'Every run is one row on one page; a source that cannot be read is named and the other parts stand',
  async run({ universeRoot, recorder }) {
    try {
      const dir = join(universeRoot, 'loop-agents', 'fleet-conductor'), put = (path: string, v: unknown) => { const f = join(universeRoot, path); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(v)); };
      mkdirSync(dir, { recursive: true });
      const deps = { dir, now: new Date(T0) } as ConductorDeps, l = readLedger(deps);
      const goal = (id: string, kind: string, status: string, more: object = {}) => ({ id, kind, status, version: '0.4.25', world: 'ops', priority: 'P0', title: id, done: 'done', route: 'goal', why: '', attempts: 1, at: at(-60), triedHosts: [], ...more });
      const batch = (id: string, goals: string[], more: object = {}) => ({ id, goals, host: 'big-1', at: at(-30), state: 'placed', resourceBody: 'mission', brain: { model: 'model-a' }, ...more });
      Object.assign(l.goals, {
        'LAND-REPAIR-501-a1': goal('LAND-REPAIR-501-a1', 'land-repair', 'placed', { batch: 'b1', files: ['src/a.ts'], summary: 'the push was refused' }),
        'CELL-ON-SAME-PR': goal('CELL-ON-SAME-PR', 'implement', 'placed', { batch: 'b2', pr: 501 }),
        'WAITS': goal('WAITS', 'implement', 'verified', { wait: { since: at(-40), at: at(0), code: 'place-time', why: 'the clock ended' } }),
        'ENDED-NOW': goal('ENDED-NOW', 'land-repair', 'carded', { cls: 'push-refused', progressAt: at(-10), batch: 'b0' }),
        'ENDED-LONG-AGO': goal('ENDED-LONG-AGO', 'land-repair', 'carded', { cls: 'push-refused', progressAt: at(-60 * 24) }),
        'FINISHED': goal('FINISHED', 'implement', 'done', { pr: 400 }),
      });
      Object.assign(l.batches, { b0: batch('b0', ['ENDED-NOW'], { state: 'harvested' }), b1: batch('b1', ['LAND-REPAIR-501-a1']), b2: batch('b2', ['CELL-ON-SAME-PR'], { resourceBody: 'subagent', shipping: true }) });
      saveLedger(deps, l);   // the event: the page follows the ledger, nobody else writes it
      put('loop-agents/fleet-conductor/checkpoints.json', { goals: { 'LAND-REPAIR-501-a1': { at: at(-5), head: 'cccc' } } });
      put('agent-missions/m-1.json', { missionId: 'm-1', agent: 'codex', status: 'running', createdAt: at(-9), updatedAt: at(-1) });
      put('agent-missions/m-2.json', { missionId: 'm-2', agent: 'codex', status: 'completed', createdAt: at(-9), updatedAt: at(-1) });
      put('host-readiness/last.json', { at: at(-45), results: [{ host: 'big-1', outcome: 'ready', failed: [], diskPercent: 30, measuredAt: at(-45), checks: [{ id: 'memory', value: '31 GB' }] }] });
      const desk = fileDeskStore(join(universeRoot, 'gate-desk'), () => T0);
      desk.write({ schema: 1, key: 'k1', kind: 'pregate-light', by: 'x', params: { pr: '501', head: 'cccc' }, status: 'queued', attempt: 1, submittedAt: at(-3), queuedAt: at(-3), updatedAt: at(-3), timeoutMin: 15 } as unknown as Parameters<typeof desk.write>[0]);

      const page = readRunTable(universeRoot, new Date(T0));
      const row = (id: string) => page.runs.find(r => r.goal === id);
      assert.deepEqual(page.runs.map(r => r.goal).sort(), ['CELL-ON-SAME-PR', 'LAND-REPAIR-501-a1', 'm-1']);
      const repair = row('LAND-REPAIR-501-a1')!;
      assert.deepEqual([repair.host, repair.brain, repair.body, repair.pr, repair.files, repair.lastFailure], ['big-1', 'model-a', 'mission', 501, ['src/a.ts'], 'the push was refused']);
      // the work saved at HQ is progress; the run beside it has shown none for 30 minutes
      assert.deepEqual([repair.progressAt, repair.quiet, repair.head], [at(-5), false, 'cccc']);
      assert.deepEqual([row('CELL-ON-SAME-PR')!.quiet, row('CELL-ON-SAME-PR')!.step], [true, 'shipping']);
      assert.deepEqual([repair.alsoOnPr, row('CELL-ON-SAME-PR')!.alsoOnPr], [['CELL-ON-SAME-PR'], ['LAND-REPAIR-501-a1']]);
      assert.deepEqual(page.waits.map(w => [w.id, w.wait?.code]), [['WAITS', 'place-time']]);
      assert.deepEqual(page.ended.map(e => [e.goal, e.cause, e.host, e.brain]), [['ENDED-NOW', 'push-refused', 'big-1', 'model-a']]);
      assert.deepEqual(page.checks.map(c => [c.pr, c.state]), [[501, 'queued']]);
      // old server facts keep their value and their time; the allocation was never written: named, not «no limits»
      assert.deepEqual([page.hosts[0]!.memory, page.parts.hosts!.at, page.parts.hosts!.late], ['31 GB', at(-45), true]);
      assert.equal(page.parts.brains!.at, null); assert.match(page.parts.brains!.why!, /ENOENT/);
      put('llm-allocation/snapshot.json', { writtenAt: at(-2), reviewRouting: { supply: [{ member: 'model-a', accounts: [{ account: 'account-1', headroom: 42, why: 'available' }, { account: 'account-2', headroom: 0, why: 'at limit' }] }] } });
      const whole = readRunTable(universeRoot, new Date(T0));
      assert.deepEqual(whole.brains, [{ brain: 'model-a', account: 'account-1', left: 42, why: 'available' }, { brain: 'model-a', account: 'account-2', left: 0, why: 'at limit' }]);
      put('llm-allocation/snapshot.json', { writtenAt: at(-2), reviewRouting: { supply: [{ member: 'model-a', accounts: [{ account: 'account-3', why: 'unknown' }] }] } });
      assert.deepEqual(readRunTable(universeRoot, new Date(T0)).brains, [{ brain: 'model-a', account: 'account-3', left: null, why: 'unknown' }]);
      assert.deepEqual(['fleet', 'missions', 'checks', 'hosts', 'brains'].map(name => whole.parts[name]!.at), [at(0), at(0), at(0), at(-45), at(-2)]);
      assert.deepEqual([whole.runs.map(r => r.goal).sort(), whole.checks.map(c => [c.pr, c.state]), whole.hosts.map(h => [h.host, h.memory])], [['CELL-ON-SAME-PR', 'LAND-REPAIR-501-a1', 'm-1'], [[501, 'queued']], [['big-1', '31 GB']]]);
      assert.equal(page.seats, null);
      assert.equal(page.parts.fleet!.late, false);
      // saved work HQ cannot read is one line on the page, and the line leaves by itself when a read works
      const copies = (host: object) => put('loop-agents/fleet-conductor/checkpoints.json', { goals: { 'LAND-REPAIR-501-a1': { at: at(-5), head: 'cccc' } }, hosts: { 'big-1': host } });
      const said = () => { const p = readRunTable(universeRoot, new Date(T0)); return [p.parts.saved!.why ?? null, p.runs.find(r => r.goal === 'LAND-REPAIR-501-a1')!.head]; };
      copies({ pulledAt: at(-1), ok: false, failed: 4, since: at(-9), stuck: true, why: 'fetch: timed out' });
      assert.deepEqual(said(), [`the work saved on big-1 was not read 4 times in a row since ${at(-9)}: fetch: timed out`, 'cccc']);
      copies({ pulledAt: at(0), ok: true, refs: 1 });
      assert.deepEqual(said(), [null, 'cccc']);

      const cliRoot = join(universeRoot, 'cli-universe');
      const cliDir = join(cliRoot, 'loop-agents', 'fleet-conductor');
      const repoRoot = resolve(import.meta.dir, '../../../..');
      const cliEntry = join(repoRoot, 'bin', 'elanous.mjs');
      const cliNow = Date.now();
      const tCli = (min: number): string => new Date(cliNow + min * 60_000).toISOString();
      const cliPut = (rel: string, v: unknown) => {
        const f = join(cliRoot, rel);
        mkdirSync(dirname(f), { recursive: true });
        writeFileSync(f, JSON.stringify(v));
      };
      const runShipped = (extraArgs: string[]) => {
        const res = spawnElanousSync(
          [`--test=${cliRoot}`, '--config-dir', cliRoot, '--test-state-dir', cliRoot, 'fleet', 'runs', ...extraArgs],
          { stateDir: cliRoot, bin: cliEntry, cwd: repoRoot, encoding: 'utf8', timeout: 30_000 },
        );
        return { status: res.status, stdout: String(res.stdout ?? ''), stderr: String(res.stderr ?? '') };
      };
      try {
        mkdirSync(cliDir, { recursive: true });
        const cliDeps = { dir: cliDir, now: new Date(cliNow) } as ConductorDeps;
        const cliLedger = readLedger(cliDeps);
        Object.assign(cliLedger.goals, {
          'LAND-REPAIR-701-a1': goal('LAND-REPAIR-701-a1', 'land-repair', 'placed', { at: tCli(-10), batch: 'b701', files: ['src/b.ts'] }),
        });
        Object.assign(cliLedger.batches, {
          b701: batch('b701', ['LAND-REPAIR-701-a1'], { at: tCli(-5), resourceBody: 'mission', brain: { model: 'model-a' } }),
        });
        saveLedger(cliDeps, cliLedger);
        cliPut('loop-agents/fleet-conductor/checkpoints.json', { goals: { 'LAND-REPAIR-701-a1': { at: tCli(-1), head: 'dddd' } } });
        cliPut('agent-missions/m-cli-1.json', { missionId: 'm-cli-1', agent: 'codex', status: 'running', createdAt: tCli(-4), updatedAt: tCli(-1) });
        cliPut('host-readiness/last.json', { at: tCli(-2), results: [{ host: 'big-1', outcome: 'ready', failed: [], diskPercent: 25, measuredAt: tCli(-2), checks: [{ id: 'memory', value: '64 GB' }] }] });
        cliPut('llm-allocation/snapshot.json', {
          writtenAt: tCli(-1),
          reviewRouting: {
            supply: [{ member: 'model-a', accounts: [{ account: 'acct-1', headroom: 42, why: '42% left' }, { account: 'acct-2', headroom: 0, why: 'at cap' }] }],
          },
        });
        const cliDesk = fileDeskStore(join(cliRoot, 'gate-desk'), () => cliNow);
        cliDesk.write({ schema: 1, key: 'k-cli-1', kind: 'pregate-light', by: 'x', params: { pr: '701', head: 'dddd' }, status: 'queued', attempt: 1, submittedAt: tCli(-2), queuedAt: tCli(-2), updatedAt: tCli(-2), timeoutMin: 15 } as unknown as Parameters<typeof cliDesk.write>[0]);

        const freshRes = runShipped(['--json']);
        assert.equal(freshRes.status, 0, `shipped fleet runs --json failed: ${freshRes.stderr}`);
        const cliPage = JSON.parse(freshRes.stdout) as ReturnType<typeof readRunTable>;
        assert.deepEqual(cliPage.runs.map(r => r.goal).sort(), ['LAND-REPAIR-701-a1', 'm-cli-1']);
        assert.deepEqual(cliPage.checks.map(c => [c.pr, c.state, c.head]), [[701, 'queued', 'dddd']]);
        assert.deepEqual(cliPage.hosts.map(h => [h.host, h.ready, h.memory, h.at]), [['big-1', true, '64 GB', tCli(-2)]]);
        assert.deepEqual(cliPage.brains, [
          { brain: 'model-a', account: 'acct-1', left: 42, why: '42% left' },
          { brain: 'model-a', account: 'acct-2', left: 0, why: 'at cap' },
        ]);
        assert.deepEqual([cliPage.parts.fleet!.at, cliPage.parts.fleet!.late], [tCli(0), false]);
        assert.equal(typeof cliPage.parts.missions!.at, 'string');
        assert.equal(cliPage.parts.missions!.late, false);
        assert.equal(typeof cliPage.parts.checks!.at, 'string');
        assert.equal(cliPage.parts.checks!.late, false);
        assert.deepEqual([cliPage.parts.hosts!.at, cliPage.parts.hosts!.late], [tCli(-2), false]);
        assert.deepEqual([cliPage.parts.brains!.at, cliPage.parts.brains!.late], [tCli(-1), false]);

        cliPut('host-readiness/last.json', { at: tCli(-45), results: [{ host: 'big-1', outcome: 'ready', failed: [], diskPercent: 25, measuredAt: tCli(-45), checks: [{ id: 'memory', value: '64 GB' }] }] });
        rmSync(join(cliRoot, 'llm-allocation', 'snapshot.json'), { force: true });
        const staleRes = runShipped(['--json']);
        assert.equal(staleRes.status, 0, `shipped fleet runs --json (stale) failed: ${staleRes.stderr}`);
        const stalePage = JSON.parse(staleRes.stdout) as ReturnType<typeof readRunTable>;
        assert.deepEqual([stalePage.parts.hosts!.at, stalePage.parts.hosts!.late, stalePage.hosts[0]!.memory], [tCli(-45), true, '64 GB']);
        assert.equal(stalePage.parts.brains!.at, null);
        assert.equal(stalePage.parts.brains!.late, true);
        assert.match(stalePage.parts.brains!.why!, /ENOENT/);
        assert.deepEqual(stalePage.brains, []);
        assert.deepEqual(stalePage.runs.map(r => r.goal).sort(), ['LAND-REPAIR-701-a1', 'm-cli-1']);
        assert.deepEqual(stalePage.checks.map(c => c.pr), [701]);
        assert.deepEqual([stalePage.parts.fleet!.late, stalePage.parts.missions!.late, stalePage.parts.checks!.late], [false, false, false]);

        const textRes = runShipped([]);
        assert.equal(textRes.status, 0, `shipped fleet runs failed: ${textRes.stderr}`);
        assert.match(textRes.stdout, new RegExp(`hosts: measured ${tCli(-45).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
        assert.match(textRes.stdout, /brains: not measured/);
      } finally {
        rmSync(cliRoot, { recursive: true, force: true });
      }
      recorder.event('run-table.page', { runs: page.runs.length, parts: Object.keys(page.parts) });
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'the page of runs is not whole', diff: String(e).replace(/\s+/g, ' ') }; }
  },
}];

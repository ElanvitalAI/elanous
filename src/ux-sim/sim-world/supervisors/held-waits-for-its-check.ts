// HELD-WAITS-FOR-ITS-CHECK — 12-24 14:28 KST: 58 checks in line, 6 at work, and 21 of the 58 were of held PRs. Nobody had asked for them: two machines
// ask for every open PR without a check. 24 PRs that could land waited behind them.
// Real: the desk pass, the desk's files, the shipped job kinds and the file of the holds. Synthetic: one server with one free place, and the runner.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finish, staleHeadWhy, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HELD-WAITS-FOR-ITS-CHECK',
  title: 'The check a machine asked for a held PR keeps its place and does not run until the hold ends or somebody asks for it',
  async run(ctx) {
    const keys = ['RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_PHASE_OFF'], before = keys.map(k => [k, process.env[k]] as const);
    const root = join(ctx.universeRoot, `held-${ctx.seed}`), min = 60_000, start = Date.now() - 20 * min; let turn = 0;
    const ledgerPath = join(root, 'world.sqlite'); mkdirSync(root, { recursive: true });
    Object.assign(process.env, { RESOURCE_FACTS_LEDGER: ledgerPath, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PHASE_OFF: '1' });
    const holds = (prs: number[]) => { mkdirSync(join(root, 'land-graph'), { recursive: true });
      writeFileSync(join(root, 'land-graph', 'holds.json'), JSON.stringify(Object.fromEntries(prs.map(pr => [pr, { reason: 'DIRECTOR reads it first', by: 'OP', at: new Date(start).toISOString() }])))); };
    const store = liveDeskStore(root), kinds = loadJobKinds();
    const ask = (pr: number, by: string, more: Record<string, string> = {}) => submit(store, kinds, { kind: 'pregate-light', by, params: { pr: String(pr), head: String(pr).repeat(8), ...more } }, start + turn++ * min);
    /** One pass over one free place; what it starts ends at once. */
    const pass = (): string => {
      const at = start + turn++ * min, r = liveDispatch(root, at, { launch: () => process.pid, room: lane => (lane === 'pregate' ? [{ host: 'synthetic-gate', free: 1 }] : []), sameHead: () => () => null });
      return r.launched.map(j => { const job = store.read(j.key)!; finish(store, job.key, job.attempt, { rc: 0, why: 'sim' }, at + 1); return job.params.pr!; }).join();
    };
    try {
      const at = new Date(start).toISOString(), tags = ['billing:on-demand', 'role:gate', 'capability:userns'];
      recordWorldEvents([{ event: 'world-actor', by: 'GUARDIAN', at, actor: { id: 'vm:synthetic-gate', host: 'synthetic-gate', mode: 'owner', kind: 'vm', registered: true, meta: { paid: true, paidApproved: true, ncpu: 32, load1: 1, loadAt: at,
        memAvailGb: 128, diskFreeMb: 500_000, factsAt: at, registryHealth: 'ready', health: 'healthy', registryState: 'active', preemptible: false, tags } } }] as Parameters<typeof recordWorldEvents>[0], ledgerPath);
      resetResourceFactsCache();
      holds([10001, 10003]);
      // The oldest is a held one, and so is the third. A landed PR's check runs, whatever stands in the book.
      ask(10001, 'land-graph-rehome'); ask(10002, 'land-graph-rehome'); ask(10003, 'steward'); ask(10004, 'land-graph-rehome'); ask(10005, 'land-graph-rehome');
      const first = pass(); assert.equal(first, '10002');
      assert.equal(store.list().find(j => j.params.pr === '10001')?.status, 'queued');
      holds([10003]); // the hold of 10001 ends: it is the oldest one, so its turn is next
      assert.equal(pass(), '10001');
      // somebody reads 10003 and asks for its check: it runs with its hold, in its own turn, before the two that were asked for later
      const again = ask(10003, 'OP'); assert.equal(again.reused, true);
      assert.deepEqual([pass(), pass(), pass(), pass()], ['10003', '10004', '10005', '']);
      holds([10006]); ask(10006, 'RUN-DOCTOR'); assert.equal(pass(), '10006');
      // 10007 lands while its check waits for the hold: the same machine asks again for the landed head, and that check runs
      holds([10007]); ask(10007, 'land-graph-rehome'); assert.equal(pass(), ''); const landed = ask(10007, 'land-graph-rehome', { merged: 'true' }); assert.equal(landed.reused, true);
      // … and the list of open PRs, read after it landed, does not end it as «closed»
      assert.equal(staleHeadWhy(landed.job, kinds, { fetchedAtMs: start + turn * min, heads: new Map() }), null); assert.equal(pass(), '10007');
      ctx.recorder.event('held-waits', { first });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e).slice(0, 600)); }
    finally { for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v; resetResourceFactsCache(); }
  },
}];

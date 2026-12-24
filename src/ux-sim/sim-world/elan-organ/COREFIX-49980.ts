import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { subagentRailInstalled } from '../../../kit/elan-organ/subagent-rail-canary.js';
import { openRequest, closeRequest, loadRailPolicy } from '../../../kit/stage-ledger/rail.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { canaryLedger, launchIfOpen, queueCanary } from '../../../worker/fleet-canary-ledger.js';
import { subagentCanaryScene } from './GOAL-SUBAGENT-FLEET-CANARY-3-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export async function corefix49980(root: string) {
  const failures: string[] = [];
  const check = (part: string, expected: unknown, observed: unknown) => {
    if (expected !== observed) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
  };
  const setup = (name: string, failSpot = false) => {
    const dir = join(root, name); mkdirSync(dir, { recursive: true });
    const io = { stateRoot: dir, host: 'sim-controller', policy: loadRailPolicy().policy! };
    const request = () => {
      const req = { kind: 'rail', door: 'install', actor: 'graph:rail' };
      const opened = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'sim' } });
      if (!opened.ok || !closeRequest(io, { ...req, id: opened.id }, { rc: 0, target: 'a'.repeat(40) })) throw Error('rail setup failed');
      return opened.id;
    };
    const hosts = ['local', 'remote', 'spot'].map((host, i) => ({ host, source: 'ledger' as const,
      hq: i === 0, preemptible: i === 2, health: 'healthy' as const, roles: ['hand' as const], priority: i,
      ncpu: 8, paid: false, paidApproved: false, note: null }));
    const facts = { ...resourceFacts({ ledgerPath: join(dir, 'world'), policyFile: join(dir, 'policy') }), hosts };
    const ports = { universe: 'test', payer: 'sim', facts: () => facts, card: () => {}, pool: {
      now: () => 0, account: () => ({ concurrency: null, factor: 1 }), store: (key: string) => key,
      bodies: () => hosts.map(h => ({ id: h.host, host: h.host, kind: 'in-process' as const, universe: 'test',
        online: true, ramTotalMb: 8192, ramFreeMb: 8192, cpus: 8, load1: 0 })),
      run: async (env: { taskId: string }, body: { host: string }) => ({ ok: true, output: failSpot && body.host === 'spot' ? 'wrong' : env.taskId }),
    } };
    return { dir, request, ports, spotFails: (fails: boolean) => { failSpot = fails; } };
  };
  {
    const { dir, request, ports } = setup('race');
    const id = request(); queueCanary(dir, id);
    const db = canaryLedger(dir); db.exec("UPDATE installs SET fact='fleet-canary-open', at='2000-01-01T00:00:00Z'"); db.close();
    let dispatched = false, attempted = false, inside = false;
    const close = Database.prototype.close;
    Database.prototype.close = function (...args: Parameters<typeof close>) {
      const result = close.apply(this, args);
      if (!inside && !attempted) {
        inside = true;
        try {
          const probe = canaryLedger(dir);
          const accepted = probe.query('SELECT 1 FROM events WHERE request=?').get(id);
          probe.close();
          if (accepted) { attempted = true; launchIfOpen(dir, () => { dispatched = true; }); }
        } finally { inside = false; }
      }
      return result;
    };
    try { subagentRailInstalled(dir, { kind: 'rail-installed', request: id }, ports); }
    finally { Database.prototype.close = close; }
    check('race-attempted', true, attempted);
    check('race-dispatch', false, dispatched);
  }
  for (const state of ['running', 'held'] as const) {
    const { dir, request, ports } = setup(state, state === 'held');
    const first = request();
    const handle = subagentRailInstalled(dir, { kind: 'rail-installed', request: first }, ports);
    if (state === 'held') {
      const row = await handle.done;
      check('failed-canary', 'held', row.state);
      check('failed-canary-passed', 2, row.passed);
    }
    const second = request(); queueCanary(dir, second);
    const db = canaryLedger(dir); db.exec("UPDATE installs SET fact='fleet-canary-open', at='2000-01-01T00:00:00Z'"); db.close();
    let dispatched = false;
    launchIfOpen(dir, () => { dispatched = true; });
    check(`earlier-${state}`, false, dispatched);
  }
  {
    const { dir, request, ports, spotFails } = setup('recovery', true);
    const first = request();
    const failed = await subagentRailInstalled(dir, { kind: 'rail-installed', request: first }, ports).done;
    check('recovery-first-held', 'held', failed.state);
    check('recovery-first-passed', 2, failed.passed);
    spotFails(false);
    const second = request();
    const handle = subagentRailInstalled(dir, { kind: 'rail-installed', request: second }, ports);
    let dispatched = false;
    launchIfOpen(dir, () => { dispatched = true; });
    check('recovery-running-blocks', false, dispatched);
    const passed = await handle.done;
    check('recovery-second-open', 'open', passed.state);
    check('recovery-second-passed', 3, passed.passed);
    check('recovery-duplicate-preserves-failure', 'held', (await subagentRailInstalled(dir, { kind: 'rail-installed', request: first }, ports).done).state);
    launchIfOpen(dir, () => { dispatched = true; });
    check('recovery-dispatch', true, dispatched);
    const db = canaryLedger(dir);
    const saved = db.query('SELECT row FROM subagent_canaries WHERE request=?').get(first) as { row: string };
    db.close();
    check('recovery-audit-retained', 'held', JSON.parse(saved.row).state);
    spotFails(true);
    const third = request();
    const laterFailure = await subagentRailInstalled(dir, { kind: 'rail-installed', request: third }, ports).done;
    check('recovery-later-failure', 'held', laterFailure.state);
    dispatched = false;
    launchIfOpen(dir, () => { dispatched = true; });
    check('recovery-older-success-cannot-clear-later-failure', false, dispatched);
  }
  for (const mode of ['pass', 'failure', 'substitute', 'missing'] as const) {
    try { await subagentCanaryScene(join(root, mode), mode); }
    catch (error) { failures.push(`${mode}: expected existing row assertions to pass, observed ${String(error)}`); }
  }
  if (failures.length) throw Error(failures.join('\u2028'));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49980', title: 'Atomic rail canary hold and overlapping requests',
  async run(ctx) { await corefix49980(ctx.universeRoot); return { ok: true }; },
}];

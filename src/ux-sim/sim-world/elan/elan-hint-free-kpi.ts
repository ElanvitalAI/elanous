// Done when: A retry instruction in the goal is recorded as an external hint in the result envelope.
// Done when: A person's live retry instruction is recorded in the result envelope with its source.
// Done when: Of a clean completion, an assisted completion, and a failure, only the clean completion counts as hint-free (1/3).
// Done when: A world-guide fact is supplied through the receptor without becoming a hint.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createSqliteGraphMemoryPort } from '../../../graph-runner/memory-scopes.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { resetElanWorldCache, startElan, type ElanDeps, type ElanResult } from '../../../loop-agent/v5/elan-life.js';
import { minimalWorld } from '../../../loop-agent/v5/world.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../../worker/fleet.js';
import { sideNumbers } from '../../simkit/ab.js';
import type { SimKitReceipt } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-HINT-FREE-KPI',
  title: 'Hint-free completion records external help and excludes assisted runs',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const compiled = lintAgentDir(join(repo, 'graphs/loop-agents/_templates/mission'), { triggersDir: join(repo, 'graphs/triggers') }).compiled;
    if (!compiled) throw new Error('mission template did not compile');
    async function execute(name: string, goal: string, steer: boolean, fail: boolean): Promise<ElanResult> {
      resetElanWorldCache();
      const dir = join(ctx.universeRoot, name);
      mkdirSync(dir, { recursive: true });
      let clock = Date.parse('2026-12-03T05:00:00Z');
      const now = () => new Date(clock);
      const store = new WorkerRegistryStore(join(dir, 'workers.sqlite'), now);
      const driver = (id: string): FleetDriver => ({
        id,
        async spawn(_input, _params, emit) {
          setTimeout(() => emit({ kind: 'result', ok: !fail, summary: fail ? 'failed' : 'evidence: done' }), 0);
          return { ref: `${id}-1`, registryId: `organ:${id}-1`, adopt: false };
        },
        async steer() { return 'steered'; },
        async collect() { return {}; },
        async stop() { return 'stopped'; },
      });
      const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: ['subagent', 'hand', 'child-harness', 'ta'].map(driver) });
      const world = () => ({ ...minimalWorld({ stateRoot: join(dir, 'state'), localOrgan: 'subagent', cwd: join(dir, 'repo'), universe: 'sim', envKeep: [] }), name: 'fixture-world', minimal: false, locations: { shell: 'fixture-shell', window: 'fixture-window' }, area: { repo: 'world-repo', host: 'world-host' } });
      const deps: ElanDeps = {
        template: compiled!, fleet, worldGuide: async () => world(), minimalWorld: world,
        memoryPort: w => createSqliteGraphMemoryPort({ root: w.memory.root, identity: { memberId: w.memory.tenant, universe: 'sim', provenance: 'sim' }, now }),
        secrets: () => null, skills: () => null, env: {}, now,
        sleep: async ms => { clock += ms; await new Promise(r => setTimeout(r, 1)); }, log: () => {}, holder: name,
      };
      try {
        const handle = await startElan({ goal, owner: 'human', doneWhen: ['probe:evidence-row'] }, deps);
        if ('refused' in handle) throw new Error(`start refused: ${handle.refused}`);
        if (steer) await handle.note('retry after 500');
        return await handle.done;
      } finally { store.close(); }
    }
    ctx.recorder.step('run real Elan against fake organs and world guide');
    const clean = await execute('clean', 'Summarize the document', false, false);
    const assisted = await execute('assisted', 'Summarize the document; retry after 500', true, false);
    const failed = await execute('failed', 'Summarize the document', false, true);
    for (const [name, result] of [['clean', clean], ['assisted', assisted], ['failed', failed]] as const) {
      ctx.recorder.event('elan.hint-free.envelope', { name, verdict: result.verdict, reason: result.reason, hints: result.hints ?? null, world: result.world.name });
      if (!Array.isArray(result.hints)) throw new Error(`${name}: hint evidence missing`);
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: result.verdict === 'done' ? 1 : 0, hints: result.hints.length });
    }
    const checks: Array<[string, boolean]> = [
      ['goal retry instruction absent from envelope hints', assisted.hints?.some(h => h.text.includes('retry after 500') && h.from === 'human') === true],
      ['live retry instruction absent from envelope hints', assisted.hints?.some(h => h.kind === 'steer' && h.from === 'note' && h.text === 'retry after 500') === true],
      ['hint-free completion count is not 1 of 3', sideNumbers({ totals: { runs: 3, pass: 2, failures: 1, wallMs: 0, metrics: {} }, runs: [clean, assisted, failed].map(r => ({ ok: r.verdict === 'done', metrics: { hints: r.hints?.length ?? NaN } })) } as unknown as SimKitReceipt).hintFreeRuns === 1],
      ['world guide fact was counted as a hint', clean.world.name === 'fixture-world' && JSON.stringify(clean.hints) === '[]'],
    ];
    for (const [label, ok] of checks) ctx.recorder.event('elan.hint-free.check', { label, ok });
    const first = checks.find(([, ok]) => !ok);
    return first ? { ok: false, diff: first[0], reason: first[0] } : { ok: true };
  },
}];

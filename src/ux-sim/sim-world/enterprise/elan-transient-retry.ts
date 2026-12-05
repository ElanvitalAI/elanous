// The fleet driver is a fake GitHub push device; the Elan life and policy loader are production code.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../../worker/fleet.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { resetElanWorldCache, startElan, type ElanDeps } from '../../../loop-agent/v5/elan-life.js';
import { createElanLedger } from '../../../loop-agent/v5/elan-ledger.js';
import { minimalWorld } from '../../../loop-agent/v5/world.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const pushFailure = 'git push origin HEAD: fatal: unable to access https://github.com/org/repo/: The requested URL returned error: 503';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-TRANSIENT-RETRY',
  title: 'Elan retries transient push failures before blocking',
  async run(ctx) {
    let clock = Date.parse('2026-12-03T05:00:00Z');
    const now = () => new Date(clock);
    const root = ctx.universeRoot;
    const deviceRoot = join(root, 'github');
    mkdirSync(deviceRoot, { recursive: true });
    const store = new WorkerRegistryStore(join(root, 'workers.sqlite'), now);
    const ledger = createElanLedger(join(root, 'ledger'), now);
    const attempts: { at: number; organ: string }[] = [];
    const retries: { at: number; retry: unknown; organ: unknown; state: string | undefined; outcome: string | null | undefined }[] = [];
    const logs: string[] = [];
    const driver: FleetDriver = {
      id: 'subagent',
      async spawn(_input, policy, emit) {
        const attempt = attempts.length + 1;
        attempts.push({ at: clock, organ: policy.id });
        appendFileSync(join(deviceRoot, 'push.jsonl'), JSON.stringify({ attempt, at: now().toISOString(), method: 'push-write', status: 503, organ: policy.id }) + '\n');
        ctx.recorder.event('github.push-write', { attempt, at: now().toISOString(), status: 503, organ: policy.id });
        setTimeout(() => emit({ kind: 'result', ok: false, summary: pushFailure }), 0);
        return { ref: `push-${attempt}`, registryId: `organ:push-${attempt}`, adopt: false };
      },
      async collect() { return {}; },
      async stop() { return 'stopped'; },
      async cleanup(ref) { return { salvaged: [], removed: [ref], left: [] }; },
    };
    try {
      resetElanWorldCache();
      const parsed = lintAgentDir(join(repo, 'graphs/loop-agents/_templates/land-repair-task'), { triggersDir: join(repo, 'graphs/triggers') });
      if (!parsed.compiled || parsed.errors.length) throw new Error(`policy: ${parsed.errors.join('; ')}`);
      const template = parsed.compiled;
      if (template.task?.transientRetry?.maxRetries !== 2 || template.task.transientRetry.intervalSec !== 10) throw new Error('expected YAML policy: 2 retries, 10 seconds');
      const deps: ElanDeps = {
        template, fleet: createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: [driver] }), worldGuide: null,
        minimalWorld: () => ({ ...minimalWorld({ stateRoot: join(root, 'state'), localOrgan: 'subagent', cwd: join(root, 'repo'), universe: 'sim', envKeep: ['PATH'] }), locations: { repo: join(root, 'repo'), train: 'sim-train', gate: 'sim-gate' } }),
        memoryPort: () => null, secrets: () => null, skills: () => null, env: { PATH: '/bin' }, now,
        sleep: async ms => { clock += ms; await new Promise(r => setTimeout(r, 1)); },
        ledger: () => ledger,
        log: (event, data) => {
          logs.push(event);
          ctx.recorder.event(event, { ...data, at: now().toISOString() });
          if (event === 'elan.organ.retry') {
            const row = ledger.list()[0];
            retries.push({ at: clock, retry: data.retry, organ: data.organ, state: row?.state, outcome: row?.outcome });
            ctx.recorder.event('retry.ledger', { at: now().toISOString(), state: row?.state, outcome: row?.outcome });
          }
        }, holder: 'sim',
        judge: async (_check, input) => ({ ok: input.result.ok, evidence: input.result.summary }),
      };
      const handle = await startElan({ goal: 'repair push', doneWhen: ['probe:pr-ready'], owner: 'sim' }, deps);
      if ('refused' in handle) throw new Error(handle.refused);
      const result = await handle.done;
      const row = ledger.get(handle.id);
      ctx.recorder.event('retry.final', { at: now().toISOString(), elan: handle.id, outcome: result.outcome, selfDestruct: result.selfDestruct, state: row?.state });
      const checks: [string, boolean][] = [
        ['three push-write attempts on same engine', JSON.stringify(attempts.map(a => a.organ)) === JSON.stringify(['subagent', 'subagent', 'subagent'])],
        ['two transient retries', JSON.stringify(retries.map(r => [r.retry, r.organ])) === JSON.stringify([[1, 'subagent'], [2, 'subagent']])],
        ['ten seconds after each retry', retries.length === 2 && attempts[1]!.at - retries[0]!.at === 10000 && attempts[2]!.at - retries[1]!.at === 10000],
        ['active and not blocked during retries', retries.length === 2 && retries.every(r => r.state === 'active' && r.outcome !== 'blocked')],
        ['blocked only after exhaustion without self destruct', result.outcome === 'blocked' && result.selfDestruct === false && row?.outcome === 'blocked' && !!row.reason?.includes('transient retries exhausted') && logs.at(-1) === 'elan.end'],
      ];
      const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
      if (failed.length) return { ok: false, diff: failed.join('; '), reason: failed.join('; ') };
      return { ok: true };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { ok: false, diff: reason, reason };
    } finally { store.close(); }
  },
}];

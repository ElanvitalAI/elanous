import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveOrganDeps } from '../../../kit/elan-organ/live-wiring.js';
import { parseOrganSpec } from '../../../kit/elan-organ/spec.js';
import { fileLeaseStore, foldLeases, writerLeaseSilenceMin } from '../../../nexus/cell-writer-lease.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { runUnionVerification } from '../../../kit/elan-organ/union-live.js';
import { checkCell, simWorldScenarios as previous } from './elan-organ-cross-host.js';
import type { SubagentEnvelope } from '../../../worker/subagent-scale-out.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-KIT-ELAN-ORGAN-2',
  title: 'Live cross-host lease reclaim and distinct host identities',
  async run(ctx) {
    const old = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    resetEffectiveInstanceRoot();
    try {
      const spec = parseOrganSpec(readFileSync('graphs/loop-agents/_organs/land-repair/organ.yaml', 'utf8')).spec!;
      const deps = await liveOrganDeps(spec, ctx.universeRoot, { federation: false });
      const store = fileLeaseStore(join(ctx.universeRoot, 'nexus', 'cell-writer-leases.jsonl'));
      const brain = { declared: null, grade: null, route: 'test', family: 'codex', channel: 'native', model: 'test', skipped: [] } as const;
      let starts = 0;
      const start = async () => { starts++; return { elan: `body-${starts}`, body: `body-${starts}`, host: starts === 1 ? 'worker.site-a' : 'worker.site-b', done: new Promise<never>(() => {}) }; };
      const need = { organ: spec.id, lease: 'slot-1', isolation: 'worktree', verbs: [], exclude: [], units: ['one'] };
      const first = await deps.door.open(need, brain, start);
      const boundary = new Date(Date.now() + writerLeaseSilenceMin() * 60_000 + 2000);
      const expired = deps.door.expired!('slot-1', 'body-1', boundary);
      const wrong = deps.door.expired!('slot-1', 'body-wrong', boundary);
      const fresh = deps.door.expired!('slot-1', 'body-1', new Date());
      if (expired) deps.door.release(spec.id, 'slot-1', 'body-1');
      const afterRelease = [...foldLeases(store.read()).values()];
      const second = await deps.door.open(need, brain, start);
      const rows = [...foldLeases(store.read()).values()];
      const c1 = ['refused' in first, fresh, wrong, expired, !!afterRelease[0]?.endedAt, 'refused' in second, rows[0]?.seat, rows[0]?.assignment?.worker, rows[0]?.assignment?.host, starts];
      const runId = `distinct-${ctx.seed}`;
      let pid = 0;
      const answer = (env: SubagentEnvelope, host: string) => {
        // Run the shipped child command, faking only its hostname and its external test runner.
        const command = env.argv![2]!.replace("import { hostname } from 'node:os';", `const hostname = () => ${JSON.stringify(host)};`).replace("const result = Bun.spawnSync([process.execPath, 'test', '--timeout', timeout, check], {stdout:'ignore', stderr:'ignore'});", 'const result = { success: true };');
        const result = Bun.spawnSync([process.execPath, '-e', command, runId, '5000', env.argv!.at(-1)!], { stdout: 'pipe', stderr: 'pipe' });
        const output = result.stdout.toString().trim().replace(/\|\d+$/, `|${++pid}`);
        return { ok: result.success, output };
      };
      const union = await runUnionVerification(join(ctx.universeRoot, 'union'), {
        localCeiling: 1,
        hosts: () => [{ name: 'worker.site-b', target: 'child-harness', online: true, freeSlots: 5 }],
        runLocal: async env => answer(env, 'worker.site-a'), runRemote: async (env, host) => answer(env, host),
      }, runId);
      const legacy = await previous[1]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'legacy') });
      return checkCell([
        { part: 'C1', event: 'live expiry, return and reassignment', expect: [false, false, false, true, true, false, 'ORGAN:LAND-REPAIR', 'body-2', 'worker.site-b', 2], observed: c1 },
        { part: 'C2', event: 'two full hostnames meet the union minimum', expect: [true, 5, 2], observed: [union.ok, union.members, union.hosts] },
        { part: 'E1', event: 'existing scene guards', expect: true, observed: legacy.ok },
      ]);
    } finally {
      if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old;
      resetEffectiveInstanceRoot();
    }
  },
}];

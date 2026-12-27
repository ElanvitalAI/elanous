import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, runConductorNode, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-89A270BF7923D67F8EB5';
const scene = `GOAL-${id}-PROOF`;
const file = 'src/ux-sim/sim-world/fleet/subagent-code-member.test.ts';
const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scene,
  title: 'Main recovery test passes and omitting cellBodies reproduces the push-wrap-mixed hold',
  async run(ctx) {
    // C1 / U1: run the reported check and the fixed push-wrap-mixed check on this checkout.
    for (const filter of ['subagent CODE member push-wrap-moved-check$', 'subagent CODE member push-wrap-mixed$']) {
      const result = spawnSync(process.execPath, ['test', file, '-t', filter], {
        cwd: repo,
        encoding: 'utf8',
        timeout: 120_000,
        env: { ...process.env, FORCE_COLOR: '0' },
      });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      if (result.status !== 0 || result.error || result.signal || !/^\s*1 pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output)) {
        ctx.recorder.event('recovery.test-failed', { filter, status: result.status, signal: result.signal, error: result.error?.message ?? null, output: output.slice(-4000) });
        return simWorldFailure(output.slice(-4000), `C1/U1: ${filter} did not pass`);
      }
      ctx.recorder.event('recovery.test', { filter, passed: 1, failed: 0 });
    }

    // E1: when cellBodies is omitted from placedWrap's ports, member is held as no-detail and only next is placed.
    const root = join(ctx.universeRoot, 'without-repair');
    const stateRoot = join(root, 'state');
    const dir = join(stateRoot, 'loop-agents', 'fleet-conductor');
    const prevStateRoot = getTestStateRoot();
    setTestStateRoot(stateRoot);
    try {
      for (const [key, value] of [
        ['body-wrap.yaml#live', '1'],
        ['body-wrap.yaml#only_goal', 'member:subagent'],
        ['capsule-isolation.yaml#capsule.isolation.max_subagent_level', '3'],
      ] as const) {
        const set = await setOpsValue({ key, value, by: 'OP', why: 'sim', untilMs: Date.now() + 60_000 }, { stateRoot });
        if (!set.ok) return simWorldFailure(String(set.error ?? 'setOpsValue failed'), `E1 setup failed: ${set.error}`);
      }
      const now = new Date('2026-12-22T00:00:00.000Z');
      const p = loadFleetConductorPolicy();
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
        batches: {},
        pregates: {},
        goals: Object.fromEntries(['member', 'next'].map(gid => [gid, {
          id: gid, title: gid, done: '', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0',
          route: 'goal', why: '', status: 'verified', at: now.toISOString(), attempts: 0, triedHosts: [],
          goal: 'Make the part in src/part.ts and check it with src/part.test.ts.', isolationTags: ['verb:make'], files: [`docs/${gid}.md`],
        }])),
      }));
      const sent: string[][] = [];
      const ports: Partial<ConductorPorts> = {
        hosts: () => ['pad'],
        batchHost: hostname => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }),
        typecheckSlot: () => true,
        githubLogin: () => true,
        accountPin: () => ({ account: null, why: 'synthetic' }),
        mail: () => true,
        launch: (_host, _batch, goals) => { sent.push(goals.map(g => g.id)); return { ok: true, detail: 'synthetic' }; },
      };
      const d = { dir, runId: 'without-repair', now, ports: ports as ConductorPorts, policy: { ...p, yield: { ...p.yield, explorationShare: 0, subagentShare: 1 } } } as ConductorDeps;
      await runConductorNode('execution', d);
      nodePlace(d);
      const events = readFileSync(join(dir, 'events.jsonl'), 'utf8');
      if (JSON.stringify(sent) !== JSON.stringify([['next']]) || !events.includes('"kind":"body-wrap-evidence","cell":"member","outcome":"none"')) {
        return simWorldFailure(JSON.stringify({ sent, events: events.slice(-2000) }), 'E1: omitting cellBodies did not reproduce the no-detail hold on member');
      }
      ctx.recorder.event('recovery.edge-unrepaired', { sent, heldMember: true });
      return { ok: true };
    } finally {
      setTestStateRoot(prevStateRoot ?? null);
    }
  },
}];

// Exercise the tree CLI with fake brain, decomposition, and fleet devices in the isolated universe.
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-INDIVISIBLE-SKIP-DECOMPOSE',
  title: 'Fleet batch skips decomposition for indivisible goals',
  async run(ctx) {
    const root = ctx.universeRoot;
    const tree = join(import.meta.dir, '../../../..');
    const goalsFile = join(root, 'goals.json');
    const trace = join(root, 'trace.jsonl');
    const proof = { kind: 'test', ref: 'src/cli/fleet-cli-goals.test.ts', status: 'exists' };
    const contract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
      core: [{ id: 'C1', claim: 'The goal launches as one capsule', security4: 'none', proof }],
      edges: [{ id: 'E1', case: 'Goal can be decomposed', expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: 'Run the batch in a fake fleet', proof: { kind: 'sim', ref: 'fleet/FLEET-INDIVISIBLE-SKIP-DECOMPOSE', status: 'exists', driver: 'real' } }] };
    const preload = join(root, 'devices.ts');
    writeFileSync(preload, `
      import { appendFileSync } from 'node:fs';
      import { spyOn } from 'bun:test';
      import * as batch from ${JSON.stringify(join(tree, 'src/worker/fleet-batch.ts'))};
      import * as hq from ${JSON.stringify(join(tree, 'src/worker/fleet-hq.ts'))};
      import * as supply from ${JSON.stringify(join(tree, 'src/kit/brain-supply/index.ts'))};
      import * as live from ${JSON.stringify(join(tree, 'src/worker/fleet-decompose-live.ts'))};
      import * as graph from ${JSON.stringify(join(tree, 'src/worker/fleet-decompose-graph.ts'))};
      const record = (event, value) => appendFileSync(${JSON.stringify(trace)}, JSON.stringify({ event, value }) + '\\n');
      spyOn(hq, 'liveFleetIdentity').mockReturnValue({ hqIdentity: 'other', hqHost: null, remote: () => false });
      spyOn(batch, 'liveBatchHost').mockReturnValue({ hostname: 'sim', cpus: 16, load1: 0, totalRamMb: 65536, freeRamMb: 49152 });
      spyOn(supply, 'brainReceiptFor').mockResolvedValue({ ok: true, receipt: { id: 'fake', brain: { model: 'fake' }, env: {}, expiresAt: '', attempts: [] } });
      spyOn(live, 'liveFleetDecomposePorts').mockResolvedValue({});
      spyOn(graph, 'runGoalDecompose').mockImplementation(async (goal) => {
        record('walk', goal.id);
        return { goal: goal.id, terminal: 'launch', runId: '', path: [], size: null, plan: null, lanes: [], prs: {}, card: null, autopsy: null, summary: 'fake walk' };
      });
      const run = batch.runFleetBatch;
      spyOn(batch, 'runFleetBatch').mockImplementation(async (input) => {
        record('batch', input.goals.map(g => ({ id: g.id, goal: g.goal, indivisible: g.indivisible ?? null })));
        return run({ ...input, hqHost: null, hqIdentity: 'other', byHost: undefined, llmSlots: 1, sleep: async () => {},
          fleet: { spawn: async (request) => { record('spawn', request.goal.split('\\n\\n## CONTRACT')[0]); return { ok: false, refused: 'fake device', selection: null }; },
            collect: async () => ({ refused: 'fake device' }), stop: async () => ({ ok: false, refused: 'fake device' }) } });
      });
    `);
    const runCase = async (entries: object[], flags: string[]) => {
      writeFileSync(goalsFile, JSON.stringify(entries.map((e) => ({ ...e, contract }))));
      writeFileSync(trace, '');
      const cli = await simCli(['fleet', 'batch', '--goals-file', goalsFile, '--json', ...flags], {
        mode: 'spawn', allowPaths: [['fleet', 'batch']], stateRoot: root, configRoot: join(root, 'config'),
        env: { BUN_OPTIONS: `--preload ${preload}` },
      });
      const events = existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map((s) => JSON.parse(s)) : [];
      return { rc: cli.exitCode, stderr: cli.stderr, stdout: cli.stdout, events };
    };
    const indiv = await runCase([{ id: 'a', goal: 'Implement alpha', indivisible: true }, { id: 'b', goal: 'Implement beta' },
      { id: 'c', goal: 'Implement gamma', indivisible: false }, { id: 'd', goal: 'Implement delta', indivisible: 'true' }], []);
    const flag = await runCase([{ id: 'e', goal: 'Implement epsilon' }], ['--no-decompose']);
    const dry = await runCase([{ id: 'f', goal: 'Implement zeta' }], ['--no-decompose', '--dry-run']);
    ctx.recorder.event('fleet.indivisible', { indiv, flag, dry });
    const values = (r: typeof indiv, event: string) => r.events.filter((e: { event: string }) => e.event === event).map((e: { value: unknown }) => e.value);
    const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const ok = eq(values(indiv, 'walk'), ['b', 'c', 'd']) && eq(values(indiv, 'batch'), [[
      { id: 'a', goal: 'Implement alpha', indivisible: true }, { id: 'b', goal: 'Implement beta', indivisible: null },
      { id: 'c', goal: 'Implement gamma', indivisible: null }, { id: 'd', goal: 'Implement delta', indivisible: null }]])
      && eq(values(indiv, 'spawn'), ['Implement alpha', 'Implement beta', 'Implement gamma', 'Implement delta'])
      && eq(values(flag, 'walk'), []) && eq(values(flag, 'batch'), [[{ id: 'e', goal: 'Implement epsilon', indivisible: null }]])
      && eq(values(flag, 'spawn'), ['Implement epsilon']) && dry.rc === 0 && eq(values(dry, 'walk'), [])
      && eq(values(dry, 'batch'), [[{ id: 'f', goal: 'Implement zeta', indivisible: null }]]);
    return ok ? { ok: true } : { ok: false, reason: 'fleet decomposition or capsule routing differs', diff: JSON.stringify({ indiv, flag, dry }) };
  },
}];

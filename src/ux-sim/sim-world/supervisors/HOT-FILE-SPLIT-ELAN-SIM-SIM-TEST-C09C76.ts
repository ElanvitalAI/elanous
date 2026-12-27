// HOT-FILE-SPLIT-ELAN-SIM-SIM-TEST-C09C76 — the BRD scenes moved out of the elan-sim hot test file still drive the real tick door.
// #48037 split src/ux-sim/elan-sim/elan-sim.sim.test.ts and gave the three card-owned BRD scenes (graphs/loop-agents/brd/BRD-KPI-OK-QUIET ·
// BRD-FLOW-MISS-ACTS · BRD-DENY-LIST-CARD) an overlay that pins the flow KPI (card.control_kpi = ready_to_claim_per_hour) because the shipped
// brd card now controls on another KPI. The REAL entry point: runElanSimFile (the same door `eln sim elan` and the card's own behavior suite
// walk) over the scene list the brd card declares (agent.yaml card.simulation.scenes) — synthetic measures/boards/brain replies in, the
// behavior rows + mails + OP cards out. The disabling mutation: re-apply the card's own control_kpi on top of the scene overlay (agentPatch) —
// every scene must then go red. Fakes: situation numbers · the LLM (stub brain in the scene). No ssh · no live LLM · No shadow mode.
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { defaultScenes, runElanSimFile } from '../../elan-sim/run.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = join(import.meta.dir, '../../../..');
const ELAN_SIM_DIR = join(REPO, 'src/ux-sim/elan-sim');
const SPLIT_MODULES = ['elan-sim.sim.test.ts', 'elan-sim.worlds.test.ts', 'elan-sim.cli.test.ts', 'elan-sim.detectors.test.ts', 'elan-sim.negative.test.ts'] as const;
const BEFORE_LINES = 200;
const AGENT = 'brd';
const universe = (ctx: SimWorldScenarioContext, name: string): string => { const dir = join(ctx.universeRoot, name); mkdirSync(dir, { recursive: true }); return dir; };
/** The three card-owned BRD scenes this split must keep — pinned by ID with the behavior row each one asserts. */
const BRD_SPLIT_SCENES: Readonly<Record<string, string>> = {
  'BRD-KPI-OK-QUIET': 'kpi-ok-quiet',
  'BRD-FLOW-MISS-ACTS': 'flow-miss-acts',
  'BRD-DENY-LIST-CARD': 'deny-list-card',
};
type BrdSceneSource = (agent: string) => string[];
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

export const brdSplitScene = (sceneSource: BrdSceneSource = (agent) => defaultScenes(agent), splitDir = ELAN_SIM_DIR) => async (ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> => {
  const card = (parseYaml(readFileSync(join(REPO, 'graphs/loop-agents', AGENT, 'agent.yaml'), 'utf8')) as { card?: { control_kpi?: string; simulation?: { scenes?: string[] } } }).card;
  const cardKpi = card?.control_kpi;
  if (!cardKpi) return fail('the shipped brd card must name its own control_kpi', card);
  const files = sceneSource(AGENT);
  const names = files.map(f => f.split('/').pop()!.replace(/\.ya?ml$/u, ''));
  const want = Object.keys(BRD_SPLIT_SCENES);
  if (files.length !== want.length || [...names].sort().join('|') !== [...want].sort().join('|')) {
    return fail('the brd card must declare exactly the three split scenes by ID', { want, got: names });
  }

  const real: Record<string, string> = {}; const mutated: Record<string, string> = {};
  const failedRows: Record<string, string> = {};
  for (const [i, file] of files.entries()) {
    const id = names[i]!;
    const ok = await runElanSimFile(file, AGENT, { universeRoot: universe(ctx, `real-${id}`) });
    if (ok.errors.length || !ok.receipt) return fail(`${id}: the scene must load`, ok.errors);
    if (ok.receipt.scene !== id) return fail(`${id}: the scene file must carry its own ID`, { file, scene: ok.receipt.scene });
    real[id] = ok.receipt.verdict;
    if (ok.receipt.verdict !== 'pass') return fail(`${id}: the scene must pass on the real tick door`, { verdict: ok.receipt.verdict, expect: ok.receipt.expect.filter(e => !e.pass), kpi: ok.receipt.ticks.map(t => t.kpi) });
    const row = ok.receipt.expect.find(e => e.expect.kind === 'behavior')?.expect.row;
    if (row !== BRD_SPLIT_SCENES[id]) return fail(`${id}: the scene must assert its own behavior row`, { row, want: BRD_SPLIT_SCENES[id] });
    // the scene overlay pins the flow KPI — the tick must report ready_to_claim_per_hour, not the card's control_kpi
    const kpi = ok.receipt.ticks[0]?.kpi.name;
    if (kpi === cardKpi || kpi !== 'ready_to_claim_per_hour') return fail(`${id}: the overlay must pin the flow KPI`, { kpi, cardKpi });

    const bad = await runElanSimFile(file, AGENT, { universeRoot: universe(ctx, `mut-${id}`), agentPatch: { card: { control_kpi: cardKpi } } });
    mutated[id] = bad.receipt?.verdict ?? 'error';
    const restoredKpi = bad.receipt?.ticks[0]?.kpi.name;
    const failed = bad.receipt?.expect.find(e => e.expect.kind === 'behavior' && !e.pass);
    if (bad.errors.length || mutated[id] !== 'fail' || restoredKpi !== cardKpi || !row || failed?.expect.row !== row) {
      return fail(`${id}: restoring the card KPI must fail the scene's behavior row`, {
        verdict: mutated[id], errors: bad.errors, restoredKpi, cardKpi, row, failed,
      });
    }
    failedRows[id] = row;
  }

  if (new Set(Object.values(failedRows)).size !== 3) return fail('each scene must assert its own behavior row', failedRows);

  const missing = SPLIT_MODULES.filter(name => !existsSync(join(splitDir, name)));
  if (missing.length) return fail('the split elan-sim test modules must exist', missing);
  const lines = Object.fromEntries(SPLIT_MODULES.map(name => [name, readFileSync(join(splitDir, name), 'utf8').split('\n').length - 1]));
  if (lines['elan-sim.sim.test.ts']! >= BEFORE_LINES) return fail('elan-sim.sim.test.ts must be shorter after split', lines);

  const graph = Object.fromEntries(SPLIT_MODULES.map(file => {
    const imports = [...readFileSync(join(splitDir, file), 'utf8').matchAll(/(?:from|import)\s+'\.\/([^']+)\.js'/gu)]
      .map(m => `${m[1]!}.ts`).filter(target => (SPLIT_MODULES as readonly string[]).includes(target));
    return [file, imports];
  }));
  const cycles: string[] = [];
  const seen = new Set<string>(); const stack = new Set<string>();
  const walk = (node: string, trail: string[]): void => {
    if (stack.has(node)) { cycles.push([...trail, node].join(' -> ')); return; }
    if (seen.has(node)) return;
    seen.add(node); stack.add(node);
    for (const next of graph[node] ?? []) walk(next, [...trail, node]);
    stack.delete(node);
  };
  for (const node of Object.keys(graph)) walk(node, []);
  if (cycles.length) return fail('elan-sim module reference graph must have 0 cycles', { cycles, graph });

  // These two passing split modules are only partial evidence: the other two
  // modules currently fail on main, so this is not an all-behavior claim.
  const splitTests: Record<string, number> = {};
  for (const [file, minimum] of [['elan-sim.cli.test.ts', 2], ['elan-sim.detectors.test.ts', 5]] as const) {
    const child = Bun.spawn([process.execPath, 'test', join(splitDir, file)], {
      cwd: REPO,
      env: { ...process.env, ELANOUS_STATE_DIR: universe(ctx, `tests-${file}`), ELANOUS_STATE_DIR_SOURCE: 'explicit' },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const output = `${stdout}\n${stderr}`;
    const count = Number(output.match(/(?:^|\n)\s*(\d+) pass\b/u)?.[1] ?? 0);
    if (code !== 0 || count < minimum) return fail(`${file}: split tests must run and pass`, { code, count, minimum, output });
    splitTests[file] = count;
  }

  ctx.recorder.event('hot-file-split-brd-scenes', { engine: ctx.engine, real, mutated, failedRows, lines, cycles: cycles.length, graph, splitTests });
  return { ok: true };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HOT-FILE-SPLIT-ELAN-SIM-SIM-TEST-C09C76',
    title: 'The split-out BRD scenes pass at the elan-sim door with the flow KPI pinned — removing the overlay turns all three red',
    engines: ['legacy', 'graph'],
    run: brdSplitScene(),
  },
];

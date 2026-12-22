// SCENE-TOOL-MISSING (12-22): LAND-REPAIR-45732 was green 5/5 on the HQ and red on 32 remote runs — the hosts have no `typst`.
// Through the real pack runner: a scene without its tool is unmeasured, naming the tool; a scene that has its tools stays red;
// one real red in the run keeps the whole run red; the desk re-queues only the unmeasured run.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isInfraOutcome } from '../../../kit/gate-desk/index.js';
import { e4Measured } from '../../../kit/gate-desk/live.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { onlyToolsMissing, TOOL_MISSING_EXIT } from '../scene-tools.js';
import type { SimWorldScenario } from '../types.js';

const ROWS = { DECLARED: '[sh, elanous-absent-tool]', THROWS: null, REPORTS: null, 'REAL-RED': '[sh]', TALKS: null, QUOTES: null } as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-TOOL-MISSING',
  title: 'A host without a tool the scene runs measured nothing; a real red stays red',
  async run(ctx) {
    const packRoot = join(ctx.universeRoot, 'worlds');
    mkdirSync(join(packRoot, 'expect'), { recursive: true });
    writeFileSync(join(packRoot, 'sim-world-tools.yaml'), `schema: 1\nworld: tools\nscenarios:\n${Object.entries(ROWS).map(([id, tools]) =>
      `  - id: ${id}\n    module: src/ux-sim/sim-world/scene-tools-fixtures.ts\n${tools ? `    tools: ${tools}\n` : ''}`).join('')}`);
    const expectFile = join(packRoot, 'expect.json');
    writeFileSync(expectFile, JSON.stringify({ schema: 1, entries: Object.fromEntries(Object.keys(ROWS).map(id => [`tools/${id}`, { expect: 'green', greenSince: '2026-12-22', reason: 'fixture' }])) }));
    let runs = 0;
    const run = async (only: readonly string[]) => {
      const rows = [];
      for (const id of only) {
        const ran = await runSimWorldPackInProcess({ world: 'tools', seed: ctx.seed, engine: 'graph', only: id, runDir: join(ctx.universeRoot, `run-${++runs}`), packRoot, expectFile, expectBaseFile: null });
        rows.push(...ran.rows.map(row => ({ scene: row.scenario, status: row.verdict === 'pass' ? 'pass' : 'fail', verdicts: { graph: row.verdict }, firstDiff: row.diffFirstLine })));
      }
      return { rows: Object.fromEntries(rows.map(row => [row.scene, `${row.verdicts.graph} ${row.firstDiff}`])), lacking: onlyToolsMissing(rows) };
    };
    const missing = await run(['DECLARED', 'THROWS', 'REPORTS']);
    const mixed = await run(['DECLARED', 'REAL-RED']);
    const red = await run(['REAL-RED', 'TALKS', 'QUOTES']);
    const e4 = (rc: number, out: string) => { const r = e4Measured({ rc }, out, 1); return `${r.why ?? r.rc} ${isInfraOutcome({ status: r.failed ? 'failed' : 'done', result: r })}`; };
    const tools = (world: string, id: string) => loadSimWorldPack(world, DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.find(row => row.id === id)?.tools;
    const lacks = 'infra-error tool missing: elanous-absent-tool';
    const actual = { missing, mixed, red, unmeasured: e4(TOOL_MISSING_EXIT, 'UNMEASURED x · tool missing: typst","skipped":[]'), failed: e4(1, 'tool missing: typst'),
      declared: [tools('graph', 'WEAVE-TEMPLATE-MD-OUTPUTS'), tools('desktop', 'WSL-DEV-TRIO')] };
    const expected = {
      missing: { rows: { DECLARED: lacks, THROWS: lacks, REPORTS: lacks }, lacking: 'elanous-absent-tool' },
      mixed: { rows: { DECLARED: lacks, 'REAL-RED': 'regression wrong total' }, lacking: null },
      red: { rows: { 'REAL-RED': 'regression wrong total', TALKS: 'regression sh: command not found', QUOTES: 'regression expected [] got ["spawn elanous-absent-tool ENOENT"]' }, lacking: null },
      unmeasured: 'infra tool missing: typst true', failed: '1 false', declared: [['typst'], ['pwsh']] };
    ctx.recorder.event('scene-tools', { actual });
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
  },
}];

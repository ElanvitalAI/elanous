// WIN-NATIVE-EDGES-1215 — the bundle cell's aggregate scene (contract C1 · U1 «desktop/WIN-NATIVE-EDGES-1215»).
//
// S: the 12-15 Windows native cells left 7 review edges (+ the -B plugin dispatch edge). #46700 · #46701 · #46715 landed one
//    scene per edge (desktop/WIN-NATIVE-EDGES-1215-<EDGE>) — but the cell's contract C1 and U1 name the aggregate ref
//    desktop/WIN-NATIVE-EDGES-1215, which no PR registered. The judge refused «계약 장면 미등록» forever: no receipt can pass an
//    unregistered scene.
// C: one aggregate scene, registered under the contract's literal ref, that runs every edge scene's REAL run (each drives the
//    shipped product code at the win32 seam) and judges the rows against an independent literal table.
// Q: does every edge row come back green with its own event, in the edge order the contract lists — and does a broken product
//    path turn the aggregate red, naming the edge?
// A: rows = [{ edge · scene · event · ok }] for E1..E8 · literal expected table below · each edge runs in its own universe
//    sub-folder (no cross-edge state) · a thrown assert in an edge is that edge's red row, never a silent skip.
//
// 세 얼굴: 관측 = events.jsonl «win-native-edges-1215.rows» (edge · scene · event · ok · reason) / 판단 근거 = the literal table ↔
//          observed rows (diff names the edge) / 수복과 인계 = a red row names its edge scene — run it alone
//          (`eln sim run desktop/<scene>`) and fix the product path it drives. No shadow mode.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldRecorder, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios as bundle } from './win-native-edges-1215-bundle.js';
import { simWorldScenarios as cli } from './win-native-edges-1215-cli.js';
import { simWorldScenarios as runners } from './win-native-edges-1215-runners.js';
import { simWorldScenarios as update } from './win-native-edges-1215-update.js';
import { simWorldScenarios as signin } from './win-native-edges-1215-signin.js';
import { simWorldScenarios as kit } from './win-native-edges-1215-kit.js';
import { simWorldScenarios as logon } from './win-native-edges-1215-logon.js';
import { simWorldScenarios as plugin } from './win-native-edges-1215-plugin.js';

interface Row { readonly edge: string; readonly scene: string; readonly event: string | null; readonly ok: boolean; readonly reason?: string }

// The literal expectation — independent of the edge modules (ids and event kinds typed out, not read back from them).
const EXPECTED: readonly Row[] = [
  { edge: 'E1', scene: 'WIN-NATIVE-EDGES-1215-BUNDLE', event: 'win-native-edges.bundle', ok: true },
  { edge: 'E2', scene: 'WIN-NATIVE-EDGES-1215-CLI', event: 'win-native-edges.cli', ok: true },
  { edge: 'E3', scene: 'WIN-NATIVE-EDGES-1215-RUNNERS', event: 'win-native-edges.runners', ok: true },
  { edge: 'E4', scene: 'WIN-NATIVE-EDGES-1215-UPDATE', event: 'windows.update', ok: true },
  { edge: 'E5', scene: 'WIN-NATIVE-EDGES-1215-SIGNIN', event: 'windows.signin', ok: true },
  { edge: 'E6', scene: 'WIN-NATIVE-EDGES-1215-KIT', event: 'windows.kit', ok: true },
  { edge: 'E7', scene: 'WIN-NATIVE-EDGES-1215-LOGON', event: 'windows.logon', ok: true },
  { edge: 'E8', scene: 'WIN-NATIVE-EDGES-1215-PLUGIN', event: 'windows.plugin', ok: true },
];

const EDGES: readonly (readonly [string, readonly SimWorldScenario[]])[] = [
  ['E1', bundle], ['E2', cli], ['E3', runners], ['E4', update], ['E5', signin], ['E6', kit], ['E7', logon], ['E8', plugin],
];

/** The kernel recorder, with the edge's event kinds observed on the way through (everything still lands in events.jsonl). */
function observing(recorder: SimWorldRecorder, seen: string[]): SimWorldRecorder {
  return new Proxy(recorder, {
    get(target, prop, receiver) {
      if (prop === 'event') return (kind: string, data?: Readonly<Record<string, unknown>>) => { seen.push(kind); target.event(kind, data); };
      const v = Reflect.get(target, prop, receiver) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

async function runEdge(ctx: SimWorldScenarioContext, edge: string, scenario: SimWorldScenario): Promise<Row> {
  const seen: string[] = [];
  const universeRoot = ctx.universeRoot ? join(ctx.universeRoot, 'edges', scenario.id) : ctx.universeRoot;
  if (universeRoot) mkdirSync(universeRoot, { recursive: true });
  try {
    const out = await scenario.run({ ...ctx, scenarioId: scenario.id, universeRoot, recorder: observing(ctx.recorder, seen) });
    return out.ok
      ? { edge, scene: scenario.id, event: seen.length === 1 ? seen[0]! : seen.join('+') || null, ok: true }
      : { edge, scene: scenario.id, event: seen.join('+') || null, ok: false, reason: out.reason ?? out.diff.split('\n')[0] };
  } catch (e) {
    return { edge, scene: scenario.id, event: seen.join('+') || null, ok: false, reason: String((e as Error)?.message ?? e).split('\n')[0]!.slice(0, 200) };
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-NATIVE-EDGES-1215',
  title: 'Windows native 12-15 review edges: every edge scene runs its real product path and matches the literal row table',
  async run(ctx) {
    const rows: Row[] = [];
    for (const [edge, scenarios] of EDGES) for (const scenario of scenarios) rows.push(await runEdge(ctx, edge, scenario));
    ctx.recorder.event('win-native-edges-1215.rows', { rows: rows.map(r => ({ ...r })) });
    const observed = JSON.stringify(rows, null, 1);
    const expected = JSON.stringify(EXPECTED, null, 1);
    if (observed === expected) return { ok: true };
    const red = rows.filter(r => !r.ok).map(r => `${r.edge} ${r.scene}`);
    return simWorldFailure(`expected:\n${expected}\nobserved:\n${observed}`,
      red.length ? `edge red: ${red.join(' · ')}` : 'edge rows differ from the literal table');
  },
}];

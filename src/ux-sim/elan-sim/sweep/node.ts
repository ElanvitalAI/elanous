// ELAN-SIM-FED-SWEEP — the Weave nodes of graphs/triggers/elan-sim-fed-sweep.yaml (one operation per node · LLM 0).
//   bun src/ux-sim/elan-sim/sweep/node.ts <scenes|live|tui|replay|directives|record>
// Each layer writes <stateRoot>/<ledger.dir>/run/<runId>/<layer>.json (runId = ELANOUS_GRAPH_RUN_ID) and prints one outcome JSON line for the graph runner
// (ok · skipped · fail). `record` folds the layer files of this sweep into the ledger, the cells and the one COS mail.
// Read only towards every Elan and pane: no key, no restart, no ledger of another Elan is written.
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { elanousStateRoot } from '../../../autopilot/state-paths.js';
import { loadSweepPolicy } from './policy.js';
import { ledgerPaths, readSweepState } from './findings.js';
import { actionlessOf, liaisonMapAt, pruneRuns, readLayers, recordSweep, runIdFromEnv, sweepLive, sweepReplay, sweepScenes, sweepTui, writeLayer, type LayerResult } from './sweep.js';
import { elsCli } from './tui.js';
import { liveBoard } from './board.js';
import { sweepDirectives } from './directives.js';

/** One folded mail through the mail door (eln msg post) — the CLI door keeps routing, dedupe and the ledger in one place. */
export function mailDoor(to: string, from: string, kind: string, body: string): boolean {
  const r = spawnElanousSync(['msg', 'post', '--from', from, '--to', to, '--kind', kind, '--intent', 'info', '--body-file', '-'], { input: body, encoding: 'utf8', timeout: 60_000 });
  return r.status === 0;
}

async function main(op: string): Promise<{ outcome: string; [k: string]: unknown }> {
  const p = loadSweepPolicy();
  const stateRoot = elanousStateRoot();
  const now = new Date();
  const prev = readSweepState(ledgerPaths(stateRoot, p).state);
  const runId = runIdFromEnv();
  const emit = (r: LayerResult) => { writeLayer(stateRoot, p, r, now, runId); return { outcome: r.status === 'skipped' ? 'skipped' : 'ok', status: r.status, runId, layer: r.layer, findings: r.findings.length, seen: r.seen, why: r.why }; };
  if (op === 'scenes') return emit(await sweepScenes(p));
  if (op === 'live') return emit(sweepLive(p, { stateRoot, map: liaisonMapAt(), prev, now }));
  if (op === 'tui') {
    const live = readLayers(stateRoot, p, now, 60, runId).find(l => l.layer === 'live');
    return emit(sweepTui(p, { port: elsCli(p.tui.readTimeoutMs), prev, actionless: live ? actionlessOf(live) : new Set(), now }));
  }
  if (op === 'replay') return emit(sweepReplay());
  if (op === 'directives') return emit(sweepDirectives(p, { stateRoot }));
  if (op === 'record') {
    const layers = readLayers(stateRoot, p, now, 60, runId);
    if (!layers.length) return { outcome: 'fail', why: `no layer file from run ${runId}` };
    pruneRuns(stateRoot, p, now, 48);
    const r = recordSweep(layers, p, { stateRoot, map: liaisonMapAt(), now, ports: { board: liveBoard(), mail: mailDoor } });
    return { outcome: 'ok', rows: r.rows.length, fresh: r.rows.filter(x => x.fresh).length, cells: r.cells.map(c => c.id), cellErrors: r.cellErrors, mailed: r.mailed };
  }
  return { outcome: 'fail', why: `unknown op ${op} (scenes|live|tui|replay|directives|record)` };
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await main(process.argv[2] ?? '')));
  } catch (e) {
    console.log(JSON.stringify({ outcome: 'error', why: (e instanceof Error ? e.message : String(e)).slice(0, 400) }));
  }
}

// ELAN-SIM-FED-SWEEP — `eln sim elan-sweep`: the patrol's layers in one process (same functions as the Weave nodes).
// rc 0 = ran (or --expect-clear key absent) · 1 = --expect-clear key present · 2 = infra.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { elanousStateRoot } from '../../../autopilot/state-paths.js';
import { layerOfShape, ledgerPaths, readRows, readSweepState, type FindingSource } from './findings.js';
import { loadSweepPolicy } from './policy.js';
import { actionlessOf, liaisonMapAt, recordSweep, sweepLive, sweepReplay, sweepScenes, sweepTui, type LayerResult } from './sweep.js';
import { elsCli, readTui } from './tui.js';

const LAYERS: readonly FindingSource[] = ['scene', 'live', 'tui', 'replay', 'directive'];

export async function runSweepCli(o: { only?: string; dryRun?: boolean; expectClear?: string; saveScreens?: string; json?: boolean }): Promise<number> {
  const p = loadSweepPolicy();
  const stateRoot = elanousStateRoot();
  const now = new Date();
  const only = o.only ? o.only.split(',').map(s => s.trim()) : [...LAYERS];
  const bad = only.filter(l => !LAYERS.includes(l as FindingSource));
  if (bad.length) throw new Error(`--only: unknown layer ${bad.join(',')} (${LAYERS.join(',')})`);
  const prev = readSweepState(ledgerPaths(stateRoot, p).state);
  const map = liaisonMapAt();
  const layers: LayerResult[] = [];
  if (only.includes('scene')) layers.push(await sweepScenes(p));
  let live: LayerResult | null = null;
  if (only.includes('live')) { live = sweepLive(p, { stateRoot, map, prev, now }); layers.push(live); }
  if (only.includes('tui')) {
    const port = elsCli(p.tui.readTimeoutMs);
    const reading = readTui(port, p, now);
    if (reading && o.saveScreens) {
      mkdirSync(o.saveScreens, { recursive: true });
      for (const s of reading.snaps) writeFileSync(join(o.saveScreens, `${s.pane}.txt`), `# elan: ${s.elan} · state: ${s.state} · kind: ${s.kind}\n${s.text}`);
    }
    layers.push(sweepTui(p, { reading, prev, actionless: live ? actionlessOf(live) : new Set(), now }));
  }
  if (only.includes('replay')) layers.push(sweepReplay());
  if (only.includes('directive')) layers.push((await import('./directives.js')).sweepDirectives(p, { stateRoot }));
  let board = null;
  if (!o.dryRun) board = (await import('./board.js')).liveBoard();
  else board = { has: () => false, add: () => {} };
  const mail = o.dryRun ? null : (await import('./node.js')).mailDoor;
  const r = recordSweep(layers, p, { stateRoot, map, now, ports: { board, mail }, dryRun: o.dryRun });
  if (o.json) console.log(JSON.stringify({ layers: layers.map(l => ({ layer: l.layer, status: l.status, why: l.why, seen: l.seen, findings: l.findings.length })), rows: r.rows, cells: r.cells, cellErrors: r.cellErrors, mailed: r.mailed }, null, 2));
  else {
    for (const l of layers) console.log(`층 ${l.layer}: ${l.status}${l.why ? ` (${l.why})` : ''} · 본 것 ${Object.entries(l.seen).map(([k, v]) => `${k} ${v}`).join(' · ')} · 발견 ${l.findings.length}`);
    for (const x of r.rows) console.log(`  ${x.severity.padEnd(6)} ${x.elan} · ${x.shape} · ${x.fresh ? '새' : `${x.seen}회`}${x.cell ? ` · 칸 ${x.cell}` : ''} — ${x.evidence.slice(0, 180)}`);
    for (const c of r.cells) console.log(`  칸${o.dryRun ? '(제안 · dry-run)' : ''} ${c.id} → ${c.owner}`);
    for (const e of r.cellErrors) console.log(`  칸 실패 ${e}`);
    console.log(o.dryRun ? '(dry-run — 원장·칸·우편 쓰지 않음)' : `원장 ${ledgerPaths(stateRoot, p).findings} · 우편 ${r.mailed ? `${p.mail.to} 1통` : '없음'} · 누적 행 ${readRows(ledgerPaths(stateRoot, p).findings).length}`);
  }
  if (o.expectClear) {
    // «clear» is only a proof when the layer that observes this shape ran and read everything (not skipped · not partial · not left out)
    const shape = o.expectClear.split('|')[1] ?? '';
    // a directive breach key names its directive (<owner>|directive-breach|<id>) — a key without the id would match nothing and «pass»
    if (shape === 'directive-breach' && o.expectClear.split('|').length !== 3) { console.error(`--expect-clear ${o.expectClear}: directive-breach 키는 <owner>|directive-breach|<지시 id> — 지시 id 없는 키는 증거가 아니다`); return 2; }
    const need = layerOfShape(shape);
    const l = layers.find(x => x.layer === need);
    if (!shape || !l || l.status !== 'ok') { console.error(`--expect-clear ${o.expectClear}: layer ${need} ${l ? `${l.status} (${l.why})` : 'not run (--only)'} — 미측정은 증거가 아니다`); return 2; }
    // the screen/ledger mismatch reads both: without a whole live reading the «행동 0» side was never measured
    if (shape === 'tui-mismatch' && live?.status !== 'ok') { console.error(`--expect-clear ${o.expectClear}: live ${live ? `${live.status} (${live.why})` : 'not run (--only)'} — 미측정은 증거가 아니다`); return 2; }
    return r.rows.some(x => x.key === o.expectClear) ? 1 : 0;
  }
  return 0;
}

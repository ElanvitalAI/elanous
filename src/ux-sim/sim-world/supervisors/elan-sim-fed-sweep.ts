// ELAN-SIM-FED-SWEEP — the contract's edges as one SimKit scene (GREEN-1213): E1 a shape that comes back on the next sweep folds
// (no new row key · seen+1 · its cell exactly once) · E2 a scene whose kind has no binder is counted «unsupported», never a finding.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cellIdOf, type CellBoard, type Finding } from '../../elan-sim/sweep/findings.js';
import { loadSweepPolicy, severityOf } from '../../elan-sim/sweep/policy.js';
import { recordSweep, sweepScenes, type LayerResult } from '../../elan-sim/sweep/sweep.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-FED-SWEEP',
  title: 'The federation sweep folds a repeated shape into one row and one cell, and counts binderless scenes as unsupported',
  async run(ctx) {
    const P = loadSweepPolicy();
    const now = new Date(Date.UTC(2026, 11, 12, 7) + ctx.seed * 60_000);
    const F = (elan: string, shape: string, subject = 's'): Finding => ({ elan, shape, subject, evidence: `${elan} ${shape}`, severity: severityOf(P, shape), source: 'live' });
    const layer = (findings: Finding[]): LayerResult => ({ layer: 'live', status: 'ok', why: null, findings, seen: { elans: 2 } });
    const cells: string[] = [];
    const board: CellBoard = { has: id => cells.includes(id), add: c => { cells.push(c.id); } };
    const mails: string[] = [];
    const ports = { board, mail: (to: string) => { mails.push(to); return true; } };
    const map = { actors: new Map([['TC', { up: 'OP' }]]) } as never;
    const fs = [F('TC', 'orphan-address'), F('TC', 'orphan-address', 'p2')];
    const state = join(ctx.universeRoot, 'sweep');
    const runs = [0, 1, 2].map(h => recordSweep([layer(fs)], P, { stateRoot: state, map, now: new Date(now.getTime() + h * 3_600_000), ports }));
    const keys = runs.map(r => r.rows.map(x => `${x.key}:${x.seen}`).join(','));
    const want = ['TC|orphan-address:1', 'TC|orphan-address:2', 'TC|orphan-address:3'];
    if (JSON.stringify(keys) !== JSON.stringify(want)) return { ok: false, diff: `E1 fold: rows ${JSON.stringify(keys)} want ${JSON.stringify(want)}` };
    const cellId = cellIdOf(P, { elan: 'TC', shape: 'orphan-address' });
    if (JSON.stringify(cells) !== JSON.stringify([cellId]) || runs[2]!.cells.length) return { ok: false, diff: `E1 cell once: ${JSON.stringify(cells)} · third sweep cells ${runs[2]!.cells.length}` };
    if (mails.length !== 2) return { ok: false, diff: `E1 mail: fresh sweep and cell sweep only, got ${mails.length}` };

    // E2: a scenes root holding one binderless-kind scene → unsupported 1 · findings 0 (the sweep's real scene layer, a temp root)
    const root = join(ctx.universeRoot, 'repo');
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    copyFileSync(join(REPO, 'graphs/policies/elan-sim.yaml'), join(root, 'graphs/policies/elan-sim.yaml'));
    mkdirSync(join(root, 'src/ux-sim/elan-sim/scenes/dsp'), { recursive: true });
    writeFileSync(join(root, 'src/ux-sim/elan-sim/scenes/dsp/DSP-PLAIN.yaml'),
      'schema: elan-sim-scene@1\nid: DSP-PLAIN\nagent: dsp\nstart: "2026-12-12T00:00:00Z"\nticks: [{}]\nexpect: [{ kind: acted }]\n');
    const scenes = await sweepScenes(P, root);
    const seen = scenes.seen as Record<string, number>;
    if (scenes.status !== 'ok' || seen.unsupported !== 1 || seen.pass !== 0 || scenes.findings.length) {
      return { ok: false, diff: `E2 unsupported: ${JSON.stringify({ status: scenes.status, seen, findings: scenes.findings.length })}` };
    }
    ctx.recorder.event('elan-sim.sweep.checked', { folded: keys, cells: cells.length, mails: mails.length, unsupported: seen.unsupported });
    return { ok: true };
  },
}];

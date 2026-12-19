// ORGAN-MEMBERS-FROM-LIAISON · ONE-LINE (대표 12-19 08:3x) — one liaison-map line (DSP up: TC → OP) moves dsp out of the TC organ into
// the OP organ, the OP organ view shows and counts it, and (r1 B) a view over this COPIED tree never touches the operator's default
// liaison snapshot: the default home is pinned to a scene dir (ELANOUS_LIAISON_SNAPSHOT_DIR) holding known sentinel bytes, and those
// bytes must be byte-identical after the run; the view writes its snapshot into ITS own state root only.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultSnapshotDir, liaisonSnapshotPath, repoLiaisonSource } from '../../../kit/elan-organ/liaison-members.js';
import { collectOrganView, loadOrganViewPolicy } from '../../../loop-agent/v3/organ-view.js';
import type { SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { copyTree, fail, moveDsp, residents } from './organ-members-scene-kit.js';

const fileState = (p: string): string => (existsSync(p) ? readFileSync(p, 'utf8') : '<absent>');

export function oneLine(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  // r1 B: a copied tree must never refresh the operator's (default) snapshot. The default home is pinned to a scene dir holding
  // known bytes (ELANOUS_LIAISON_SNAPSHOT_DIR) — after the run those bytes must be identical; the screen writes only its own root.
  const defaultDir = join(ctx.universeRoot, 'operator-default');
  const defaults = ['OP', 'TC'].map(o => liaisonSnapshotPath(defaultDir, o));
  for (const p of defaults) { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, `{"schema":1,"sentinel":"${p.endsWith('OP.json') ? 'op' : 'tc'}-operator-bytes"}\n`); }
  const defaultsBefore = defaults.map(fileState);
  const prevEnv = process.env.ELANOUS_LIAISON_SNAPSHOT_DIR;
  process.env.ELANOUS_LIAISON_SNAPSHOT_DIR = defaultDir;
  try { return oneLineRun(ctx, defaults, defaultsBefore, defaultDir); }
  finally { if (prevEnv === undefined) delete process.env.ELANOUS_LIAISON_SNAPSHOT_DIR; else process.env.ELANOUS_LIAISON_SNAPSHOT_DIR = prevEnv; }
}

function oneLineRun(ctx: SimWorldScenarioContext, defaults: string[], defaultsBefore: string[], defaultDir: string): SimWorldScenarioOutcome | null {
  if (defaultSnapshotDir() !== defaultDir) return fail('ONE-LINE: the pinned default snapshot home is in effect', defaultSnapshotDir());
  const root = copyTree(join(ctx.universeRoot, 'one-line'));
  moveDsp(root, 'OP');
  const src = repoLiaisonSource(root, null);
  const tc = residents(root, 'tc', src); const op = residents(root, 'op', src);
  ctx.recorder.event('one-line', { tc: tc.members, op: op.members, liaison: tc.o?.spec?.liaison, order: tc.o?.spec?.captain.order });
  if (tc.members.includes('dsp') || !op.members.includes('dsp')) return fail('ONE-LINE: dsp follows DSP up OP (TC loses · OP gains)', { tc: tc.members, op: op.members });
  if (!tc.o?.spec?.liaison?.unfilled.includes('supply') || tc.o.spec.captain.order.includes('supply')) return fail('ONE-LINE: the supply slot is unfilled and leaves the captain order', tc.o?.spec ?? tc.o?.errors);
  // the OP organ view (the screen) — DSP is a member chip and is counted
  const decl = loadOrganViewPolicy().find(d => d.id === 'op')!;
  const view = collectOrganView({ repo: root, stateRoot: join(ctx.universeRoot, 'one-line-state'), now: new Date('2026-12-19T00:00:00Z'), decl, unread: () => 0, timeZone: 'Asia/Seoul', git: () => null });
  const chip = view.members.find(m => m.ref === 'resident:dsp');
  if (!chip) return fail('ONE-LINE: the OP organ view shows the DSP member', view.members.map(m => m.ref));
  const before = collectOrganView({ repo: copyTree(join(ctx.universeRoot, 'before')), stateRoot: join(ctx.universeRoot, 'one-line-state'), now: new Date('2026-12-19T00:00:00Z'), decl, unread: () => 0, timeZone: 'Asia/Seoul', git: () => null });
  if (view.members.length !== before.members.length + 1) return fail('ONE-LINE: the OP member count grows by one', { before: before.members.length, after: view.members.length });
  const defaultsAfter = defaults.map(fileState);
  ctx.recorder.event('one-line-default-snapshot', { defaultDir, before: defaultsBefore, after: defaultsAfter });
  if (JSON.stringify(defaultsBefore) !== JSON.stringify(defaultsAfter)) return fail('ONE-LINE: the default (operator) snapshot bytes are unchanged by a copied tree', { before: defaultsBefore, after: defaultsAfter });
  const own = fileState(liaisonSnapshotPath(join(ctx.universeRoot, 'one-line-state'), 'OP'));
  if (own === '<absent>') return fail('ONE-LINE: the view keeps its snapshot in its own state root', own);
  return null;
}

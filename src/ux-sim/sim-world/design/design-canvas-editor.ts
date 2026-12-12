import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDesignBoard, serializeDesignBoard, type DesignBoard } from '../../../../apps/desktop/src/design/design-model.js';
import { createDesignStore, handleDesignBoardEvent } from '../../../../apps/desktop/src/design/design-store.js';
import {
  applyLayerStyleEdit,
  createLatestWinsSaver,
  findDesignLayer,
  parseLayerStyleInput,
  type LayerStyleEdit,
  type LayerStyleProp,
} from '../../../../apps/desktop/src/design/layer-style-edit.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

export const CELL = 'DESIGN-CANVAS-EDITOR-V0';

const TOKENS = ['--accent', '--accent-strong', '--surface', '--muted'] as const;

function syntheticBoard(seed: number): DesignBoard {
  return createDesignBoard({
    id: `canvas-sim-${seed}`,
    projectId: 'sim-project',
    title: 'Canvas sim',
    updatedAt: '2026-12-12T00:00:00.000Z',
    themeTokens: { '--accent': '#4579F2', '--accent-strong': '#2F5FD9', '--surface': '#FFFFFF', '--muted': '#F2F2F2' },
    frames: [{
      id: 'frame-1', title: 'Signup', stepId: null, device: 'mobile', width: 390, height: 844,
      layers: [{
        id: 'root', name: 'Signup', kind: 'container', tokenRefs: { fill: '--surface' },
        children: [
          { id: 'header', name: 'Header', kind: 'text', tokenRefs: {} },
          { id: 'cta', name: 'Button (primary)', kind: 'button', dataEl: 'signup.submit', tokenRefs: { fill: '--accent' } },
        ],
      }],
    }],
  });
}

function send(root: string, edit: LayerStyleEdit, boardId: string, updatedAt: string): DesignBoard {
  return handleDesignBoardEvent({
    type: 'design.board.flow.requested',
    projectRoot: root,
    now: updatedAt,
    mutation: { kind: 'edit-layer-style', boardId, frameId: 'frame-1', layerId: 'cta', edit },
  }).board;
}

/** C1 · U1 · E1 · last-edit-wins through the real store entry point (`design.board.flow.requested` · edit-layer-style). */
export async function runDesignCanvasEditorScene(ctx: Pick<SimWorldScenarioContext, 'seed' | 'random' | 'universeRoot' | 'recorder'>) {
  const root = join(ctx.universeRoot, 'project');
  const base = syntheticBoard(ctx.seed);
  const store = createDesignStore({ projectRoot: root, now: () => base.updatedAt });
  store.saveBoard(base);
  const fails: string[] = [];

  // C1 · U1 — panel text → parsed edit → store event → reopen from disk: same values.
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(ctx.random() * xs.length)]!;
  const token = pick(TOKENS.filter((t) => t !== '--accent'));
  const radius = Math.floor(ctx.random() * 40);
  const pv = Math.floor(ctx.random() * 32);
  const ph = Math.floor(ctx.random() * 48);
  const inputs: Array<[LayerStyleProp, string]> = [['fill', token], ['radius', String(radius)], ['padding', `${pv} · ${ph}`], ['font', 'Pretendard SemiBold 14']];
  let local = base;
  for (const [i, [prop, text]] of inputs.entries()) {
    const parsed = parseLayerStyleInput(local, prop, text);
    if (!parsed.ok) { fails.push(`C1 parse ${prop}: ${parsed.reason}`); continue; }
    const at = `2026-12-12T00:0${i + 1}:00.000Z`;
    const applied = applyLayerStyleEdit(local, 'frame-1', 'cta', parsed.value, at);
    if (!applied.ok) { fails.push(`C1 apply ${prop}: ${applied.reason}`); continue; }
    local = applied.value;
    send(root, parsed.value, base.id, at);
  }
  const reopened = createDesignStore({ projectRoot: root }).loadBoard(base.id, { requireDefinedRefs: true });
  const cta = reopened ? findDesignLayer(reopened.frames[0]!.layers, 'cta') : null;
  const sameAsLocal = reopened !== null && serializeDesignBoard(reopened) === serializeDesignBoard(local);
  if (!sameAsLocal) fails.push('C1 reopened board differs from the edited preview board');
  if (cta?.tokenRefs.fill !== token || cta?.style?.radius !== radius || cta?.style?.padding?.[0] !== pv || cta?.style?.padding?.[1] !== ph) {
    fails.push(`C1 reopened values ${JSON.stringify(cta)}`);
  }

  // E1 — bad values are refused with a one-line reason and write nothing.
  const path = store.boardPath(base.id);
  const before = readFileSync(path, 'utf8');
  const badInputs: Array<[LayerStyleProp, string, boolean]> = [['padding', `-${1 + Math.floor(ctx.random() * 9)} · 8`, false], ['fill', 'blue', true], ['fill', '--not-in-theme', false]];
  let refusedPanel = 0;
  for (const [prop, text, explicitHex] of badInputs) {
    const r = parseLayerStyleInput(local, prop, text, { explicitHex });
    if (!r.ok && r.reason.length > 0 && !r.reason.includes('\n')) refusedPanel += 1;
  }
  let refusedStore = 0;
  for (const edit of [{ prop: 'padding', value: [-4, 8] }, { prop: 'fill', hex: 'nothex' }, { prop: 'fill', token: '--not-in-theme' }] as const) {
    try { send(root, edit, base.id, '2026-12-12T00:09:00.000Z'); } catch (e) {
      if (/refused/u.test(e instanceof Error ? e.message : String(e))) refusedStore += 1;
    }
  }
  const unchanged = readFileSync(path, 'utf8') === before;
  if (refusedPanel !== 3 || refusedStore !== 3 || !unchanged) fails.push(`E1 refusedPanel=${refusedPanel} refusedStore=${refusedStore} unchanged=${unchanged}`);

  // Last edit wins — two quick edits, the first save answers late; the store and the editor end on the last edit.
  const accepted: DesignBoard[] = [];
  const gates: Array<() => void> = [];
  const saver = createLatestWinsSaver<DesignBoard>(
    (b) => new Promise<DesignBoard>((resolve) => { const saved = store.saveBoard(b); gates.push(() => resolve(saved)); }),
    { onAccepted: (b) => accepted.push(b) },
  );
  const first = applyLayerStyleEdit(local, 'frame-1', 'cta', { prop: 'radius', value: 7 }, '2026-12-12T00:10:00.000Z');
  const second = first.ok ? applyLayerStyleEdit(first.value, 'frame-1', 'cta', { prop: 'radius', value: 999 }, '2026-12-12T00:10:01.000Z') : first;
  if (first.ok && second.ok) {
    saver.noteEdit(); saver.request(first.value);
    saver.noteEdit(); saver.request(second.value);
    const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
    await flush();
    gates.shift()?.(); // late answer for the first edit
    await flush();
    gates.shift()?.();
    await flush();
  }
  const finalDisk = createDesignStore({ projectRoot: root }).loadBoard(base.id);
  const diskRadius = finalDisk ? findDesignLayer(finalDisk.frames[0]!.layers, 'cta')?.style?.radius : undefined;
  const acceptedRadius = accepted.map((b) => findDesignLayer(b.frames[0]!.layers, 'cta')?.style?.radius);
  if (diskRadius !== 999 || acceptedRadius.length !== 1 || acceptedRadius[0] !== 999) {
    fails.push(`last-edit-wins disk=${String(diskRadius)} accepted=${JSON.stringify(acceptedRadius)}`);
  }

  ctx.recorder.event('design.canvas-editor', {
    cell: CELL, seed: ctx.seed, token, radius, padding: [pv, ph], refusedPanel, refusedStore, unchanged, diskRadius: diskRadius ?? null, fails: fails.length,
  });
  return fails.length === 0
    ? { ok: true as const }
    : { ok: false as const, reason: 'canvas editor edit did not round-trip through the design store', diff: fails.join(' | ') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-CANVAS-EDITOR-V0',
  title: 'ED2 canvas editor: layer property edit → store → reopen same · bad values refused · last edit wins',
  run: (ctx) => runDesignCanvasEditorScene(ctx),
}];

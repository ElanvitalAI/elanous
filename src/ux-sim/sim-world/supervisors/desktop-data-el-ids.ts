// DESKTOP-DATA-EL-IDS-1·2·3 — supervisors world: the desktop data-el lint (ELANOUS-DESIGN §12b ①) and the board
// save gate that enforces it, driven through the real exported functions with seeded boards.
//
//   C1  DESKTOP-DATA-EL-IDS           lintDataElBoard reports every missing and duplicated data-el on a seeded desktop
//                                     board and passes the same board once every id is present and unique.
//   E1  DESKTOP-DATA-EL-IDS-EDGE      inputs outside the rule (web/mobile frames, non-interactive layers, empty board)
//                                     give the same result as main: no violation.
//   U1  DESKTOP-DATA-EL-IDS-UNIVERSE  a synthetic design.board.flow.requested event into the real store entry point
//                                     (temp project in this run's universe) is refused with the lint reason and writes
//                                     nothing; the named board is saved and reloads with its ids.
//
// The expected violations are computed from how the scene built the board (which ids it dropped or copied) — never by
// calling the lint a second time.
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { lintDataElBoard } from '../../../../apps/desktop/src/design/data-el-lint.js';
import {
  addLinkedStepAndFrame,
  createDesignBoard,
  DESIGN_DEVICE_SPECS,
  type DesignBoard,
  type DesignDevice,
  type DesignLayer,
} from '../../../../apps/desktop/src/design/design-model.js';
import { createDesignStore, handleDesignBoardEvent } from '../../../../apps/desktop/src/design/design-store.js';
import type { SimWorldScenario } from '../types.js';

const INTERACTIVE = ['button', 'input', 'component'] as const;

interface SeededBoard {
  readonly board: DesignBoard;
  /** Paths the lint must report as missing / duplicate, derived from construction. */
  readonly expectMissing: readonly string[];
  readonly expectDuplicate: readonly string[];
}

/**
 * A desktop board of 2–5 regions (container) each holding 1–3 interactive children and one text caption.
 * `drop` / `copy` pick, by seed, which interactive or region layers lose their id or reuse an earlier one.
 */
function seededBoard(random: () => number, opts: { device?: DesignDevice; drop?: boolean; copy?: boolean } = {}): SeededBoard {
  const device = opts.device ?? 'desktop';
  const pick = (n: number) => Math.floor(random() * n);
  const regions = 2 + pick(4);
  const layers: DesignLayer[] = [];
  const named: { path: string; dataEl: string }[] = [];
  const expectMissing: string[] = [];
  const expectDuplicate: string[] = [];
  const firstSeen: string[] = [];
  for (let r = 0; r < regions; r++) {
    const regionPath = `frames[layout].layers[${r}]`;
    const children: DesignLayer[] = [];
    const childCount = 1 + pick(3);
    for (let c = 0; c < childCount; c++) {
      const kind = INTERACTIVE[pick(INTERACTIVE.length)]!;
      const dataEl = `design.region${r}.${kind}${c}`;
      children.push({ id: `l-${r}-${c}`, kind, name: `${kind} ${c}`, tokenRefs: {}, dataEl });
      named.push({ path: `${regionPath}.children.layers[${c}]`, dataEl });
    }
    children.push({ id: `l-${r}-caption`, kind: 'text', name: 'Caption', tokenRefs: {} });
    const regionId = `design.region${r}`;
    layers.push({ id: `l-${r}`, kind: 'container', name: `Region ${r}`, tokenRefs: {}, dataEl: regionId, children });
    named.push({ path: regionPath, dataEl: regionId });
  }
  // Paths in visit order (region first, then its children) — the order the lint walks.
  const order = named.map((n) => n.path).sort(byVisitOrder);
  const byPath = new Map(named.map((n) => [n.path, n] as const));
  const at = (path: string): DesignLayer => {
    const m = /^frames\[layout\]\.layers\[(\d+)\](?:\.children\.layers\[(\d+)\])?$/.exec(path)!;
    const region = layers[Number(m[1])]!;
    return m[2] === undefined ? region : region.children![Number(m[2])]!;
  };
  const mutable = (layer: DesignLayer) => layer as { dataEl?: string };
  const dropPath = opts.drop ? order[pick(order.length)]! : undefined;
  let copyPath: string | undefined;
  if (opts.copy) {
    // A copy target needs at least one earlier layer that still has its own id to copy from.
    const candidates = order.filter((p) => p !== dropPath && order.slice(0, order.indexOf(p)).some((q) => q !== dropPath));
    copyPath = candidates[pick(candidates.length)];
  }
  if (dropPath) delete mutable(at(dropPath)).dataEl;
  if (copyPath) {
    const earlier = order.slice(0, order.indexOf(copyPath)).filter((p) => p !== dropPath);
    const source = earlier[pick(earlier.length)]!;
    mutable(at(copyPath)).dataEl = byPath.get(source)!.dataEl;
  }
  // Every layer the scene names is a desktop region or an interactive layer, so a dropped id is always missing.
  if (dropPath) expectMissing.push(dropPath);
  for (const path of order) {
    const el = at(path).dataEl;
    if (el === undefined) continue;
    if (firstSeen.includes(el)) expectDuplicate.push(path);
    else firstSeen.push(el);
  }
  const base = createDesignBoard({
    id: 'desktop-layout', projectId: 'design', title: 'Layout', activeDevice: device,
    themeTokens: {}, components: {}, updatedAt: '2026-12-12T00:00:00.000Z',
  });
  const { width, height } = DESIGN_DEVICE_SPECS[device];
  const board = addLinkedStepAndFrame(base, {
    step: { id: 'home', title: 'Home', kind: 'screen', nextStepIds: [] },
    frame: { id: 'layout', title: 'Layout', device, width, height, layers },
  });
  return { board, expectMissing, expectDuplicate };
}

function byVisitOrder(a: string, b: string): number {
  const key = (p: string) => [...p.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
  const [ka, kb] = [key(a), key(b)];
  for (let i = 0; i < Math.max(ka.length, kb.length); i++) {
    const [x, y] = [ka[i] ?? -1, kb[i] ?? -1];
    if (x !== y) return x - y;
  }
  return 0;
}

function report(board: DesignBoard) {
  const v = lintDataElBoard(board);
  return {
    missing: v.filter((x) => x.kind === 'missing').map((x) => x.path),
    duplicate: v.filter((x) => x.kind === 'duplicate').map((x) => x.path),
  };
}

function mismatch(expected: unknown, actual: unknown, reason: string) {
  return { ok: false as const, diff: JSON.stringify({ expected, actual }), reason };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESKTOP-DATA-EL-IDS-SUPERVISORS',
    title: 'data-el lint reports seeded missing and duplicate ids on a desktop board and passes it once fixed',
    async run({ random, recorder }) {
      const rounds = 8;
      const observed: unknown[] = [];
      for (let i = 0; i < rounds; i++) {
        const drop = random() < 0.7;
        const copy = !drop || random() < 0.6;
        const broken = seededBoard(random, { drop, copy });
        const got = report(broken.board);
        const want = { missing: broken.expectMissing, duplicate: broken.expectDuplicate };
        observed.push({ round: i, want, got });
        if (!isDeepStrictEqual(got, want)) return mismatch(want, got, 'lint-mismatch');
        if (got.missing.length + got.duplicate.length === 0) return mismatch('≥1 violation', got, 'seed-built-no-violation');
      }
      // The same shape with every id present and unique passes (valid input preserved, nothing reported).
      for (let i = 0; i < 4; i++) {
        const clean = seededBoard(random);
        const got = report(clean.board);
        if (got.missing.length || got.duplicate.length) return mismatch({ missing: [], duplicate: [] }, got, 'valid-board-flagged');
      }
      // Blank id on a desktop region counts as missing (a whitespace id is not a stable id).
      const blank = seededBoard(random);
      (blank.board.frames[0]!.layers[0] as { dataEl?: string }).dataEl = '  ';
      const blankGot = report(blank.board);
      if (!isDeepStrictEqual(blankGot.missing, ['frames[layout].layers[0]'])) return mismatch(['frames[layout].layers[0]'], blankGot, 'blank-id-not-missing');
      recorder.event('desktop.data-el-lint.rounds', { rounds, observed });
      return { ok: true };
    },
  },
  {
    id: 'DESKTOP-DATA-EL-IDS-EDGE',
    title: 'Inputs outside the desktop rule give the same result as main: no violation',
    async run({ random, recorder }) {
      const results: Record<string, unknown> = {};
      for (const device of ['web', 'mobile'] as const) {
        // Regions without ids on non-desktop frames are allowed (only interactive layers need ids off desktop).
        const built = seededBoard(random, { device });
        for (const region of built.board.frames[0]!.layers) delete (region as { dataEl?: string }).dataEl;
        results[device] = report(built.board);
      }
      // Text captions never need an id, on any device — the seeded boards always carry unnamed captions.
      const desktop = seededBoard(random);
      results.desktopCaptionsOnly = report(desktop.board);
      results.emptyBoard = report(createDesignBoard({
        id: 'empty', projectId: 'design', title: 'Empty', activeDevice: 'desktop',
        themeTokens: {}, components: {}, updatedAt: '2026-12-12T00:00:00.000Z',
      }));
      const none = { missing: [], duplicate: [] };
      const expected = { web: none, mobile: none, desktopCaptionsOnly: none, emptyBoard: none };
      recorder.event('desktop.data-el-lint.edges', results);
      return isDeepStrictEqual(results, expected) ? { ok: true } : mismatch(expected, results, 'edge-input-flagged');
    },
  },
  {
    id: 'DESKTOP-DATA-EL-IDS-UNIVERSE',
    title: 'Synthetic board event into the real store refuses a desktop board without ids and saves the named one',
    async run({ random, recorder, universeRoot }) {
      const projectRoot = join(universeRoot, 'project');
      mkdirSync(projectRoot, { recursive: true });
      const boardFile = join(projectRoot, '.elanous', 'design', 'boards', 'desktop-layout.json');
      const submit = (board: DesignBoard) => handleDesignBoardEvent({
        type: 'design.board.flow.requested', board, projectRoot, now: board.updatedAt,
      });
      const listFiles = () => (readdirSync(projectRoot, { recursive: true }) as string[]).map(String).sort();
      const before = listFiles();
      const broken = seededBoard(random, { drop: true, copy: true });
      let refusal = '';
      try { submit(broken.board); } catch (err) { refusal = err instanceof Error ? err.message : String(err); }
      const reasons = [
        ...broken.expectMissing.map((p) => `${p}: layer (kind=`),
        ...broken.expectDuplicate.map((p) => `${p}: duplicate data-el`),
      ];
      const refusedWithReason = refusal.startsWith('cannot save desktop design board desktop-layout:')
        && reasons.every((r) => refusal.includes(r));
      // Nothing at all may appear in the project (no board file, no temp file, no directory) after a refusal.
      const nothingWritten = isDeepStrictEqual(listFiles(), before)
        && !existsSync(boardFile) && createDesignStore({ projectRoot }).loadBoard('desktop-layout') === null;

      const named = seededBoard(random);
      const saved = submit(named.board);
      const reloaded = createDesignStore({ projectRoot }).loadBoard('desktop-layout');
      const ids = (b: DesignBoard | null) => b?.frames[0]?.layers.flatMap((l) => [l.dataEl, ...(l.children ?? []).map((c) => c.dataEl)]) ?? [];
      const observations = {
        refusedWithReason,
        nothingWritten,
        savedOk: saved.ok,
        reloadedIds: isDeepStrictEqual(ids(reloaded), ids(named.board)),
      };
      recorder.event('desktop.data-el-save', { ...observations, refusal });
      const expected = { refusedWithReason: true, nothingWritten: true, savedOk: true, reloadedIds: true };
      return isDeepStrictEqual(observations, expected) ? { ok: true } : mismatch(expected, { ...observations, refusal }, 'store-gate-mismatch');
    },
  },
];

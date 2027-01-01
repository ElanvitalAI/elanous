import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, writeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import policy from '../../../design/design-history-policy.json';
import { createDesignBoard, DESIGN_DEVICE_SPECS, type DesignBoard, type DesignLayer } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import type { SimWorldScenario } from '../types.js';

const MB = 1 << 20;
const PNG = 'data:image/png;base64,iVBORw0KGgo';
const NOW = '2026-12-29T00:00:00.000Z';

/** A board of about 12 MB: twelve screens with a picture of about 1 MB each and sixty layers. */
export function heavyBoard(id: string): DesignBoard {
  return createDesignBoard({ id, projectId: 'shop', title: 'step 0', updatedAt: NOW,
    frames: Array.from({ length: 12 }, (_, f) => ({ ...DESIGN_DEVICE_SPECS.web, id: `f${f}`, title: `Screen ${f}`, stepId: null, layers: [
      { id: `f${f}-photo`, name: 'Photo', kind: 'image' as const, tokenRefs: {}, imageSrc: `${PNG}A${randomBytes(MB * 3 / 4).toString('base64')}` },
      ...Array.from({ length: 60 }, (_, l): DesignLayer => ({ id: `f${f}-l${l}`, name: `Layer ${l}`, kind: 'text', tokenRefs: {}, text: `줄 ${l} "인용"\n다음 줄` })),
    ] })) });
}
/** One press of a person: a word on one screen changes. */
export const pressed = (board: DesignBoard, n: number): DesignBoard => ({ ...board, title: `step ${n}`,
  frames: board.frames.map((frame, f) => f !== n % 12 ? frame : { ...frame, layers: frame.layers.map((layer, l) => l === 1 + n % 60 ? { ...layer, text: `press ${n}` } : layer) }) });

/** The file as versions up to 0.4.31 wrote it: every step a whole board, written piece by piece because it can be larger than a text can be. */
export function writeOldFile(path: string, boards: readonly (() => DesignBoard)[], now: DesignBoard): number {
  const fd = openSync(path, 'w'), deeper = (value: unknown) => JSON.stringify(value, null, 2).replaceAll('\n', '\n      ');
  try {
    writeSync(fd, `${JSON.stringify(now, null, 2).slice(0, -2)},\n  "history": {\n    "undo": [`);
    boards.forEach((board, i) => writeSync(fd, `${i ? ',' : ''}\n      ${deeper(board())}`));
    writeSync(fd, '\n    ],\n    "redo": []\n  }\n}\n');
  } finally { closeSync(fd); }
  return statSync(path).size;
}
const folderBytes = (dir: string): number => (existsSync(dir) ? readdirSync(dir) : []).reduce((sum, name) => sum + statSync(join(dir, name)).size, 0);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-UNDO-BOUNDED',
  title: 'A board with pictures is changed a hundred times: its file and its past stay small, undo is right, and an old over-size file is opened and made small',
  async run(ctx) {
    const failures: string[] = [], seen: Record<string, number> = {};
    const check = (label: string, ok: boolean) => { if (!ok) failures.push(label); };
    const root = join(ctx.universeRoot, 'shop'), past = join(root, '.elanous', 'design', 'history');
    const store = () => createDesignStore({ projectRoot: root }); // a new one each time, as after a restart
    const undo = (id: string) => store().applyFlowEvent({ type: 'design.board.flow.requested', mutation: { kind: 'undo', boardId: id } }).board;
    const redo = (id: string) => store().applyFlowEvent({ type: 'design.board.flow.requested', mutation: { kind: 'redo', boardId: id } }).board;

    const boards = [heavyBoard('long')];
    store().saveBoard(boards[0]!);
    const alone = statSync(store().boardPath('long')).size, begin = performance.now();
    for (let n = 1; n <= 100; n++) { boards.push(pressed(boards[n - 1]!, n)); store().saveBoard(boards[n]!); }
    seen.writeMs = Math.round((performance.now() - begin) / 100);
    seen.boardBytes = alone;
    seen.fileBytes = statSync(store().boardPath('long')).size;
    seen.pastBytes = folderBytes(join(past, 'long'));
    check('the file is the board and the names of its steps', alone > 11 * MB && seen.fileBytes < alone + 64 * 1024);
    check('the past is within its limit, and pictures lie in it once', seen.pastBytes < alone + 8 * MB && seen.pastBytes <= policy.maxBytes);
    const file = JSON.parse(readFileSync(store().boardPath('long'), 'utf8')) as { history: { undo: unknown[]; redo: unknown[] } };
    check('the newest hundred steps are kept', file.history.undo.length === Math.min(100, policy.maxSteps) && file.history.redo.length === 0);
    for (const n of [99, 98, 97]) check(`undo gives step ${n}`, isDeepStrictEqual(undo('long'), boards[n]));
    check('redo gives step 98', isDeepStrictEqual(redo('long'), boards[98]));
    boards.length = 0;

    mkdirSync(store().boardsDir, { recursive: true });
    const old = [heavyBoard('old')];
    for (let n = 1; n <= 24; n++) old.push(pressed(old[n - 1]!, n));
    seen.oldBytes = writeOldFile(store().boardPath('old'), old.slice(0, 24).map(board => () => board), old[24]!);
    Bun.gc(true);
    const before = process.memoryUsage().rss;
    check('the old file opens with its board whole', isDeepStrictEqual(store().loadBoard('old'), old[24]));
    seen.openTook = Math.max(0, process.memoryUsage().rss - before);
    check('opening costs about the board, not its past', seen.oldBytes > 250 * MB && seen.openTook < seen.oldBytes / 2);
    check('looking changes nothing', statSync(store().boardPath('old')).size === seen.oldBytes);
    check('the first press in an old file may be undo', isDeepStrictEqual(undo('old'), old[23]));
    seen.oldAfter = statSync(store().boardPath('old')).size;
    check('that write made it small', seen.oldAfter < alone + 64 * 1024 && folderBytes(join(past, 'old')) < alone + 8 * MB);
    check('its older steps are there', isDeepStrictEqual(undo('old'), old[22]) && isDeepStrictEqual(redo('old'), old[23]) && isDeepStrictEqual(redo('old'), old[24]));

    ctx.recorder.event('design.undo-bounded', { ...seen, failures });
    return failures.length ? { ok: false, reason: failures.join(' | '), diff: JSON.stringify(seen) } : { ok: true };
  },
}];

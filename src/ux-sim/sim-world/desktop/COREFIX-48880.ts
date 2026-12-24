import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readCouncilRows, type CouncilRow } from '../../../council-room/ledger.js';
import { buildRoomView, writeMinutesFile } from '../../../council-room/view.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const row: CouncilRow = { speaker: 'TC', at: '2026-12-16T21:10:00Z', metrics: [], prescription: 'first meeting', owner: 'TC', stage: 'land' };
const options = { mode: 'replay', dimension: '2d', surface: 'desktop' } as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48880', title: 'Council ledger, room and minutes preserve errors, unknowns and meetings',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'corefix-48880');
    mkdirSync(root, { recursive: true });
    const failures: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    // Each contract row measures the real exported ledger → view → minutes path independently.
    for (const part of ['C1', 'E1', 'U1']) {
      const dir = join(root, part); mkdirSync(dir, { recursive: true });
      let error = 'none';
      try { readCouncilRows(dir); } catch (e) { error = (e as NodeJS.ErrnoException).code ?? 'error'; }
      check(`${part}/read-error`, 'EISDIR', error);
      check(`${part}/missing-file`, [], readCouncilRows(join(dir, 'missing')));
      for (const [name, speaker] of [['missing', undefined], ['number', 7]] as const) {
        const path = join(dir, `${name}.jsonl`);
        writeFileSync(path, `${JSON.stringify({ ...row, speaker })}\n${JSON.stringify(row)}\n`);
        const view = buildRoomView(readCouncilRows(path), options);
        check(`${part}/speaker-${name}`, ['empty', '회의 없음', 0], [view.status, view.label, view.turns.length]);
      }
      const path = join(dir, 'valid.jsonl'); writeFileSync(path, `${JSON.stringify(row)}\n`);
      const rows = readCouncilRows(path);
      const view = buildRoomView(rows, options);
      check(`${part}/valid`, ['meeting', 'TC'], [view.status, view.turns[0]?.speaker]);
      check(`${part}/unknown-red`, 'unknown', view.turns[0]?.point === undefined ? 'unknown' : view.turns[0]?.point);
      check(`${part}/known-red`, 'land', buildRoomView(rows, { ...options, redCells: ['land'] }).turns[0]?.point);
      check(`${part}/known-not-red`, null, buildRoomView(rows, { ...options, redCells: [] }).turns[0]?.point);
      const minutes = join(dir, 'minutes');
      const first = writeMinutesFile(minutes, view)!;
      const before = readFileSync(first, 'utf8');
      const secondView = buildRoomView([{ ...row, prescription: 'second meeting' }], options);
      let second = '';
      try { second = writeMinutesFile(minutes, secondView) ?? ''; } catch (e) { second = `error:${(e as NodeJS.ErrnoException).code}`; }
      check(`${part}/minutes-first-preserved`, before, readFileSync(first, 'utf8'));
      check(`${part}/minutes-second-preserved`, true, !!second && !second.startsWith('error:') && second !== first && readFileSync(second, 'utf8').includes('second meeting'));
    }
    return failures.length ? simWorldFailure(failures.join('\u2028'), 'council room repair failed') : { ok: true };
  },
}];

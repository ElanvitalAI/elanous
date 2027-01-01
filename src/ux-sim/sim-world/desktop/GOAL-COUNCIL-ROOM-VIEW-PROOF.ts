// SCENE-AUTHOR-0C24FF38A94400C1C7F2DC5F — COUNCIL-ROOM-VIEW: ledger-backed speakers, readable minutes, ordered bubbles and red-cell pointing
// for the desktop/PWA 2D and 3D rooms (one view@1), replay and live, with redaction and an honest empty room.
// Review of landed #47961 @3233317f (apps/pwa/src/lib/rooms-view.ts `councilRoomView`): the same rules — ledger order, redacted speech shared by
// bubbles and minutes, empty status for an empty ledger or a speaker nobody can name — now live in src/council-room (ledger · view@1 · redact · adapters).
// The scene writes the supplied 12-16 meeting rows into its isolated ledger, enters the shipped ledger-backed projection
// (`readCouncilRows` → `buildRoomViewFromLedger` → `writeMinutesFile`) and compares the observed result with literals. The disabling
// mutation (a room that ignores the ledger, a room that skips the redactor, a room that re-sorts or invents a meeting) is run through the SAME checks and must fail them.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkRoomAdapter } from '../../../council-room/adapter-contract.js';
import { appendCouncilRow, readCouncilRows, type CouncilRow } from '../../../council-room/ledger.js';
import { buildRoomView, buildRoomViewFromLedger, writeMinutesFile, type RoomOptions, type RoomView } from '../../../council-room/view.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Build = (rows: readonly CouncilRow[], options: RoomOptions) => RoomView;

/** The desktop/PWA scene enters through the shipped ledger projection, not a pre-shaped answer. */
const shippedBuild = (ledgerPath: string): Build => {
  let projection = 0;
  return (rows, options) => {
    // Each live prefix and mutation gets its own ledger file, then enters the same shipped reader.
    // The first full projection deliberately reads the ledger written by the scenario above.
    const path = projection++ === 0 && JSON.stringify(rows) === JSON.stringify(readCouncilRows(ledgerPath))
      ? ledgerPath : `${ledgerPath}.projection-${projection}`;
    if (path !== ledgerPath) for (const row of rows) appendCouncilRow(path, row);
    return buildRoomViewFromLedger(path, options);
  };
};

const NIGHT: readonly CouncilRow[] = [
  { speaker: 'DSP', at: '2026-12-16T21:10:00Z', metrics: [{ name: 'queue', value: 7 }], prescription: 'refill the supply pool', owner: 'SUP', stage: 'supply' },
  { speaker: 'TC', at: '2026-12-16T21:11:00Z', metrics: [{ name: 'wait', value: 42, unit: 'm' }],
    prescription: 'review the stuck PR for Globex Ltd using OPENROUTER_API_KEY=sk9fG3hJ2kL8mN1p', owner: 'TC', stage: 'land' },
];
const MINUTES = [
  'DSP: queue 7 — refill the supply pool. SUP, this one is yours (2026-12-16T21:10:00Z).',
  'TC: wait 42m — review the stuck PR for [customer] using OPENROUTER_API_KEY=***. TC, this one is yours (2026-12-16T21:11:00Z).',
];
const SEATS = { '2d': [[0, 0], [1, 0]], '3d': [[1, 0, 0], [-1, 0, 0]] };
const base = { redCells: ['land'], customers: ['Globex Ltd'] };

/** Every done-when line against one implementation. Returns the lines that do not hold (empty = all hold). */
function problems(build: Build, minutesDir: string, ledgerPath: string): string[] {
  const out: string[] = [];
  const bad = (why: string) => out.push(why);
  const rows = readCouncilRows(ledgerPath);
  if (JSON.stringify(rows) !== JSON.stringify(NIGHT)) bad('ledger rows did not round-trip speaker · metrics · prescription · owner · time');

  for (const surface of ['desktop', 'pwa'] as const) for (const dimension of ['2d', '3d'] as const) for (const mode of ['replay', 'live'] as const) {
    const where = `${surface}/${dimension}/${mode}`;
    const view = build(rows, { ...base, surface, dimension, mode });
    if (view.contract !== 'view@1' || view.status !== 'meeting' || view.label !== '') bad(`${where}: not a view@1 meeting`);
    if (view.surface !== surface || view.dimension !== dimension || view.mode !== mode) bad(`${where}: surface/dimension/mode not carried`);
    if (view.turns.map(t => t.speaker).join() !== 'DSP,TC' || view.turns.map(t => t.order).join() !== '1,2') bad(`${where}: speech order`);
    if (JSON.stringify(view.minutes) !== JSON.stringify(MINUTES)) bad(`${where}: minutes are not the redacted dialogue of the rows`);
    if (JSON.stringify(view.turns.map(t => t.bubble)) !== JSON.stringify(MINUTES)) bad(`${where}: bubbles differ from the minutes`);
    if (JSON.stringify(view.turns.map(t => t.point)) !== JSON.stringify([null, 'land'])) bad(`${where}: red-cell pointing`);
    if (JSON.stringify(view.seats.map(s => s.position)) !== JSON.stringify(SEATS[dimension])) bad(`${where}: seats`);
    const text = JSON.stringify(view);
    if (/sk9fG3hJ2kL8mN1p|Globex/.test(text)) bad(`${where}: secret or customer name leaked`);
  }

  // live session: the ledger grows while the meeting runs; the room only ever shows a prefix of it, in the same order.
  const live1 = build(rows.slice(0, 1), { ...base, surface: 'pwa', dimension: '3d', mode: 'live' });
  const live2 = build(rows, { ...base, surface: 'pwa', dimension: '3d', mode: 'live' });
  if (JSON.stringify(live1.minutes) !== JSON.stringify(MINUTES.slice(0, 1)) || JSON.stringify(live2.minutes.slice(0, 1)) !== JSON.stringify(live1.minutes))
    bad('live: the room is not a growing prefix of the ledger');

  // recorded incident replay produces a real minutes file (no shadow mode: the file is read back from disk).
  const file = writeMinutesFile(minutesDir, build(rows, { ...base, surface: 'desktop', dimension: '2d', mode: 'replay' }));
  const expected = `# Council minutes\n\n1. ${MINUTES[0]}\n2. ${MINUTES[1]}\n`;
  if (!file || !existsSync(file) || readFileSync(file, 'utf8') !== expected) bad('replay: minutes file missing or not the readable minutes');
  else if (!file.endsWith('council-minutes-20261216T211000Z.md')) bad('replay: minutes file name');

  // empty ledger or unknown speaker: an empty room that says 회의 없음 and invents nothing.
  const unknown = [{ ...NIGHT[0]!, speaker: ' ' }, NIGHT[1]!];
  for (const [name, input] of [['empty ledger', []], ['unknown speaker', unknown]] as const) {
    const v = build(input, { ...base, surface: 'desktop', dimension: '3d', mode: 'live' });
    if (v.status !== 'empty' || v.label !== '회의 없음' || v.turns.length || v.minutes.length || v.seats.length) bad(`${name}: not an empty 회의 없음 room`);
    if (writeMinutesFile(minutesDir, v) !== null) bad(`${name}: wrote a minutes file`);
  }
  return out;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-COUNCIL-ROOM-VIEW-PROOF',
  title: 'Council room view@1 shows ledger-backed speech, minutes and red-cell pointing in 2D/3D, replay/live, redacted, empty-safe',
  async run(ctx) {
    const ledgerPath = join(ctx.universeRoot, 'council', 'rows.jsonl');
    for (const row of NIGHT) appendCouncilRow(ledgerPath, row);
    ctx.recorder.event('council-room.ledger', { path: ledgerPath, rows: NIGHT.length });

    // Keep the landed projection check; add the production ledger entry beside it rather than weakening it.
    const landed = problems(buildRoomView, join(ctx.universeRoot, 'minutes-landed'), ledgerPath);
    const real = problems(shippedBuild(ledgerPath), join(ctx.universeRoot, 'minutes-real'), ledgerPath);
    ctx.recorder.event('council-room.real', { problems: real, landedProblems: landed });
    if (landed.length || real.length) return simWorldFailure([...landed, ...real].join('; '), 'council room view broken');

    // adapters: license-checked, adapter/plugin only
    if (!checkRoomAdapter({ id: 'pixel-office', kind: 'adapter', license: 'MIT' }).ok
      || checkRoomAdapter({ id: 'town', kind: 'plugin', license: 'GPL-3.0' }).ok
      || checkRoomAdapter({ id: 'town', kind: 'core' as never, license: 'MIT' }).ok)
      return simWorldFailure('adapter license gate did not hold', 'adapter gate broken');

    // disabling mutations: each must trip the same checks, or the scene proves nothing.
    const mutants: Record<string, Build> = {
      'disabled room (always empty)': (_rows, o) => buildRoomView([], o),
      'redactor off': (rows, o) => buildRoomView(rows, { ...o, customers: [] }),
      'speakers re-sorted': (rows, o) => buildRoomView([...rows].reverse(), o),
      'invented meeting on empty ledger': (rows, o) => rows.length ? buildRoomView(rows, o) : buildRoomView([NIGHT[0]!], o),
      'pointing off': (rows, o) => buildRoomView(rows, { ...o, redCells: [] }),
    };
    for (const [name, mutant] of Object.entries(mutants)) {
      const caught = problems(mutant, join(ctx.universeRoot, `minutes-${name.length}`), ledgerPath);
      ctx.recorder.event('council-room.mutation', { name, caught: caught.length });
      if (!caught.length) return simWorldFailure(`mutation "${name}" was not caught`, 'mutation survived');
    }
    return { ok: true };
  },
}];

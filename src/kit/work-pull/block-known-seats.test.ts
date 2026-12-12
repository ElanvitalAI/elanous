import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadLiaisonMap } from '../liaison/index.js';
import { knownBlockSeats, liveKnownBlockSeats } from './block-known-seats.js';
import { workBlock, type CellBlockRow } from '../../steward/space/cell-block.js';

// STEWARD-ORG-TABLE-MISSING-OWNERS — 12-12: «TC/DSP/GUARDIAN/HAND-28 은 조직표에 없음 → OP» (registry absent at ~/.elanous/seat-state · TC tab retired).
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function seatStateWith(addresses: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'block-known-seats-'));
  dirs.push(root);
  writeFileSync(join(root, 'seat-registry.json'), JSON.stringify({ version: 1, seats: addresses.map((address) => ({ address, host: 'local', wake: 'none', replyBody: 'none', optIn: false })) }));
  return root;
}
const NO_WS = '/nonexistent-block-known-seats';

test('C1 the registry is read at the given seat-state root — a registry-only address (not in liaison/workspace) is known', async () => {
  const known = await liveKnownBlockSeats(NO_WS, NO_WS, { seatStateRoot: seatStateWith(['HAND-99']) });
  expect(known.has('HAND-99')).toBe(true);
  // an empty root (the 12-12 ~/.elanous/seat-state) does not know it
  const empty = mkdtempSync(join(tmpdir(), 'block-known-seats-empty-')); dirs.push(empty);
  expect((await liveKnownBlockSeats(NO_WS, NO_WS, { seatStateRoot: empty })).has('HAND-99')).toBe(false);
});

test('C2 liaison-map owners (TC · DSP · GUARDIAN · COS) are known with no registry and no workspace', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'block-known-seats-empty-')); dirs.push(empty);
  const known = await liveKnownBlockSeats(NO_WS, NO_WS, { seatStateRoot: empty });
  for (const owner of ['TC', 'DSP', 'GUARDIAN', 'COS', 'BRD', 'OP']) expect(known.has(owner)).toBe(true);
});

test('C2 a non-answering liaison actor (CROWN person · CLAUDE-OP coach) is never a block target, even if the registry lists it', () => {
  const known = knownBlockSeats({ registry: ['CLAUDE-OP', 'CROWN', 'HAND-01'], workspace: [], liaison: loadLiaisonMap() });
  expect(known.has('CLAUDE-OP')).toBe(false);
  expect(known.has('CROWN')).toBe(false);
  expect(known.has('HAND-01')).toBe(true);
});

test('every source goes through the lookup canonicaliser (old alias → current name)', () => {
  const canon = (s: string): string => (s === 'HAND-OLD' ? 'HAND-NEW' : s);
  const known = knownBlockSeats({ registry: ['hand-old'], workspace: [], liaison: null, canon });
  expect([...known]).toEqual(['HAND-NEW']);
});

test('U1 a block on DSP stays on DSP (no reroute to OP · the exception mail has no «조직표에 없음» line); an unknown address still reroutes', () => {
  const known = knownBlockSeats({ registry: [], workspace: ['HAND-30'], liaison: loadLiaisonMap() });
  const run = (on: string) => {
    const rows: CellBlockRow[] = []; const mailed: string[] = [];
    const result = workBlock('HAND-30', 'CELL', { on, reason: 'writer' }, {
      targetPane: 'unknown', isKnownSeat: (s: string) => known.has(s),
      now: () => 0, version: 'test', cells: () => [{ id: 'CELL', status: 'yellow', owner: 'HAND-30' }],
      scopeOf: () => 'OP', blocks: () => rows, swap: () => ({ outcome: 'swapped' }),
      mail: ({ body }) => { mailed.push(body); return 1; }, record: (row) => { rows.push(row); },
    });
    return { result, row: rows[0], mailed };
  };
  const dsp = run('DSP');
  expect(dsp.result.code).toBe(0);
  expect(dsp.row?.on).toBe('DSP');
  expect(dsp.row?.reroutedFrom).toBeUndefined();
  expect(dsp.result.line).not.toContain('조직표에 없음');
  expect(dsp.mailed.join('\n')).not.toContain('조직표에 없음');
  const nobody = run('SIM-NOBODY');
  expect(nobody.row?.on).toBe('OP');
  expect(nobody.row?.reroutedFrom).toBe('SIM-NOBODY');
});

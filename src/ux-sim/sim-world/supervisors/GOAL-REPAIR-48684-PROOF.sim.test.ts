import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handStallCandidates } from '../../../kit/hand-stall/live.js';
import { mockSeatPtySequence } from '../../mock-seat-pty-sequence.js';

test('supervisors/GOAL-REPAIR-48684-PROOF', async () => {
  const seat = 'HAND-07';
  const rows = ['a', 'b'].map(host => ({ host, seat, address: host + ':w/t/p', driveHolder: true }));
  const census = { profiles: [{ id: seat, body: 'hand', address: rows[0]!.address }], sourceErrors: [], unobserved: [] };
  const conflicts = new Map<string, readonly string[]>();
  const pick = (tabs: typeof rows) => handStallCandidates(census as unknown as Parameters<typeof handStallCandidates>[0], tabs, conflicts).candidates;
  expect(pick(rows)).toEqual([]);
  expect(conflicts.get(seat)).toEqual(['a:w/t/p', 'b:w/t/p']);
  expect(pick(rows.map(r => ({ ...r, driveHolder: false })))).toEqual([]);
  expect(pick([{ ...rows[0]!, driveHolder: false }, rows[1]!])?.map(c => c.address)).toEqual(['b:w/t/p']);
  expect(conflicts.size).toBe(0);

  const root = mkdtempSync(join(tmpdir(), 'passive-draft-'));
  const src = join(import.meta.dir, '../../..');
  // Advance only the passive deadline in the PTY child. Each rearm acknowledges that the input loop handled it.
  const code = `
    import { existsSync, writeFileSync } from 'node:fs';
    import { acquireSeatDrive, currentSeatDriver } from ${JSON.stringify(join(src, 'seat/seat-drive-lease.ts'))};
    import { showNextTui } from ${JSON.stringify(join(src, 'tui/entry.ts'))};
    acquireSeatDrive('OP', { ...currentSeatDriver(), pid: process.ppid, start: null, nonce: 'owner' });
    const schedule = globalThis.setTimeout, now = Date.now;
    let count = 0, offset = 0;
    Date.now = () => now() + offset;
    globalThis.setTimeout = (fn, ms, ...args) => {
      if (ms !== 300000 || !new Error().stack.includes('seat-drive-wire')) return schedule(fn, ms, ...args);
      const n = ++count;
      writeFileSync('armed' + n, '');
      const poll = setInterval(() => {
        if (!existsSync('fire' + n)) return;
        clearInterval(poll);
        if (n === 2) offset += ms + 1;
        fn();
      }, 20);
      return poll;
    };
    await showNextTui({ sidetabMode: 'off' });`;
  try {
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true } }));
    const fire = (n: number) => () => { writeFileSync(join(root, 'fire' + n), ''); return ''; };
    const armed = (n: number) => () => existsSync(join(root, 'armed' + n));
    const run = await mockSeatPtySequence({
      executable: process.execPath, args: ['-e', code], root, cols: 100, rows: 24,
      env: { ELANOUS_TRACK: 'OP', ELANOUS_CONFIG_DIR: root, ELANOUS_ENV: 'test' },
      ready: { label: 'passive boot', until: s => s.includes('❯') && armed(1)(), timeoutMs: 15000 },
      steps: [
        { label: 'type', keys: 'abc', until: 'abc' },
        { label: 'erase before expiry', keys: '\x7f\x7f\x7f', until: s => !s.includes('abc') },
        { label: 'recent input keeps empty editor open', text: fire(1), enter: false, until: armed(2), timeoutMs: 3000 },
        { label: 'draft', keys: 'unsent', until: 'unsent' },
        { label: 'idle past deadline', text: fire(2), enter: false, until: armed(3), timeoutMs: 3000 },
        { label: 'continue same draft', keys: 'XYZ', until: 'unsentXYZ', timeoutMs: 3000 },
      ],
    });
    expect(run.exitCode).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 40000);

import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../homeostasis/ledger.js';
import { catchTick } from './live.js';

const roots: string[] = [];
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

type HealState = { episodes: Record<string, { status: string }> };

test('Gate capacity low closes per lane when lane A recovers while lane B is unreadable', () => {
  const root = mkdtempSync(join(tmpdir(), 'gate-cap-lane-'));
  roots.push(root);
  const base = Date.UTC(2026, 11, 25, 10, 0, 0);
  const head = 'a'.repeat(40);

  const stamp = (rel: string, at: number) => {
    writeJsonAtomic(join(root, rel), { at: new Date(at).toISOString() });
    utimesSync(join(root, rel), new Date(at), new Date(at));
  };

  const tick = (offsetMin: number, hosts: (lane: string) => readonly string[] | null) => {
    const at = base + offsetMin * 60000;
    stamp('loop-agents/heal/last-tick.json', at);
    stamp('land-rail/main-status.json', at);
    return catchTick(root, at, {
      decisions: [],
      snapshot: { at, count: 0 },
      git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : '100' }),
      hosts,
      door: () => ({ rc: 0, out: 'ok' }),
    }).result;
  };

  const statusOf = (key: string) =>
    readJson<HealState>(join(root, 'loop-agents/fed-auditor/catch/heal.json'))?.episodes[key]?.status;

  // 1. Both pregate and full-gate have low capacity -> both episodes open.
  const opened = tick(0, lane => (lane === 'pregate' || lane === 'full-gate' ? ['only-one'] : ['host-a', 'host-b']));
  expect(opened.active).toContain('Gate capacity low:pregate');
  expect(opened.active).toContain('Gate capacity low:full-gate');
  expect(statusOf('Gate capacity low:pregate')).toBe('open');
  expect(statusOf('Gate capacity low:full-gate')).toBe('open');

  // 2. pregate recovers while full-gate becomes unreadable -> pregate closes, full-gate stays open.
  const partial = tick(7, lane => {
    if (lane === 'full-gate') return null;
    return ['host-a', 'host-b'];
  });
  expect(partial.missing).toContain('gate-capacity:full-gate');
  expect(partial.missing).not.toContain('gate-capacity:pregate');
  expect(partial.missing).not.toContain('gate-capacity');
  expect(statusOf('Gate capacity low:pregate')).toBe('closed');
  expect(statusOf('Gate capacity low:full-gate')).toBe('open');

  // 3. full-gate later recovers -> full-gate closes too.
  const recovered = tick(13, () => ['host-a', 'host-b']);
  expect(recovered.missing).not.toContain('gate-capacity:full-gate');
  expect(recovered.missing).not.toContain('gate-capacity');
  expect(statusOf('Gate capacity low:full-gate')).toBe('closed');
});

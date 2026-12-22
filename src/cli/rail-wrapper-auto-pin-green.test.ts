import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { greenMainHead, railLedgerRun } from './rail-ledger-cli.js';

// RAIL-WRAPPER-AUTO-PIN-GREEN: a bare `rail run -- <cmd>` takes the newest GREEN main instead of refusing rc=78.
const writeStatus = (root: string, status: object) => {
  mkdirSync(join(root, 'land-rail'), { recursive: true });
  writeFileSync(join(root, 'land-rail', 'main-status.json'), JSON.stringify({ checkedAt: '2026-12-22T00:00:00Z', ...status }));
};

test('greenMainHead reads only a green, valid head', () => {
  const root = mkdtempSync('/tmp/rail-green-');
  try {
    expect(greenMainHead(root)).toBeNull();
    writeStatus(root, { status: 'red', head: 'a'.repeat(40) });
    expect(greenMainHead(root)).toBeNull();
    writeStatus(root, { status: 'green', head: 'not-a-sha' });
    expect(greenMainHead(root)).toBeNull();
    writeStatus(root, { status: 'green', head: 'B'.repeat(40) });
    expect(greenMainHead(root)).toBe('b'.repeat(40));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a bare wrapper run pins the green main head; red main still refuses rc=78', async () => {
  const root = mkdtempSync('/tmp/rail-green-');
  try {
    const pins: string[] = [];
    const run = () => railLedgerRun(['zsh', 'rail-next-template.sh', 'x'], {
      stateRoot: root, out: () => {}, err: () => {}, env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'test' },
      spawn: (_argv, env) => { pins.push(env.RAIL_PINNED_SHA!); return 0; },
    });
    writeStatus(root, { status: 'red', head: 'c'.repeat(40) });
    expect(await run()).toBe(78);
    expect(pins).toEqual([]);
    writeStatus(root, { status: 'green', head: 'd'.repeat(40) });
    expect(await run()).toBe(0);
    expect(pins).toEqual(['d'.repeat(40)]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

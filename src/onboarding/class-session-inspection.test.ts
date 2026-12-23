import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectClassSession } from './class-session-inspection.js';
import { codexEnvPath } from '../kit/compute-grant/codex-setup.js';

for (const platform of ['win32', 'linux'] as const) test(`${platform}: tracked artifacts and unreadable state are never clean`, () => {
  const root = mkdtempSync(join(tmpdir(), 'class-inspection-'));
  try {
    const deps = { home: root, platform, env: {} };
    const seats = join(root, 'seats.json');
    expect(inspectClassSession(deps, seats)).toBe('clear');
    writeFileSync(seats, '{broken');
    expect(inspectClassSession(deps, seats)).toBe('unknown');
    writeFileSync(seats, JSON.stringify({ seats: [], pending: [] }));
    mkdirSync(join(root, '.codex'));
    writeFileSync(codexEnvPath(root), '# managed by elanous — class code key (`eln grant codex --undo` removes it)\n');
    expect(inspectClassSession(deps, seats)).toBe('tracked');
    rmSync(codexEnvPath(root));
    rmSync(seats);
    mkdirSync(seats);
    expect(inspectClassSession(deps, seats)).toBe('unknown');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

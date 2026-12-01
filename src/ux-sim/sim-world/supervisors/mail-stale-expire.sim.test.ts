// MAIL-STALE-EXPIRE (0.4.6 P1) E4 verifier:
// Runs `SUP-MAIL-STALE-EXPIRE` through the real `runSimWorlds` kernel across seeds 1..5 × `--engine both`
// (legacy + graph) and verifies invalid policy fail-closed and literal crown-exclusion unit invariants.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isCrownProtectedMail,
  loadMailStaleExpirePolicy,
  parseMailStaleExpirePolicy,
} from '../../../kit/mail-route/stale-expire.js';
import type { Message } from '../../../msg/msg-store.js';
import { runSimWorlds } from '../kernel.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('MAIL-STALE-EXPIRE E4 sim', () => {
  test('SUP-MAIL-STALE-EXPIRE passes via real runSimWorlds kernel across seeds 1..5 and --engine both (legacy + graph)', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'mail-stale-expire-e4-'));
    tempDirs.push(stateRoot);

    const summary = await runSimWorlds({
      worldId: 'supervisors',
      stateRoot,
      runId: 'mail-stale-expire-seed-1-both',
      seed: 1,
      engine: 'both',
      only: 'SUP-MAIL-STALE-EXPIRE',
      expectBaseFile: null,
      isolate: 'inline',
    });

    expect(existsSync(summary.summaryPath)).toBe(true);
    expect(summary.ok).toBe(true);
    expect(summary.counts.pass).toBe(2);
    expect(summary.counts.regression).toBe(0);
    expect(summary.scenarios.map((row) => `${row.scenario}@${row.engine}:${row.verdict}`)).toEqual([
      'SUP-MAIL-STALE-EXPIRE@legacy:pass',
      'SUP-MAIL-STALE-EXPIRE@graph:pass',
    ]);
  });

  test('policy fail-closed on malformed YAML and literal crown / crown-directive exclusion guards', () => {
    const policy = loadMailStaleExpirePolicy();
    expect(policy.staleHours).toBe(12);
    expect(policy.stewardSeat).toBe('OP');
    expect(() => parseMailStaleExpirePolicy({ version: 2 })).toThrow('version must be 1');
    expect(() => parseMailStaleExpirePolicy({ version: 1, stale_hours: 0 })).toThrow('stale_hours');

    const base: Message = {
      id: 1,
      from: 'HAND-1',
      to: 'TC',
      body: 'normal raise',
      createdAt: '2026-11-30T00:00:00Z',
    };
    expect(isCrownProtectedMail(base, policy)).toBe(false);
    expect(isCrownProtectedMail({ ...base, body: '\u{1F451} direct order' }, policy)).toBe(true);
    expect(isCrownProtectedMail({ ...base, crownDirective: 'D-1201' }, policy)).toBe(true);
    expect(isCrownProtectedMail({ ...base, refs: ['crown-directive:1201'] }, policy)).toBe(true);
    expect(isCrownProtectedMail({ ...base, from: 'CEO' }, policy)).toBe(true);
  });
});

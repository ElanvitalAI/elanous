import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { brokenSeatsLinkProbe, simWorldScenarios } from './hand-release-broken-seats-link.js';

const id = 'HAND-RELEASE-BROKEN-SEATS-LINK';
const ref = `supervisors/${id}`;

test('HAND-RELEASE-BROKEN-SEATS-LINK proof resolves to registered module and green expectation', () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/hand-release-broken-seats-link.ts');
  const expectDoc = JSON.parse(
    readFileSync(resolve(import.meta.dir, '../../worlds/expect/supervisors/hand-release-broken-seats-link.json'), 'utf8'),
  );
  expect(expectDoc.entries[ref]?.expect).toBe('green');
  expect(simWorldScenarios[0]!.id).toBe(id);
});

test(simWorldScenarios[0]!.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'hand-release-broken-seats-'));
  try {
    const events: unknown[] = [];
    const ctx = {
      universeRoot,
      seed: 1,
      recorder: { event: (_k: string, d: unknown) => events.push(d) },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('seatDir also throws on a self-referential ops-state seats symlink (ELOOP) and leaves HQ untouched', () => {
  const out = brokenSeatsLinkProbe('eloop');
  expect(out).toMatchObject({
    seatDirThrew: true,
    treeUntouched: true,
    rc: 1,
    status: 'partial',
    worktrees: [],
  });
  expect(out.seatDirError).toContain('ELOOP');
  expect(out.errors[0]).toContain('seat dir:');
});

test('seatDir also throws when ops-state seats is a regular file and leaves HQ untouched', () => {
  const out = brokenSeatsLinkProbe('file');
  expect(out).toMatchObject({
    seatDirThrew: true,
    treeUntouched: true,
    rc: 1,
    status: 'partial',
    worktrees: [],
  });
  expect(out.seatDirError).toContain('not a directory');
  expect(out.errors[0]).toContain('seat dir:');
});

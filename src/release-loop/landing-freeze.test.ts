import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prodInstanceRoot } from '../instance/resolve.js';
import { Command } from 'commander';
import { registerFreezeCommands } from '../cli/freeze-cli.js';
import { awaitLandingMergesDrained, beginLandingMerge, disableLandingFreeze, enableLandingFreeze, inFlightLandingMerges, landingFreezeFault, landingFreezePath, landingFreezeState, readLandingFreeze } from './landing-freeze.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { recordGraphRevision, resolveGraphRevisionState, revisionLedgerPath } from './graph-revision-guard.js';
import { admitLandingMerge } from '../self-implement/frozen-merges.js';

const at = new Date('2026-10-04T06:00:00Z');

test('landing-freeze.json records reason, start, end and actor; expires automatically and off removes it', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-freeze-'));
  try {
    const state = enableLandingFreeze({ reason: 'drill', until: '2026-10-04T07:00:00+00:00', by: 'MK' }, root, at);
    expect(JSON.parse(readFileSync(landingFreezePath(root), 'utf8'))).toEqual(state);
    expect(state).toEqual({ reason: 'drill', startedAt: at.toISOString(), until: '2026-10-04T07:00:00.000Z', by: 'MK', holdLaunches: false });
    expect(readLandingFreeze(root, new Date('2026-10-04T06:59:59Z'))).toEqual(state);
    expect(readLandingFreeze(root, new Date('2026-10-04T07:00:00Z'))).toBeNull();
    expect(existsSync(landingFreezePath(root))).toBe(true); // expired reads as off; only `freeze off` removes the file
    enableLandingFreeze({ by: 'OP' }, root, at);
    disableLandingFreeze(root);
    expect(readLandingFreeze(root)).toBeNull();
    expect(() => enableLandingFreeze({ until: '2026-10-04T05:00:00Z' }, root, at)).toThrow('--until must be a future ISO timestamp with timezone');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('L1 freeze state follows the producer across enable, expiry, and disable', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-freeze-state-'));
  try {
    expect(landingFreezeState(readLandingFreeze(root, at))).toBe('off');
    enableLandingFreeze({ until: '2026-10-04T07:00:00Z', holdLaunches: true }, root, at);
    expect(readLandingFreeze(root, new Date('2026-10-04T06:59:59Z'))?.holdLaunches).toBe(true);
    expect(landingFreezeState(readLandingFreeze(root, new Date('2026-10-04T06:59:59Z')))).toBe('on');
    expect(landingFreezeState(readLandingFreeze(root, new Date('2026-10-04T07:00:00Z')))).toBe('off');
    expect(existsSync(landingFreezePath(root))).toBe(true);
    enableLandingFreeze({ holdLaunches: false }, root, at);
    expect(readLandingFreeze(root, at)?.holdLaunches).toBe(false);
    expect(landingFreezeState(readLandingFreeze(root, at))).toBe('on');
    disableLandingFreeze(root);
    expect(landingFreezeState(readLandingFreeze(root, at))).toBe('off');
    // no end was named: it ends by itself after an hour, also one an older version wrote with no end
    const open = enableLandingFreeze({}, root, at);
    expect(open.until).toBe(new Date(+at + 3_600_000).toISOString());
    writeFileSync(landingFreezePath(root), JSON.stringify({ ...open, until: null }));
    expect(landingFreezeState(readLandingFreeze(root, new Date(+at + 3_599_000)))).toBe('on');
    expect(landingFreezeState(readLandingFreeze(root, new Date(+at + 3_600_000)))).toBe('off');
    // a broken file is named and holds nothing
    writeFileSync(landingFreezePath(root), '{}');
    expect(readLandingFreeze(root, at)).toBeNull();
    expect(landingFreezeFault(root)).toContain('invalid landing freeze');
    const merge = beginLandingMerge(root, at, root);
    expect(merge.frozen).toBeNull();
    merge.end();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('holdLaunches persists when opted in; legacy missing field reads false and invalid values are rejected', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-freeze-hold-'));
  try {
    const held = enableLandingFreeze({ reason: 'hold', by: 'OP', holdLaunches: true }, root, at);
    expect(held.holdLaunches).toBe(true);
    expect(JSON.parse(readFileSync(landingFreezePath(root), 'utf8')).holdLaunches).toBe(true);
    expect(readLandingFreeze(root, at)?.holdLaunches).toBe(true);

    const legacy = { reason: 'landing only', startedAt: at.toISOString(), until: null, by: 'OP' };
    writeFileSync(landingFreezePath(root), JSON.stringify(legacy));
    expect(readLandingFreeze(root, at)).toEqual({ ...legacy, holdLaunches: false });
    const guard = beginLandingMerge(root, at, root);
    expect(guard.frozen).toEqual({ ...legacy, holdLaunches: false });
    for (const invalid of [null, 0, 'true', {}, []]) {
      writeFileSync(landingFreezePath(root), JSON.stringify({ ...legacy, holdLaunches: invalid }));
      expect(readLandingFreeze(root, at)).toBeNull();
      expect(landingFreezeFault(root)).toContain('invalid landing freeze');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('freeze status --json reads the isolated state folder', async () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-freeze-cli-'));
  const before = process.env.ELANOUS_STATE_DIR;
  const lines: string[] = [];
  const originalLog = console.log;
  try {
    process.env.ELANOUS_STATE_DIR = root;
    console.log = (...args) => { lines.push(args.join(' ')); };
    const cli = new Command();
    registerFreezeCommands(cli);
    await cli.parseAsync(['freeze', 'on', '--reason', 'drill', '--until', '2099-01-01T00:00:00Z'], { from: 'user' });
    await cli.parseAsync(['freeze', 'status', '--json'], { from: 'user' });
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ frozen: true, freeze: { reason: 'drill', until: '2099-01-01T00:00:00.000Z', holdLaunches: false } });
    await cli.parseAsync(['freeze', 'status'], { from: 'user' });
    expect(lines.at(-1)).toContain('launch 보류 아니오');
    await cli.parseAsync(['freeze', 'on', '--reason', 'hold', '--hold-launches'], { from: 'user' });
    await cli.parseAsync(['freeze', 'status', '--json'], { from: 'user' });
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ frozen: true, freeze: { reason: 'hold', holdLaunches: true } });
    await cli.parseAsync(['freeze', 'status'], { from: 'user' });
    expect(lines.at(-1)).toContain('launch 보류 예');
    await cli.parseAsync(['freeze', 'off'], { from: 'user' });
    await cli.parseAsync(['freeze', 'status', '--json'], { from: 'user' });
    expect(JSON.parse(lines.at(-1)!)).toEqual({ frozen: false, freeze: null, pendingMerges: 0 });
    expect(lines.some((line) => line.includes('보류 병합 이어 하기'))).toBe(true);
  } finally {
    console.log = originalLog;
    if (before === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = before;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a merge that passed its freeze check makes `freeze on` wait; a merge starting after `freeze on` sees the freeze', async () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-freeze-race-'));
  try {
    const inFlight = beginLandingMerge(root, at, root);
    expect(inFlight.frozen).toBeNull();
    expect(inFlightLandingMerges(root)).toBe(1);
    enableLandingFreeze({ reason: 'drill', by: 'OP' }, root, at);
    const late = beginLandingMerge(root, at, root);
    expect(late.frozen).toMatchObject({ reason: 'drill' });
    expect(inFlightLandingMerges(root)).toBe(1);
    let polls = 0;
    const waited = await awaitLandingMergesDrained(root, { timeoutMs: 60_000, pollMs: 1, sleep: async () => { polls++; if (polls === 3) inFlight.end(); } });
    expect(waited).toEqual({ drained: true, pending: 0 });
    expect(polls).toBe(3);
    const stuck = beginLandingMerge(join(root, 'other'), at, join(root, 'other'));
    expect(await awaitLandingMergesDrained(join(root, 'other'), { timeoutMs: 0, sleep: async () => {} })).toEqual({ drained: false, pending: 1 });
    stuck.end();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('publication in flight permits simultaneous landing guards without altering the cut record', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-publication-'));
  const ledger = revisionLedgerPath(root, 'release-run');
  try {
    recordGraphRevision(ledger, {
      runId: 'release-run', version: '0.4.6', cutSha: '0123456789abcdef0123456789abcdef01234567',
      parentRevision: null, sourceCommit: '1111111111111111111111111111111111111111',
      graphSha: '2222222222222222222222222222222222222222', recipesSha: '3333333333333333333333333333333333333333',
      changedPaths: ['graphs/release/release-loop.yaml'], reason: 'test pinned cut', approvedBy: 'test',
      at: '2026-10-04T06:00:00Z',
    });
    expect(resolveGraphRevisionState(ledger)).toMatchObject({ ok: true, cutSha: '0123456789abcdef0123456789abcdef01234567' });
    const publication = beginLandingMerge(root, new Date('2026-10-04T06:00:00Z'), root);
    const development = admitLandingMerge(null, root, {}, undefined, { prodFreezeRoot: root });
    const main = admitLandingMerge(null, root, {}, undefined, { prodFreezeRoot: root });
    try {
      expect(publication.frozen).toBeNull();
      expect(development.kind).toBe('merge');
      expect(main.kind).toBe('merge');
      expect(inFlightLandingMerges(root)).toBe(3);
      expect(resolveGraphRevisionState(ledger)).toMatchObject({ ok: true, cutSha: '0123456789abcdef0123456789abcdef01234567' });
    } finally {
      if (main.kind === 'merge') main.end();
      if (development.kind === 'merge') development.end();
      publication.end();
    }
    expect(inFlightLandingMerges(root)).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('child universe merge checks operational freeze and writes its marker there, with an explicit bypass only', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-freeze-universes-'));
  const prod = join(root, 'prod');
  const child = join(root, 'child');
  try {
    enableLandingFreeze({ reason: 'operational', by: 'OP' }, prod);
    setElanousConfigDir(child);
    expect(prodInstanceRoot()).not.toBe(child);
    const refused = beginLandingMerge(undefined, new Date(), prod);
    expect(refused.frozen?.reason).toBe('operational');
    expect(inFlightLandingMerges(prod)).toBe(0);
    const forced = beginLandingMerge(child, new Date(), prod, 'release version bump');
    expect(forced.frozen).toBeNull();
    expect(inFlightLandingMerges(prod)).toBe(1);
    expect(inFlightLandingMerges(child)).toBe(1);
    forced.end();
    expect(inFlightLandingMerges(child)).toBe(0);
    expect(inFlightLandingMerges(prod)).toBe(0);
    disableLandingFreeze(prod);
    enableLandingFreeze({ reason: 'child-only', by: 'OP' }, child);
    expect(beginLandingMerge(child, new Date(), prod).frozen?.reason).toBe('child-only');
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('freeze on rejects a non-finite or out-of-range --wait-seconds before writing the freeze', async () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-freeze-wait-'));
  const before = process.env.ELANOUS_STATE_DIR;
  try {
    process.env.ELANOUS_STATE_DIR = root;
    for (const bad of ['Infinity', '-1', '1.5', '86401', 'abc']) {
      const cli = new Command();
      registerFreezeCommands(cli);
      await expect(cli.parseAsync(['freeze', 'on', '--wait-seconds', bad], { from: 'user' })).rejects.toThrow('--wait-seconds');
      expect(existsSync(landingFreezePath(root))).toBe(false);
    }
  } finally {
    if (before === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = before;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a freeze removed while it is being read reads as off, not as an error', async () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-freeze-race-read-'));
  try {
    // Another process switches the freeze on and off as fast as it can while this one keeps reading it.
    const flapper = Bun.spawn([process.execPath, '-e', `
      const m = await import(${JSON.stringify(join(import.meta.dir, 'landing-freeze.ts'))});
      const end = Date.now() + 1500;
      while (Date.now() < end) { m.enableLandingFreeze({ reason: 'flap', by: 'OP' }, ${JSON.stringify(root)}); m.disableLandingFreeze(${JSON.stringify(root)}); }
    `]);
    let reads = 0, frozenSeen = 0;
    const end = Date.now() + 1200;
    while (Date.now() < end) {
      const state = readLandingFreeze(root);
      reads++;
      if (state) frozenSeen++;
      await Promise.resolve();
    }
    expect(await flapper.exited).toBe(0);
    expect(reads).toBeGreaterThan(100);
    expect(frozenSeen).toBeLessThanOrEqual(reads);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

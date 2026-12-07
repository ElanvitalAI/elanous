// REMOTE-HAND-HQ-LEDGER-VIEW (0.4.3 P0 · 대표 12-01) — a remote hand whose tab was reopened with a plain TUI command (no
// ELANOUS_HQ_ELN · no .hq-bin on PATH) still reads HQ: the seat folder's wrapper is adopted as the mark. The «HQ» here is a
// synthetic ledger behind a fake wrapper script (no ssh · no real eln). Expected values are literals.
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adoptRemoteHandMark, discoverRemoteHandWrapper, remoteHandCliForward, seatFolderOf } from './cli-forward.js';
import { remoteHandHqEln } from './hq-ledger.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('seatFolderOf', () => {
  test('the innermost seats/<SEAT> segment', () => {
    expect(seatFolderOf('/u/hq/seats/HAND-26')).toEqual({ seat: 'HAND-26', dir: '/u/hq/seats/HAND-26' });
    expect(seatFolderOf('/u/hq/seats/HAND-26/wt/feature-x')).toEqual({ seat: 'HAND-26', dir: '/u/hq/seats/HAND-26' });
    expect(seatFolderOf('/u/hq/seats/OP/.claude/wt/seats/hand-07')).toEqual({ seat: 'HAND-07', dir: '/u/hq/seats/OP/.claude/wt/seats/hand-07' });
    expect(seatFolderOf('/u/hq/worktrees/X')).toBeNull();
    expect(seatFolderOf('/u/hq/seats')).toBeNull();
  });
});

describe('discoverRemoteHandWrapper', () => {
  const present = (p: string) => p === '/u/hq/seats/HAND-26/.hq-bin/eln';
  const env = { HOME: '/u' };
  test('a seat folder with an executable wrapper → adopt it', () => {
    expect(discoverRemoteHandWrapper(env, '/u/hq/seats/HAND-26', present)).toEqual({ hqEln: '/u/hq/seats/HAND-26/.hq-bin/eln', seat: 'HAND-26' });
    expect(discoverRemoteHandWrapper(env, '/u/hq/seats/HAND-26/wt/a', present)).toEqual({ hqEln: '/u/hq/seats/HAND-26/.hq-bin/eln', seat: 'HAND-26' });
  });
  test('no wrapper (HQ\'s own seat folders) → nothing', () => {
    expect(discoverRemoteHandWrapper(env, '/u/hq/seats/HAND-03', present)).toBeNull();
  });
  test('the guards of the mark: already set · HQ side · forwarded · isolated universe', () => {
    expect(discoverRemoteHandWrapper({ ...env, ELANOUS_HQ_ELN: '/x/eln' }, '/u/hq/seats/HAND-26', present)).toBeNull();
    expect(discoverRemoteHandWrapper({ ...env, ELANOUS_REMOTE_HOST: 'hostb' }, '/u/hq/seats/HAND-26', present)).toBeNull();
    expect(discoverRemoteHandWrapper({ ...env, ELANOUS_HQ_FORWARDED: '1' }, '/u/hq/seats/HAND-26', present)).toBeNull();
    expect(discoverRemoteHandWrapper({ ...env, ELANOUS_CONFIG_DIR: '/tmp/test-universe' }, '/u/hq/seats/HAND-26', present)).toBeNull();
    expect(discoverRemoteHandWrapper({ ...env, ELANOUS_STATE_DIR: '/u/.elanous' }, '/u/hq/seats/HAND-26', present)).toEqual({ hqEln: '/u/hq/seats/HAND-26/.hq-bin/eln', seat: 'HAND-26' });
  });
});

describe('remote mode end to end — a plain-command tab sees the HQ ledger', () => {
  test('adopted mark → work next forwards to the wrapper → the hand sees its HQ cell (not the empty local board)', () => {
    const root = mkdtempSync(join(tmpdir(), 'remote-hand-view-'));
    dirs.push(root);
    const seatDir = join(root, 'hq', 'seats', 'HAND-88');
    mkdirSync(join(seatDir, '.hq-bin'), { recursive: true });
    // Synthetic HQ ledger: one yellow 0.4.3 cell for HAND-88. The fake wrapper is HQ's door: it answers from that ledger.
    const ledgerFile = join(root, 'hq-ledger.tsv');
    writeFileSync(ledgerFile, 'HAND-88\t0.4.3\tLEDGER-VIEW-1\tyellow\n');
    const wrapper = join(seatDir, '.hq-bin', 'eln');
    writeFileSync(wrapper, `#!/bin/sh\n# fake HQ door: $1 $2 = the forwarded words\nif [ "$1" = work ] && [ "$2" = next ]; then\n  awk -F'\\t' -v s=HAND-88 '$1==s && $4=="yellow" {print "WIP 1 — continue your own cell " $3 " (board " $2 ")"}' '${ledgerFile}'\n  exit 4\nfi\nexit 9\n`);
    chmodSync(wrapper, 0o755);
    const env: NodeJS.ProcessEnv = { HOME: root, PATH: process.env.PATH };
    expect(adoptRemoteHandMark(env, seatDir)).toEqual({ hqEln: wrapper, seat: 'HAND-88' });
    expect(env.ELANOUS_HQ_ELN).toBe(wrapper);
    expect(env.ELANOUS_TRACK).toBe('HAND-88');
    // The CLI entry forwards the federation words, and the in-process ledger tools take the same wrapper.
    const argv = remoteHandCliForward(['work', 'next'], env, root);
    expect(argv).toEqual([wrapper, 'work', 'next']);
    expect(remoteHandCliForward(['git', 'status'], env, root)).toBeNull();
    expect(remoteHandHqEln(env, () => true)).toBe(wrapper);
    const ran = spawnSync(argv![0]!, argv!.slice(1), { encoding: 'utf8', env: { ...env, ELANOUS_HQ_FORWARDED: '1' } });
    expect([ran.status, ran.stdout]).toEqual([4, 'WIP 1 — continue your own cell LEDGER-VIEW-1 (board 0.4.3)\n']);
  });

  test('an ELANOUS_TRACK already set is kept · a non-executable wrapper is not adopted', () => {
    const root = mkdtempSync(join(tmpdir(), 'remote-hand-view-'));
    dirs.push(root);
    const seatDir = join(root, 'hq', 'seats', 'HAND-89');
    mkdirSync(join(seatDir, '.hq-bin'), { recursive: true });
    const wrapper = join(seatDir, '.hq-bin', 'eln');
    writeFileSync(wrapper, '#!/bin/sh\nexit 0\n');
    chmodSync(wrapper, 0o644);
    const env: NodeJS.ProcessEnv = { HOME: root, ELANOUS_TRACK: 'HAND-89' };
    expect(adoptRemoteHandMark(env, seatDir)).toBeNull();
    expect(env.ELANOUS_HQ_ELN).toBeUndefined();
    chmodSync(wrapper, 0o755);
    expect(adoptRemoteHandMark(env, seatDir)).toEqual({ hqEln: wrapper, seat: 'HAND-89' });
    expect(env.ELANOUS_TRACK).toBe('HAND-89');
  });
});

test('PR-40171: federation and steward commands forward only on the remote side', () => {
  const wrapper = '/fixture/seats/HAND-A/.hq-bin/eln';
  const env = { ELANOUS_HQ_ELN: wrapper };
  for (const args of [['fed', 'status'], ['steward', 'status']]) {
    expect(remoteHandCliForward(args, env)).toEqual([wrapper, ...args]);
    expect(remoteHandCliForward(args, { ...env, ELANOUS_HQ_FORWARDED: '1' })).toBeNull();
  }
});

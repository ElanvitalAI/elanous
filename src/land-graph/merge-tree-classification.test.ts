import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { detectStaleBaseRevert, retryStaleBaseRevert } from '../land-guard/stale-base-revert.js';
import { appendLedger, readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from './land-graph.js';
import { defaultLandDeps } from '../cli/land-graph-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, setElanousConfigDir, resetElanousConfigDir } from '../elanous-config-dir.js';
import { guardErrorClass } from './red-receipt.js';

test('real conflict and silent execution failure are distinguished end-to-end', () => {
  const dir = mkdtempSync(join(tmpdir(), 'merge-status-'));
  const oldPath = process.env.PATH;
  const run = (...args: string[]) => {
    const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`setup ${args}: ${r.stderr}`);
    return r.stdout.trim();
  };
  try {
    run('init', '-q'); run('config', 'user.email', 'test@example.invalid'); run('config', 'user.name', 'Test');
    writeFileSync(join(dir, 'conflict.txt'), 'base\n'); run('add', '.'); run('commit', '-qm', 'base');
    run('branch', 'side');
    writeFileSync(join(dir, 'conflict.txt'), 'main\n'); run('commit', '-qam', 'main');
    const main = run('rev-parse', 'HEAD');
    run('checkout', '-q', 'side'); writeFileSync(join(dir, 'conflict.txt'), 'side\n'); run('commit', '-qam', 'side');
    const head = run('rev-parse', 'HEAD');
    const capture = () => { try { detectStaleBaseRevert(dir, main, head); throw new Error('unexpected success'); } catch (e) { return `guard error: ${String(e)}`; } };
    const conflict = capture();
    expect(conflict).toContain(`--write-tree ${main} ${head} failed: exit=1 signal=none`);
    expect(conflict).toContain('conflict.txt');
    expect(guardErrorClass(conflict)).toBe('merge-conflict');
    // Simulate a real process exiting 2 with no stderr, while other git calls work.
    const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
    const bin = join(dir, 'bin'); mkdirSync(bin);
    const shim = join(bin, 'git');
    writeFileSync(shim, `#!/bin/sh\nif [ "$3" = merge-tree ]; then exit 2; fi\nexec "${realGit}" "$@"\n`); chmodSync(shim, 0o755);
    process.env.PATH = `${bin}:${oldPath}`;
    const failure = capture();
    expect(failure).toContain('failed: exit=2 signal=none stdout="" stderr=""');
    expect(guardErrorClass(failure)).toBe('gh-error');
    console.log(`real conflict: ${conflict}\nsilent failure: ${failure}`);
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a fresh guard repository fetches promised blobs without the broken consumer mirror', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'guard-promisor-'));
  const run = (...args: string[]) => {
    const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  try {
    run('init', '-q', '-b', 'main');
    run('config', 'user.email', 'test@example.invalid');
    run('config', 'user.name', 'Test');
    run('config', 'uploadpack.allowFilter', 'true');
    const commit = (text: string) => {
      writeFileSync(join(dir, 'file.txt'), text);
      run('add', 'file.txt');
      run('commit', '-qm', 'fixture');
    };
    commit('first\nsecond\nthird\n');
    run('branch', 'side');
    commit('main\nsecond\nthird\n');
    run('checkout', '-q', 'side');
    commit('first\nsecond\nside\n');
    const head = run('rev-parse', 'HEAD');
    const clone = join(dir, 'partial');
    run('clone', '-q', '--filter=blob:none', '--no-checkout', 'file://' + dir, clone);
    run('-C', clone, 'config', 'url.file:///missing-guard-mirror.insteadOf', 'file://' + dir);
    expect(() => detectStaleBaseRevert(clone, 'origin/main', head)).toThrow(/promisor fetch failed/);
    expect(retryStaleBaseRevert(clone, head, { paths: [], prs: [] }).ok).toBe(true);
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ land: { graph: { repo: clone } } }));
    setElanousConfigDir(dir);
    try {
      const stateRoot = join(dir, 'state');
      mkdirSync(stateRoot);
      const pr: PrInfo = { number: 47849, head, base: 'main', draft: false, state: 'OPEN',
        title: 'guard retry', author: 'UX', files: ['file.txt'], headRef: 'fleet/guard-retry' };
      const receipt: Receipt = { dir: '/r/guard', head, host: 'lanehost', focused: ['guard.test.ts'], rawDir: '', focusedExit: 0 };
      const cards: string[] = [];
      let lands = 0;
      const tick = () => tickLand({
        now: () => new Date('2026-12-18T05:00:00Z'), stateRoot, mode: 'live', slots: 1,
        listPrs: async () => [pr], prNow: async () => pr, receipt: () => receipt,
        olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        staleRevert: defaultLandDeps().staleRevert,
        land: async () => { lands++; return { rc: 0, text: 'merged' }; },
        post: (_, body) => { cards.push(body); }, record: () => {},
      });
      await tick();
      const events = () => readLedger(stateRoot).map(r => r.event);
      expect(events()).toContain('guard.unmeasured');
      expect(cards).toHaveLength(0);
      run('-C', clone, 'remote', 'set-url', 'origin', 'file://' + join(dir, 'offline'));
      await tick();
      expect(events().filter(e => e === 'guard.unmeasured')).toHaveLength(2);
      expect(events()).not.toContain('refused');
      expect(cards).toHaveLength(1);
      expect(lands).toBe(0);
      run('-C', clone, 'remote', 'set-url', 'origin', 'file://' + dir);
      await tick();
      expect(lands).toBe(1);
      expect(events()).toContain('landed');
    } finally {
      if (previous) setElanousConfigDir(previous, source);
      else resetElanousConfigDir();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('afterLand guard.unmeasured clears landing from next-tick flying and inFlight for fresh-repo retry and second-failure card', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'guard-unmeasured-tick-'));
  const orgPath = join(dir, 'federation.yaml');
  writeFileSync(orgPath, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
  const stateRoot = join(dir, 'state');
  mkdirSync(stateRoot);
  const head = 'a'.repeat(40);
  const pr: PrInfo = {
    number: 47849,
    head,
    base: 'main',
    draft: false,
    state: 'OPEN',
    title: 'test pr',
    author: 'UX',
    files: ['src/land-graph/land-graph.ts'],
    headRef: 'fleet/test-unmeasured',
    createdAt: '2026-12-18T00:00:00Z',
  };
  const rc: Receipt = { dir: `/r/47849-${head.slice(0, 12)}-lanehost`, head, host: 'lanehost', focused: ['src/land-graph/merge-tree-classification.test.ts'], rawDir: '', focusedExit: 0 };
  const revertCalls: boolean[] = [];
  const cards: Array<{ to: string; body: string }> = [];
  let landCalls = 0;
  try {
    const deps: LandDeps = {
      now: () => new Date('2026-12-18T05:00:00Z'),
      stateRoot,
      mode: 'live',
      slots: 2,
      org: { path: orgPath },
      listPrs: async () => [pr],
      prNow: async () => ({ ...pr }),
      receipt: () => rc,
      olderReceiptHead: () => null,
      focused: () => ({ pass: 1, fail: 0 }),
      security: () => [],
      staleRevert: (_p, retryInFreshRepo = false) => {
        revertCalls.push(retryInFreshRepo);
        if (landCalls > 0) {
          throw new Error(`git merge-tree --write-tree ${'b'.repeat(40)} ${head} failed: exit=128 signal=none stdout="" stderr="fatal: could not fetch 1234 from promisor remote"`);
        }
        return { ok: true };
      },
      land: async () => {
        landCalls++;
        return { rc: 7, text: 'STOP merge conflict' };
      },
      post: (to, body) => { cards.push({ to, body }); },
      record: () => {},
    };

    // Tick 1: pre-land guard passes, land hits merge-conflict, afterLand guard throws promisor failure -> guard.unmeasured
    await tickLand(deps);
    expect(revertCalls).toEqual([false, false]);
    expect(cards).toHaveLength(0);

    // Tick 2: flying and inFlight must NOT treat the prior landing->guard.unmeasured as unresolved;
    // tick must retry with retryInFreshRepo=true and emit the second-failure card.
    const t2 = await tickLand(deps);
    expect(t2.decisions.find(d => d.pr === 47849)?.why).not.toBe('land in flight');
    expect(revertCalls).toEqual([false, false, true]);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.to).toBe('GUARDIAN');

    // A subsequent landing reservation after guard.unmeasured IS still in-flight until resolved.
    appendLedger(stateRoot, { at: '2026-12-18T05:05:00Z', pr: 47849, head, mode: 'live', event: 'landing', why: 'retry' });
    const t3 = await tickLand(deps);
    expect(t3.decisions.find(d => d.pr === 47849)).toMatchObject({ action: 'wait', why: 'land in flight' });
    expect(readLedger(stateRoot).filter(r => r.pr === 47849 && r.event === 'guard.unmeasured')).toHaveLength(2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

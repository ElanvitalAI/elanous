import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { validateRemoteChildUniverse } from './remote-child-universe.js';
import { appendRemoteUniverseLedger, captureUniverse, loadRemoteUniversePolicy, remoteUniverseLedgerPath, remoteUniverseScript } from '../worker/remote-universe.js';
import { createLiveSubagentOverflow, runRemoteWithRedispatch } from '../worker/subagent-overflow.js';
import { loadSubagentScaleOutPolicy } from '../worker/subagent-scale-out.js';

const cases = [
  { universe: 'test', configDir: '/sandbox/test', treeSha: '0123456789abcdef0123456789abcdef01234567' },
  { universe: 'sim', configDir: '/sandbox/sim', treeSha: '123456789abcdef0123456789abcdef012345678' },
  { universe: 'prod', configDir: '/srv/elanous', treeSha: 'abcdef0123456789abcdef0123456789abcdef01' },
] as const;

test('worker capture preserves the test parent tree and config identity', () => {
  expect(captureUniverse({
    treeRoot: '/tree', root: '/sandbox/test', prodRoot: '/sandbox/prod', env: {}, host: 'worker-a',
    git: null, buildSha: () => '0123456789abcdef0123456789abcdef01234567', policy: loadRemoteUniversePolicy(),
  })).toEqual({
    stamp: {
      kind: 'test', headSha: '0123456789abcdef0123456789abcdef01234567',
      baseSha: '0123456789abcdef0123456789abcdef01234567', patchHash: null, patchBytes: 0,
      configDirId: '2ff4f637ccfa', stateRootName: 'rtu-test-2ff4f637ccfa',
    },
    patch: null,
  });
});

test('test launcher fetches the tree and uses isolated host credentials', () => {
  const script = remoteUniverseScript({
    stamp: { kind: 'test', headSha: '0123456789abcdef0123456789abcdef01234567', baseSha: '0123456789abcdef0123456789abcdef01234567', patchHash: null, patchBytes: 0, configDirId: '2ff4f637ccfa', stateRootName: 'rtu-test-2ff4f637ccfa' },
    patch: null, argv: ['eln', 'agent'], child: 'agent', runTag: 'run-1', policy: loadRemoteUniversePolicy(),
  });
  expect(script).toContain('git -C "$REPO" fetch --quiet --no-tags');
  expect(script).toContain('STATE="$STATES/"\'rtu-test-2ff4f637ccfa-run-1\'');
  expect(script).toContain('config sync-test --state-dir "$STATE"');
  expect(script).toContain("trap 'drop_state \"$STATE\"' EXIT");
});

test('offline worker redispatches the same universe and records a fetch failure', async () => {
  const stamp = { kind: 'test' as const, headSha: '0123456789abcdef0123456789abcdef01234567', baseSha: '0123456789abcdef0123456789abcdef01234567', patchHash: null, patchBytes: 0, configDirId: '2ff4f637ccfa', stateRootName: 'rtu-test-2ff4f637ccfa' };
  const env = { taskId: 'child-1', description: 'test', prompt: 'run', subagentType: 'general-purpose', depth: 0, argv: ['eln', 'agent'], universe: stamp };
  const attempts: Array<{ host: string; stdin: string | null }> = [];
  const logs: Array<{ event: string; data: Record<string, unknown> }> = [];
  const port = createLiveSubagentOverflow({
    // 출처: #43866 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
    timeoutMs: 10000,
    captureUniverse: async () => ({ stamp, patch: null }),
    ssh: async (host, _command, stdin) => {
      attempts.push({ host, stdin });
      return host === 'worker-a'
        ? { code: 255, stdout: '', stderr: 'offline' }
        : { code: 83, stdout: '', stderr: 'remote-universe: fetch failed\n' };
    },
    log: (event, data) => logs.push({ event, data }),
  });
  const result = await runRemoteWithRedispatch({
    env, first: { host: 'worker-a', target: 'child-harness' }, policy: loadSubagentScaleOutPolicy(),
    hosts: () => [{ name: 'worker-b', target: 'child-harness', online: true, freeSlots: 1 }],
    runRemote: (envelope, host, target) => port.runRemote(envelope, host, target),
  });
  expect(attempts.map(({ host }) => host)).toEqual(['worker-a', 'worker-b']);
  for (const attempt of attempts) {
    expect(attempt.stdin).toContain('0123456789abcdef0123456789abcdef01234567');
    expect(attempt.stdin).toContain('ELANOUS_REMOTE_UNIVERSE=test');
  }
  expect(result).toEqual({ kind: 'result', result: { ok: false, output: 'child crashed on worker-b: exit 83 · remote-universe: fetch failed' }, ranOn: 'worker-b', redispatches: 1 });
  const startup = {
    taskId: 'child-1', kind: 'test', headSha: '0123456789abcdef0123456789abcdef01234567',
    baseSha: '0123456789abcdef0123456789abcdef01234567', patchHash: null, patchBytes: 0,
    configDirId: '2ff4f637ccfa', stateRootName: 'rtu-test-2ff4f637ccfa', ok: false,
  };
  expect(logs).toEqual([
    { event: 'overflow-universe', data: { ...startup, host: 'worker-a', exit: 255, lines: [] } },
    { event: 'overflow-universe', data: { ...startup, host: 'worker-b', exit: 83, lines: ['fetch failed'] } },
  ]);
});

test('failure evidence persists in the parent universe ledger', () => {
  const root = mkdtempSync(join(process.cwd(), '.remote-universe-test-'));
  try {
    const path = remoteUniverseLedgerPath(root);
    appendRemoteUniverseLedger(path, { event: 'overflow-universe', host: 'worker-b', taskId: 'child-1', kind: 'test', exit: 83, lines: ['fetch failed'] }, 100);
    expect(readFileSync(path, 'utf8')).toBe('{"event":"overflow-universe","host":"worker-b","taskId":"child-1","kind":"test","exit":83,"lines":["fetch failed"]}\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('remote child universe envelope', () => {
  const expected = [
    { universe: 'test', configDir: '/sandbox/test', treeSha: '0123456789abcdef0123456789abcdef01234567' },
    { universe: 'sim', configDir: '/sandbox/sim', treeSha: '123456789abcdef0123456789abcdef012345678' },
    { universe: 'prod', configDir: '/srv/elanous', treeSha: 'abcdef0123456789abcdef0123456789abcdef01' },
  ] as const;
  for (const [index, parent] of cases.entries()) {
    test(`preserves ${parent.universe} literally`, () => {
      expect(validateRemoteChildUniverse(parent, { ...parent })).toEqual(expected[index]!);
    });
    test(`rejects missing and inconsistent ${parent.universe} fields`, () => {
      for (const field of ['universe', 'configDir', 'treeSha'] as const) {
        const missing = { ...parent, [field]: undefined };
        expect(() => validateRemoteChildUniverse(parent, missing)).toThrow();
        expect(() => validateRemoteChildUniverse(missing, parent)).toThrow();
        const other = cases.find(item => item.universe !== parent.universe)!;
        expect(() => validateRemoteChildUniverse(parent, { ...parent, [field]: other[field] })).toThrow();
        expect(() => validateRemoteChildUniverse({ ...parent, [field]: other[field] }, parent)).toThrow();
      }
    });
  }
  test('rejects a relative config directory even when both envelopes agree', () => {
    const envelope = { universe: 'test', configDir: 'relative/test', treeSha: '0123456789abcdef0123456789abcdef01234567' };
    expect(() => validateRemoteChildUniverse(envelope, envelope)).toThrow('Invalid parent universe envelope');
  });

  test('rejects malformed values even when both sides agree', () => {
    for (const invalid of [
      { universe: 'unknown', configDir: '/x', treeSha: '0123456789abcdef0123456789abcdef01234567' },
      { universe: 'test', configDir: '', treeSha: '0123456789abcdef0123456789abcdef01234567' },
      { universe: 'test', configDir: '/x', treeSha: 'abc' },
    ]) expect(() => validateRemoteChildUniverse(invalid, invalid)).toThrow();
  });
});

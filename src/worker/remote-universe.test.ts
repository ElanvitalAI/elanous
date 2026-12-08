// REMOTE-CHILD-TEST-UNIVERSE — the pure parts: policy · universe kind · argv swap · boot verdict · launcher shape · capture.
// Literal expectations (규칙 11).
import { describe, expect, test } from 'bun:test';
import {
  captureUniverse, loadRemoteUniversePolicy, parseRemoteUniversePolicy, remoteUniverseBootVerdict, remoteUniverseScript, sshConfigAliases,
  treeArgv, universeKindOf, universeLines, universeTreeKey, type GitRun, type UniverseStamp,
} from './remote-universe.js';

const STAMP: UniverseStamp = { kind: 'test', headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), patchHash: null, patchBytes: 0, configDirId: 'cfg123456789', stateRootName: 'rtu-test-cfg123456789' };

describe('remote-universe policy', () => {
  test('the shipped YAML parses with its literal numbers', () => {
    const p = loadRemoteUniversePolicy();
    expect([p.repoDir, p.cacheDir, p.stateRootDir, p.cacheMaxEntries, p.cacheMaxMb, p.patchMaxMb]).toEqual(['~/fleet-repo', '~/fleet-repo/.universe-cache', '~/.elanous-remote-universes', 6, 8000, 8]);
    expect(p.exit).toEqual({ fetchFailed: 83, patchHashMismatch: 84, patchApplyFailed: 85, prodRootRefused: 86 });
  });
  test('a missing field is refused by name', () => {
    expect(() => parseRemoteUniversePolicy({ repo_url: 'x' })).toThrow('repo_dir');
  });
});

describe('universe kind', () => {
  test('prod root → prod · other root → test · sim markers → sim', () => {
    expect(universeKindOf({ root: '/h/.elanous', prodRoot: '/h/.elanous', env: {} })).toBe('prod');
    expect(universeKindOf({ root: '/t/.elanous-test', prodRoot: '/h/.elanous', env: {} })).toBe('test');
    expect(universeKindOf({ root: '/h/.elanous', prodRoot: '/h/.elanous', env: { ELANOUS_SIM_UNIVERSE: '1' } })).toBe('sim');
    expect(universeKindOf({ root: '/t', prodRoot: '/h/.elanous', env: { ELANOUS_UX_SIM_RUN_ID: 'r1' } })).toBe('sim');
  });
});

describe('launcher', () => {
  test('eln / elanous become the cached tree entry with the isolated config dir · other argv as is', () => {
    expect(treeArgv(['eln', 'agent', '--json', 'goal'])).toEqual(['bun', '$TREE/bin/elanous.mjs', '--config-dir', '$STATE', 'agent', '--json', 'goal']);
    expect(treeArgv(['sh', '-c', 'true'])).toEqual(['sh', '-c', 'true']);
  });
  test('tree key = base, or base-<hash16> with a patch', () => {
    expect(universeTreeKey(STAMP)).toBe('b'.repeat(40));
    expect(universeTreeKey({ ...STAMP, patchHash: 'c'.repeat(64) })).toBe(`${'b'.repeat(40)}-${'c'.repeat(16)}`);
  });
  test('the script fetches by URL, isolates the state root, marks the universe and cleans up', () => {
    const s = remoteUniverseScript({ stamp: STAMP, patch: null, argv: ['eln', 'agent', '--json', "it's"], child: 'agent', runTag: 't/1', policy: loadRemoteUniversePolicy() });
    expect(s).toContain(`git -C "$REPO" fetch --quiet --no-tags 'https://github.com/joosung80/elanous-agent.git' "$BASE"`);
    expect(s).toContain(`STATE="$STATES/"'rtu-test-cfg123456789-t_1'`);
    expect(s).toContain('ELANOUS_REMOTE_UNIVERSE=test');
    expect(s).toContain('ELANOUS_STATE_DIR_SOURCE=derived');
    expect(s).toContain(`trap 'rm -rf "$STATE"' EXIT`);
    expect(s).toContain(`'bun' "$TREE/bin/elanous.mjs" '--config-dir' "$STATE" 'agent' '--json' 'it'\\''s'`);
    expect(s).toContain('config sync-test --state-dir "$STATE"');
    expect(s).not.toContain('__ELANOUS_UNIVERSE_PATCH__');
  });
  test('a prod stamp also launches in a derived state root', () => {
    const script = remoteUniverseScript({ stamp: { ...STAMP, kind: 'prod' }, patch: null, argv: ['eln'], child: 'agent', runTag: 't', policy: loadRemoteUniversePolicy() });
    expect(script).toContain('ELANOUS_REMOTE_UNIVERSE=prod');
    expect(script).toContain('ELANOUS_STATE_DIR_SOURCE=derived');
  });
  test('universe lines are the prefixed stderr lines only', () => {
    expect(universeLines('noise\nremote-universe: fetch abc\nremote-universe: run kind=test\n')).toEqual(['fetch abc', 'run kind=test']);
  });
});

describe('boot verdict', () => {
  test('a test child in the operational root is refused · elsewhere it prints one boot line · unmarked = silent', () => {
    expect(remoteUniverseBootVerdict({ env: { ELANOUS_REMOTE_UNIVERSE: 'test' }, root: '/h/.elanous', prodRoot: '/h/.elanous' }))
      .toEqual({ ok: false, line: "remote-universe: refused — a test child resolved the host's operational root /h/.elanous" });
    expect(remoteUniverseBootVerdict({ env: { ELANOUS_REMOTE_UNIVERSE: 'sim', ELANOUS_UNIVERSE_HEAD_SHA: 'abc' }, root: '/s', prodRoot: '/h/.elanous' }))
      .toEqual({ ok: true, line: 'remote-universe: boot kind=sim root=/s head=abc' });
    expect(remoteUniverseBootVerdict({ env: {}, root: '/h/.elanous', prodRoot: '/h/.elanous' })).toEqual({ ok: true, line: null });
  });
});

describe('capture', () => {
  const fakeGit = (table: Record<string, { code: number; out: string }>): GitRun => (args) => {
    const r = table[args.join(' ')] ?? { code: 0, out: '' };
    return { code: r.code, stdout: Buffer.from(r.out) };
  };
  const base = { treeRoot: '/t', prodRoot: '/h/.elanous', env: {}, host: 'parent-host', buildSha: () => '', policy: loadRemoteUniversePolicy() };
  test('a pushed clean HEAD: base = head · no patch', () => {
    const r = captureUniverse({ ...base, root: '/t/.elanous-test', git: fakeGit({ 'rev-parse HEAD': { code: 0, out: '1111111111\n' }, 'branch -r --contains 1111111111': { code: 0, out: '  origin/x\n' } }) });
    expect('stamp' in r && [r.stamp.kind, r.stamp.baseSha, r.stamp.headSha, r.stamp.patchHash]).toEqual(['test', '1111111111', '1111111111', null]);
  });
  test('an unpushed HEAD: base = merge-base with the remote main · the diff becomes the patch', () => {
    const r = captureUniverse({ ...base, root: '/t/.elanous-test', git: fakeGit({
      'rev-parse HEAD': { code: 0, out: '2222222222' }, 'branch -r --contains 2222222222': { code: 0, out: '' },
      'for-each-ref --format=%(refname:short) refs/remotes/*/main': { code: 0, out: 'origin/main\n' },
      'merge-base 2222222222 origin/main': { code: 0, out: '3333333333' },
      'diff --binary --no-color --no-ext-diff 3333333333': { code: 0, out: 'PATCH' },
    }) });
    expect('stamp' in r && [r.stamp.baseSha, r.stamp.headSha, r.stamp.patchBytes, r.stamp.patchHash]).toEqual(['3333333333', '2222222222', 5,
      '8dce33b49f31396a100fb4baf9f8a5dd5d27a4e29d3e244b8eb7b3ae3e619d2c']);
  });
  test('an installed package (no git) carries its build commit · a test parent without one is refused', () => {
    const ok = captureUniverse({ ...base, root: '/t', git: null, buildSha: () => 'abcdef1234' });
    expect('stamp' in ok && [ok.stamp.baseSha, ok.stamp.patchHash]).toEqual(['abcdef1234', null]);
    expect(captureUniverse({ ...base, root: '/t', git: null })).toEqual({ error: 'remote-universe: the test parent has no tree commit (not a checkout · no build sha)' });
  });
});

describe('worker mesh', () => {
  test('concrete ssh aliases only — no patterns, no dotted names, once each', () => {
    const cfg = 'Host alpha\n  HostName 10.0.0.1\nHost *\n  ServerAliveInterval 30\nHost beta gamma\nhost example.com\nHost !delta alpha\n';
    expect(sshConfigAliases(cfg)).toEqual(['alpha', 'beta', 'gamma']);
  });
  test('the shipped probe timeout', () => {
    expect(loadRemoteUniversePolicy().meshProbeTimeoutS).toBe(8);
  });
});

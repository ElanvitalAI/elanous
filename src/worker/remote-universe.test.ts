// REMOTE-CHILD-TEST-UNIVERSE — the pure parts: policy · universe kind · argv swap · boot verdict · launcher shape · capture.
// Literal expectations (규칙 11).
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  captureUniverse, loadRemoteUniversePolicy, parseRemoteUniversePolicy, remoteUniverseBootVerdict, remoteUniverseScript, sshConfigAliases,
  treeArgv, UNIVERSE_DROP_STATE_FN, universeKindOf, universeLines, universeTreeKey, type GitRun, type UniverseStamp,
} from './remote-universe.js';

const STAMP: UniverseStamp = { kind: 'test', headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), patchHash: null, patchBytes: 0, configDirId: 'cfg123456789', stateRootName: 'rtu-test-cfg123456789' };

describe('remote-universe policy', () => {
  test('the shipped YAML parses with its literal numbers', () => {
    const p = loadRemoteUniversePolicy();
    expect([p.repoDir, p.cacheDir, p.stateRootDir, p.cacheMaxEntries, p.cacheMaxMb, p.patchMaxMb]).toEqual(['~/fleet-repo', '~/fleet-repo/.universe-cache', '~/.elanous-remote-universes', 6, 8000, 8]);
    expect(p.exit).toEqual({ fetchFailed: 83, patchHashMismatch: 84, patchApplyFailed: 85, prodRootRefused: 86, credentialMirrorFailed: 87 });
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
    expect(s).toContain(`trap 'drop_state "$STATE"' EXIT`);
    expect(s).toContain(UNIVERSE_DROP_STATE_FN);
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

describe('credential-mirror universe boundary (REMOTE-CHILD-TEST-UNIVERSE-2)', () => {
  for (const kind of ['test', 'sim'] as const) {
    test(`${kind} agents only start after sync in their own state root`, () => {
      const home = mkdtempSync(join(tmpdir(), 'rtu-sync-'));
      try {
        const bin = join(home, 'bin');
        mkdirSync(bin);
        writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$*" in *rev-parse*) echo ${STAMP.baseSha};; esac\n`, { mode: 0o755 });
        writeFileSync(join(bin, 'flock'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
        writeFileSync(join(bin, 'bun'), `#!/bin/sh
shift # skip the entry script path, covered by the argv test above
echo "$ELANOUS_REMOTE_UNIVERSE $ELANOUS_STATE_DIR $*" >> "$HOME/calls"
if [ "$3" = config ]; then exit "$SYNC_RC"; fi
`, { mode: 0o755 });
        const tree = join(home, 'fleet-repo', '.universe-cache', STAMP.baseSha);
        mkdirSync(tree, { recursive: true });
        writeFileSync(join(tree, '.universe-ready'), STAMP.baseSha);
        const stamp = { ...STAMP, kind, stateRootName: `rtu-${kind}-cfg123456789` };
        const script = remoteUniverseScript({ stamp, patch: null, argv: ['eln', 'agent', 'hi'], child: 'agent', runTag: 't', policy: loadRemoteUniversePolicy() });
        const state = join(home, '.elanous-remote-universes', `rtu-${kind}-cfg123456789-t`);
        for (const rc of ['1', '0']) {
          writeFileSync(join(home, 'calls'), '');
          const result = spawnSync('bash', ['-s'], { cwd: home, input: script, env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, SYNC_RC: rc }, encoding: 'utf8' });
          const prefix = `${kind} ${state} --config-dir ${state}`;
          const sync = `${prefix} config sync-test --state-dir ${state}\n`;
          expect(result.status).toBe(rc === '1' ? 87 : 0);
          expect(readFileSync(join(home, 'calls'), 'utf8')).toBe(rc === '1' ? sync : `${sync}${prefix} agent hi\n`);
          expect(existsSync(state)).toBe(false);
        }
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });
  }
  test('plain commands skip config sync but retain mirror diagnostics', () => {
    const script = remoteUniverseScript({ stamp: STAMP, patch: null, argv: ['bun', 'x.ts'], child: 'command', runTag: 't', policy: loadRemoteUniversePolicy() });
    expect(script).not.toContain('config sync-test');
    expect(script).toContain('credential-mirror kind=test');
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

test('the whole generated launcher removes read-only state roots — its own and stale ones (12-11 rtu-* roots never left)', () => {
  const root = mkdtempSync(join(tmpdir(), 'rtu-drop-'));
  const home = join(root, 'home');
  const policy = loadRemoteUniversePolicy();
  const abs = (p: string) => join(home, p.replace(/^~\//, ''));
  const states = abs(policy.stateRootDir);
  const readOnly = (dir: string) => {
    const store = join(dir, 'worktree-deps', 'k', 'node_modules', 'pkg');
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, 'LICENSE'), 'x');
    chmodSync(join(store, 'LICENSE'), 0o444);
    for (const d of [store, join(dir, 'worktree-deps', 'k', 'node_modules'), join(dir, 'worktree-deps', 'k')]) chmodSync(d, 0o555);
  };
  const stale = join(states, 'rtu-test-old\nline');   // a newline in the name must not split the path
  const fresh = join(states, 'rtu-test-fresh');
  try {
    // Only the external commands are stubbed: git answers the cached tree's commit, flock always locks.
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$*" in *rev-parse*) echo ${STAMP.baseSha};; esac\nexit 0\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'flock'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const tree = join(abs(policy.cacheDir), STAMP.baseSha);
    mkdirSync(tree, { recursive: true });
    writeFileSync(join(tree, '.universe-ready'), `${STAMP.baseSha} \n`);
    for (const d of [stale, fresh]) readOnly(d);
    spawnSync('touch', ['-t', '202001010000', stale]);
    // The run itself leaves a read-only store in its own state root (as worktree-deps does).
    const plant = 'd="$ELANOUS_STATE_DIR/worktree-deps/k"; mkdir -p "$d" && touch "$d/f" && chmod 444 "$d/f" && chmod 555 "$d" && echo "$ELANOUS_STATE_DIR" > "$HOME/state-path"';
    const script = remoteUniverseScript({ stamp: STAMP, patch: null, argv: ['bash', '-c', plant], child: 'command', runTag: 't', policy });
    const r = spawnSync('bash', ['-s'], { cwd: home, input: script, env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' });
    expect(r.status).toBe(0);
    const own = readFileSync(join(home, 'state-path'), 'utf8').trim();
    expect(own.startsWith(states)).toBe(true);
    expect(existsSync(own)).toBe(false);     // EXIT trap
    expect(existsSync(stale)).toBe(false);   // stale sweep (older than stale_state_min)
    expect(existsSync(fresh)).toBe(true);    // a fresh root another run may hold stays
    // Whether a plain rm -rf would have left it depends on DAC bypass — probe it instead of guessing from the uid.
    const probe = join(root, 'probe');
    readOnly(probe);
    const bypass = spawnSync('bash', ['-c', 'rm -rf "$1" 2>/dev/null; [ ! -e "$1" ]', '_', probe]).status === 0;
    if (!bypass) expect(existsSync(join(probe, 'worktree-deps', 'k', 'node_modules', 'pkg', 'LICENSE'))).toBe(true);
  } finally {
    spawnSync('chmod', ['-R', 'u+w', root]);
    rmSync(root, { recursive: true, force: true });
  }
});

import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { createHqConfigVaultFixture, missingVaultTools, vaultTestSkipReason } from '../../scripts/hq-config-vault.test-fixture.js';
import { defaultHqMovePorts, defaultPromoteRunner, mirrorAgeLimits, formatPromote, promoteHq, promoteLockAcquire, promoteLockRelease, type HqMoveStepOutcome, type PromoteRunner } from './promote.js';

function hostRunner(holder: string | null = 'MacStudioB1') {
  const calls: string[] = [];
  const runner: PromoteRunner = {
    lease: () => ({ holder, generation: holder ? 7 : null, expired: !holder }),
    run(_host, script) {
      calls.push(script);
      if (script.includes('s.bind(("127.0.0.1", 31415))') && !script.includes('nexus run')) return { status: 0, stdout: 'port=31415 available\n', stderr: '' };
      if (script.includes('HQ_PROMOTE_MAX_AGE_SECONDS=')) return { status: 0, stdout: JSON.stringify({ ok: true, tag: '20261201-063109',
        ageSeconds: 120, stale: false, dbs: 5, dbsOk: 5, bad: [], lint: 0 }), stderr: '' };
      return { status: 0, stdout: script.includes('hq promote --help') ? 'host=MacStudioB1'
        : script.includes('HQ_PROMOTE_MIRROR_TAG=') ? 'promotion files=3 bytes=12B mirror=20261201-063109'
        : script.includes("config['hq'] = hq") ? 'hq.hostName=MacStudioB1'
        : script.includes('nexus run') ? 'health=200 port=31415 pid=42 listener_pid=42'
        : script.includes('steward mode rescue') ? '{"mode":"rescue"}' : 'OK', stderr: '' };
    },
  };
  return { runner, calls };
}

test('dry-run reports six numbered steps and three preflights but never calls a write command', () => {
  const { runner, calls } = hostRunner();
  const result = promoteHq('msb1', false, runner);
  expect(result.ok).toBe(true);
  expect(result.lines.map(l => l.step[0]).filter(n => '①②③④⑤⑥'.includes(n))).toEqual(['①', '②', '③', '④', '⑤', '⑥']);
  expect(result.lines.filter(l => l.step.startsWith('preflight'))).toHaveLength(3);
  expect(result.lines.slice(4).map(l => l.status)).toEqual(['done', 'ready', 'ready', 'ready', 'ready']);
  expect(calls).toHaveLength(4); // three read-only preflights and MK's read-only checksum verifier
  expect(calls.every(s => !/HQ_PROMOTE_MIRROR_TAG=|mkdtemp|mode rescue|nexus run|os\.replace/.test(s))).toBe(true);
  expect(formatPromote(result)).toContain('dry-run');
  expect(formatPromote(result)).toContain('no writes');
});

test('SSH alias is resolved to the lease and host-local hq identity', () => {
  const { runner } = hostRunner('MacBookProM5');
  const mbp: PromoteRunner = { ...runner, run(host, script) {
    expect(host).toBe('mbp');
    if (script.includes('hq promote --help')) return { status: 0, stdout: 'host=MacBookProM5', stderr: '' };
    return runner.run(host, script);
  } };
  const result = promoteHq('mbp', false, mbp);
  expect(result.ok).toBe(true);
  expect(result.lines.find(line => line.step === '① lease')?.measurement).toContain('holder=MacBookProM5');
  expect(result.lines.find(line => line.step === '④ target hq config')?.command).toContain('HQ_PROMOTE_HOST=MacBookProM5');
});

test('short hq.hostName is accepted only when lease holder matches that exact identity', () => {
  const { runner } = hostRunner('msb1');
  const short: PromoteRunner = { ...runner, run(host, script) {
    if (script.includes('hq promote --help')) return { status: 0, stdout: 'host=msb1', stderr: '' };
    return runner.run(host, script);
  } };
  const valid = promoteHq('msb1', false, short);
  expect(valid.ok).toBe(true);
  expect(valid.lines.find(line => line.step === '④ target hq config')?.command).toContain('HQ_PROMOTE_HOST=msb1');
  const mismatch = promoteHq('msb1', false, { ...short, lease: () => ({ holder: 'MacStudioB1', generation: 7, expired: false }) });
  expect(mismatch.ok).toBe(false);
  expect(mismatch.lines.at(-1)).toMatchObject({ step: '① lease', status: 'failed' });
});

test('lease missing or held by another host stops at ① without copying or starting nexus', () => {
  for (const holder of [null, 'MacBookProM5']) {
    const { runner, calls } = hostRunner(holder);
    const result = promoteHq('msb1', true, runner);
    expect(result.ok).toBe(false);
    expect(result.lines.at(-1)).toMatchObject({ step: '① lease', status: 'failed' });
    expect(calls).toHaveLength(3);
  }
});

test('apply executes ordered steps, confirms values and stops when checksum verification fails', () => {
  const { runner, calls } = hostRunner();
  const result = promoteHq('msb1', true, runner);
  expect(result.ok).toBe(true);
  expect(result.lines.slice(3).map(l => l.status)).toEqual(['done', 'done', 'done', 'done', 'done', 'done']);
  expect(calls.slice(3)[0]).toContain('HQ_PROMOTE_MAX_AGE_SECONDS=1800');
  expect(calls.slice(3)[1]).toContain('s.bind(("127.0.0.1", 31415))');
  expect(calls.slice(3)[2]).toContain('HQ_PROMOTE_MIRROR_TAG=20261201-063109');
  expect(calls.slice(3)[3]).toContain("config['hq'] = hq");
  expect(calls.slice(3)[4]).toContain('--no-mcp');
  expect(calls.slice(3)[5]).toContain('steward mode rescue');
  const broken: PromoteRunner = { ...runner, run(host, script) {
    if (script.includes('HQ_PROMOTE_MAX_AGE_SECONDS=')) return { status: 0, stdout: '{"ok":false,"error":"mirror missing: ~/.elanous-hqstate-mirror"}', stderr: '' };
    return runner.run(host, script);
  } };
  const failed = promoteHq('msb1', true, broken);
  expect(failed.lines.at(-1)).toMatchObject({ step: '② mirror freshness', status: 'failed' });
  expect(failed.lines.some(l => l.step.startsWith('③'))).toBe(false);
});

test('lease changing after checksum halts before copy', () => {
  const { runner, calls } = hostRunner();
  let reads = 0;
  const changed: PromoteRunner = { ...runner, lease: () => {
    reads++;
    return { holder: reads >= 2 ? 'MacBookProM5' : 'MacStudioB1', generation: reads >= 2 ? 8 : 7, expired: false };
  } };
  const result = promoteHq('msb1', true, changed);
  expect(result.ok).toBe(false);
  expect(result.lines.at(-1)).toMatchObject({ step: '③ copy to promotion universe', status: 'failed' });
  expect(result.lines.at(-1)?.measurement).toContain('lease changed');
  expect(calls).toHaveLength(4);
});

test('failed preflight is reported and blocks apply before checksum and mutations', () => {
  const { runner, calls } = hostRunner();
  const broken: PromoteRunner = { ...runner, run(host, script) {
    if (script.includes('mcp list')) { calls.push(script); return { status: 1, stdout: '', stderr: 'MCP unavailable' }; }
    return runner.run(host, script);
  } };
  const result = promoteHq('msb1', true, broken);
  expect(result.ok).toBe(false);
  expect(result.lines.find(l => l.step === 'preflight MCP list')).toMatchObject({ status: 'failed', measurement: 'MCP unavailable' });
  expect(result.lines.at(-1)?.step).toBe('① lease');
  expect(calls).toHaveLength(3);
});

test('host config mismatch and unhealthy nexus fail closed', () => {
  const { runner, calls } = hostRunner();
  const wrongHost: PromoteRunner = { ...runner, run(host, script) {
    if (script.includes('hq promote --help')) { calls.push(script); return { status: 0, stdout: 'host=MacBookProM5', stderr: '' }; }
    return runner.run(host, script);
  } };
  const preflight = promoteHq('msb1', true, wrongHost);
  expect(preflight.ok).toBe(false);
  expect(preflight.lines.find(l => l.step === 'preflight installed hq')?.status).toBe('failed');
  expect(calls).toHaveLength(3);
  const unhealthy: PromoteRunner = { ...runner, run(host, script) {
    if (script.includes('nexus run')) return { status: 0, stdout: 'health=503 port=31415', stderr: '' };
    return runner.run(host, script);
  } };
  const failed = promoteHq('msb1', true, unhealthy);
  expect(failed.ok).toBe(false);
  expect(failed.lines.at(-1)).toMatchObject({ step: '⑤ nexus health', status: 'failed' });
  expect(failed.lines.some(l => l.step.startsWith('⑥'))).toBe(false);
});

const MIRROR_TAG = '20261201-063109';
const STANDBY = 'msb1';
/** A msb1-shaped home: ~/.elanous-hqstate-mirror as apply_mirror leaves it (real SQLite · stamp · federation.yaml) and a fake lint. */
function mirrorHome(stampAgeSeconds = 60) {
  const dir = mkdtempSync(join(tmpdir(), 'hq-promote-mirror-'));
  const mirror = join(dir, '.elanous-hqstate-mirror');
  mkdirSync(join(mirror, 'release'), { recursive: true });
  mkdirSync(join(mirror, 'msg'), { recursive: true });
  for (const [path, table] of [['release/features.sqlite', 'features'], ['msg/messages.db', 'msg_messages']] as const) {
    const db = new Database(join(mirror, path));
    db.run(`create table ${table} (id integer primary key, body text)`);
    db.run(`insert into ${table} (body) values ('mirror-row')`);
    db.close();
  }
  writeFileSync(join(mirror, 'federation.yaml'), 'version: 1\n');
  writeFileSync(join(mirror, 'config.redacted.json'), '{"telegram":{"enabled":false}}\n');
  writeFileSync(join(mirror, '.mirror-applied'), `${Math.floor(Date.now() / 1000) - stampAgeSeconds} ${MIRROR_TAG}\n`);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'elanous'), '#!/bin/sh\ncase "$*" in "federation lint --file "*) exit "${HQ_FAKE_LINT_RC:-0}";; esac\nexit 9\n');
  chmodSync(join(bin, 'elanous'), 0o700);
  return { dir, mirror, env: { ...process.env, HOME: dir, PATH: `${bin}:${process.env.PATH}` } as Record<string, string> };
}

function realMirrorRunner(env: Record<string, string>, onCopy?: (script: string) => void): PromoteRunner {
  const { runner } = hostRunner();
  const sh = (script: string) => {
    const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', env, timeout: 60_000 });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
  return { ...runner, run(host, script) {
    if (script.includes('HQ_PROMOTE_MAX_AGE_SECONDS=')) return sh(script);
    if (script.includes('HQ_PROMOTE_MIRROR_TAG=')) { onCopy?.(script); return sh(script); }
    return runner.run(host, script);
  } };
}

test('mirror freshness runs the real check: a fresh mirror pins its tag, a mirror older than 30 minutes is refused with a final-sync request', () => {
  const home = mirrorHome(60);
  try {
    const fresh = promoteHq(STANDBY, false, realMirrorRunner(home.env));
    expect(fresh.ok).toBe(true);
    expect(fresh.lines.find(l => l.step === '② mirror freshness')?.status).toBe('done');
    expect(fresh.lines.find(l => l.step === '② mirror freshness')?.measurement).toMatch(/^mirror tag=20261201-063109 age=\d+s≤1800s dbs=2\/2 lint=0$/);
    writeFileSync(join(home.mirror, '.mirror-applied'), `${Math.floor(Date.now() / 1000) - 3600} ${MIRROR_TAG}\n`);
    const stale = promoteHq(STANDBY, true, realMirrorRunner(home.env));
    expect(stale.ok).toBe(false);
    expect(stale.lines.at(-1)).toMatchObject({ step: '② mirror freshness', status: 'failed' });
    expect(stale.lines.at(-1)?.measurement).toContain('mirror too old');
    expect(stale.lines.at(-1)?.measurement).toContain('hq-survival-backup.sh t1 --event promote');
    expect(stale.lines.some(l => l.step.startsWith('③'))).toBe(false);
    expect(existsSync(join(home.dir, '.elanous-hqstate'))).toBe(false);
    const emergency = promoteHq(STANDBY, false, realMirrorRunner(home.env), { maxMirrorAgeSeconds: mirrorAgeLimits({}).emergency });
    expect(emergency.lines.find(l => l.step === '② mirror freshness')?.status).toBe('done');
    expect(emergency.lines.find(l => l.step === '② mirror freshness')?.measurement).toContain('≤86400s');
  } finally { rmSync(home.dir, { recursive: true, force: true }); }
});

test('mirror freshness fails closed on a corrupt database, a lint failure, or a missing mirror', () => {
  const home = mirrorHome(60);
  try {
    writeFileSync(join(home.mirror, 'msg', 'broken.db'), 'not a database');
    const corrupt = promoteHq(STANDBY, false, realMirrorRunner(home.env));
    expect(corrupt.ok).toBe(false);
    expect(corrupt.lines.at(-1)).toMatchObject({ step: '② mirror freshness', status: 'failed' });
    expect(corrupt.lines.at(-1)?.measurement).toContain('bad=msg/broken.db');
    unlinkSync(join(home.mirror, 'msg', 'broken.db'));
    const lint = promoteHq(STANDBY, false, realMirrorRunner({ ...home.env, HQ_FAKE_LINT_RC: '1' }));
    expect(lint.lines.at(-1)?.measurement).toContain('lint=1');
    rmSync(home.mirror, { recursive: true, force: true });
    const missing = promoteHq(STANDBY, false, realMirrorRunner(home.env));
    expect(missing.lines.at(-1)?.measurement).toContain('mirror missing');
  } finally { rmSync(home.dir, { recursive: true, force: true }); }
});

test('DR-STANDBY-UNITS-PROD-UNIVERSE C4: entries named in host-local.list survive the swap · an unnamed stale file does not', () => {
  const home = mirrorHome(60);
  try {
    mkdirSync(join(home.dir, '.elanous'));
    writeFileSync(join(home.dir, '.elanous', 'config.json'), '{"host":"msb1"}');
    const target = join(home.dir, '.elanous-hqstate');
    mkdirSync(join(target, 'backup-key'), { recursive: true });
    writeFileSync(join(target, 'backup-key', 'hq-backup.age.pub'), 'pub');
    writeFileSync(join(target, 'acp-token.json'), '{}');
    writeFileSync(join(target, 'obsolete.db'), 'previous universe');
    writeFileSync(join(target, 'host-local.list'), 'backup-key\nacp-token.json\n../escape\nmissing-entry\n');
    const result = promoteHq(STANDBY, true, realMirrorRunner(home.env, () => {}));
    expect(result.ok, formatPromote(result)).toBe(true);
    expect(result.lines.find(l => l.step === '③ copy to promotion universe')?.measurement).toMatch(/ hostLocal=2$/);
    expect(readFileSync(join(target, 'backup-key', 'hq-backup.age.pub'), 'utf8')).toBe('pub');
    expect(existsSync(join(target, 'acp-token.json'))).toBe(true);
    expect(existsSync(join(target, 'host-local.list'))).toBe(true);
    expect(existsSync(join(target, 'obsolete.db'))).toBe(false);
  } finally { rmSync(home.dir, { recursive: true, force: true }); }
});

test('copy installs the pinned mirror while preserving target config and never reads the old standby tree', () => {
  const home = mirrorHome(60);
  try {
    mkdirSync(join(home.dir, '.elanous'));
    writeFileSync(join(home.dir, '.elanous', 'config.json'), '{"host":"msb1"}');
    mkdirSync(join(home.dir, '.elanous-standby', 'core'), { recursive: true });
    writeFileSync(join(home.dir, '.elanous-standby', 'core', 'stale-20-days'), 'must not be read');
    const target = join(home.dir, '.elanous-hqstate');
    mkdirSync(target);
    writeFileSync(join(target, 'config.json'), '{"host":"host-a"}');
    writeFileSync(join(target, 'obsolete.db'), 'previous universe');
    const scripts: string[] = [];
    const result = promoteHq(STANDBY, true, realMirrorRunner(home.env, (script) => scripts.push(script)));
    expect(result.ok, formatPromote(result)).toBe(true);
    expect(result.lines.find(l => l.step === '③ copy to promotion universe')?.measurement).toMatch(/^promotion files=\d+ bytes=\d+B mirror=20261201-063109 hostLocal=0$/);
    expect(scripts.join('\n')).not.toContain('.elanous-standby');
    const db = new Database(join(target, 'msg', 'messages.db'), { readonly: true });
    try { expect(db.query('select body from msg_messages').all()).toEqual([{ body: 'mirror-row' }]); } finally { db.close(); }
    expect(existsSync(join(target, 'obsolete.db'))).toBe(false);
    expect(existsSync(join(target, 'stale-20-days'))).toBe(false);
    expect(JSON.parse(readFileSync(join(target, 'config.json'), 'utf8'))).toEqual({ host: 'host-a' });
    expect(statSync(join(target, 'config.json')).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(target, '.mirror-applied'), 'utf8')).toContain(MIRROR_TAG);
  } finally { rmSync(home.dir, { recursive: true, force: true }); }
});

test('promotion skips a transient debug/latest symlink and installs the mirror', () => {
  const home = mirrorHome();
  const debug = 'land-graph/pregate-cwd/.elanous/debug';
  try {
    mkdirSync(join(home.mirror, debug), { recursive: true });
    symlinkSync('missing-run', join(home.mirror, debug, 'latest'));
    const result = promoteHq(STANDBY, true, realMirrorRunner(home.env));
    expect(result.lines.at(-1)?.measurement, JSON.stringify(result.lines.map(line => line.measurement))).not.toContain('symlinked mirror entry');
    expect(result.ok).toBe(true);
    expect(result.lines.find(line => line.step === '③ copy to promotion universe')?.measurement).toContain('skipped symlink 1');
    expect(existsSync(join(home.dir, '.elanous-hqstate', 'release/features.sqlite'))).toBe(true);
    expect(existsSync(join(home.dir, '.elanous-hqstate', debug))).toBe(false);
  } finally { rmSync(home.dir, { recursive: true, force: true }); }
});

test('a mirror replaced after the freshness check, or a symlinked mirror entry, is refused and the previous HQ universe is kept', () => {
  for (const tamper of ['replaced', 'symlink'] as const) {
    const home = mirrorHome(60);
    try {
      const target = join(home.dir, '.elanous-hqstate');
      mkdirSync(target);
      writeFileSync(join(target, 'sentinel'), 'keep');
      const result = promoteHq(STANDBY, true, realMirrorRunner(home.env, () => {
        if (tamper === 'replaced') writeFileSync(join(home.mirror, '.mirror-applied'), `${Math.floor(Date.now() / 1000)} 20261201-070000\n`);
        else symlinkSync('/etc/hosts', join(home.mirror, 'msg', 'escape'));
      }));
      expect(result.ok).toBe(false);
      expect(result.lines.at(-1)).toMatchObject({ step: '③ copy to promotion universe', status: 'failed' });
      expect(result.lines.at(-1)?.measurement).toContain(tamper === 'replaced' ? 'mirror changed after freshness check' : 'symlinked mirror entry');
      expect(readFileSync(join(target, 'sentinel'), 'utf8')).toBe('keep');
      expect(result.lines.some(l => l.step.startsWith('④'))).toBe(false);
    } finally { rmSync(home.dir, { recursive: true, force: true }); }
  }
});

test('occupied or unreadable promotion port stops before replacing the existing universe', () => {
  for (const failure of ['port=31415 occupied', 'permission denied']) {
    const dir = mkdtempSync(join(tmpdir(), 'hq-promote-precopy-'));
    try {
      const target = join(dir, '.elanous-hqstate');
      mkdirSync(target);
      writeFileSync(join(target, 'sentinel'), 'previous universe');
      const { runner, calls } = hostRunner();
      const guarded: PromoteRunner = { ...runner, run(host, script) {
        if (script.includes('s.bind(("127.0.0.1", 31415))') && !script.includes('nexus run')) {
          calls.push(script);
          return { status: 1, stdout: '', stderr: failure };
        }
        return runner.run(host, script);
      } };
      const result = promoteHq('msb1', true, guarded);
      expect(result.ok).toBe(false);
      expect(result.lines.at(-1)).toMatchObject({ step: '③ copy to promotion universe', status: 'failed' });
      expect(result.lines.at(-1)?.measurement).toContain(failure);
      expect(calls.some(s => s.includes('HQ_PROMOTE_MIRROR_TAG='))).toBe(false);
      expect(readFileSync(join(target, 'sentinel'), 'utf8')).toBe('previous universe');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('nexus health passes an explicit --tool-cwd so an isolated (non-~/.elanous) config dir can boot', () => {
  const { runner } = hostRunner();
  let script = '';
  const capture: PromoteRunner = { ...runner, run(host, command) {
    if (command.includes('nexus run')) { script = command; return { status: 0, stdout: 'health=200 port=31415 pid=42 listener_pid=42', stderr: '' }; }
    return runner.run(host, command);
  } };
  expect(promoteHq('msb1', true, capture).ok).toBe(true);
  expect(script).toContain('--config-dir "$HOME/.elanous-hqstate" nexus run --port 31415 --http-host 127.0.0.1 --tool-cwd "$HOME/.elanous-hqstate" --no-mcp');
});

test('nexus health refuses an already occupied port even when that listener returns 200', () => {
  const { runner } = hostRunner();
  let script = '';
  const capture: PromoteRunner = { ...runner, run(host, command) {
    if (command.includes('nexus run')) { script = command; return { status: 0, stdout: 'health=200 port=31415 pid=42 listener_pid=42', stderr: '' }; }
    return runner.run(host, command);
  } };
  expect(promoteHq('msb1', true, capture).ok).toBe(true);
  const dir = mkdtempSync(join(tmpdir(), 'hq-promote-port-'));
  try {
    const lsof = join(dir, 'lsof');
    const curl = join(dir, 'curl');
    const elanous = join(dir, 'elanous');
    writeFileSync(lsof, '#!/bin/sh\ncase "$*" in *-iTCP:31415*) echo 44444;; *) echo "$PPID";; esac\n');
    writeFileSync(curl, '#!/bin/sh\necho 200\n');
    writeFileSync(elanous, '#!/bin/sh\nprintf started >> "$HOME/started"\n');
    for (const file of [lsof, curl, elanous]) chmodSync(file, 0o700);
    const actual = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env, HOME: dir, PATH: `${dir}:${process.env.PATH}` } });
    expect(actual.status).not.toBe(0);
    expect(actual.stderr).toContain('port=31415 occupied or unreadable');
    expect(existsSync(join(dir, 'started'))).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('lsof silently returning 1 on every port fails the control listener before replacing HQ state', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hq-promote-lsof-silent-'));
  try {
    const lsof = join(dir, 'lsof');
    writeFileSync(lsof, '#!/bin/sh\nexit 1\n');
    chmodSync(lsof, 0o700);
    const { runner, calls } = hostRunner();
    const remote: PromoteRunner = { ...runner, run(host, command) {
      if (command.includes('s.bind(("127.0.0.1", 31415))') && !command.includes('nexus run')) {
        calls.push(command);
        const res = spawnSync('bash', ['-c', command], { encoding: 'utf8', env: { ...process.env, HOME: dir, PATH: `${dir}:${process.env.PATH}` } });
        return { status: res.status, stdout: res.stdout, stderr: res.stderr };
      }
      return runner.run(host, command);
    } };
    const result = promoteHq('msb1', true, remote);
    expect(result.lines.at(-1)).toMatchObject({ step: '③ copy to promotion universe', status: 'failed' });
    expect(result.lines.at(-1)?.measurement).toContain('lsof control listener unreadable');
    expect(calls.some(s => s.includes('HQ_PROMOTE_MIRROR_TAG='))).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('lsof exit 1 with an error never starts nexus, even if socket bind would succeed', () => {
  const { runner } = hostRunner();
  let script = '';
  const capture: PromoteRunner = { ...runner, run(host, command) {
    if (command.includes('nexus run')) { script = command; return { status: 0, stdout: 'health=200 port=31415 pid=42 listener_pid=42', stderr: '' }; }
    return runner.run(host, command);
  } };
  expect(promoteHq('msb1', true, capture).ok).toBe(true);
  const dir = mkdtempSync(join(tmpdir(), 'hq-promote-lsof-error-'));
  try {
    mkdirSync(join(dir, '.elanous-hqstate'));
    const lsof = join(dir, 'lsof');
    const elanous = join(dir, 'elanous');
    writeFileSync(lsof, '#!/bin/sh\necho "permission denied" >&2\nexit 1\n');
    writeFileSync(elanous, '#!/bin/sh\necho started > "$HOME/started"\n');
    for (const file of [lsof, elanous]) chmodSync(file, 0o700);
    const actual = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env, HOME: dir, PATH: `${dir}:${process.env.PATH}` } });
    expect(actual.status).not.toBe(0);
    expect(actual.stderr).toContain('lsof control listener unreadable: permission denied');
    expect(existsSync(join(dir, 'started'))).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// The health fixtures emulate the listener through lsof. Keep the Python bind
// probe real, but let the OS select a free port so the test can run beside HQ.
function isolateHealthBind(script: string): string {
  const bind = 's.bind(("127.0.0.1", 31415))';
  expect(script).toContain(bind);
  return script.replaceAll(bind, 's.bind(("127.0.0.1", 0))');
}

test('unhealthy response and timeout terminate the new nexus and release the port', () => {
  const { runner } = hostRunner();
  let script = '';
  const capture: PromoteRunner = { ...runner, run(host, command) {
    if (command.includes('nexus run')) { script = command; return { status: 0, stdout: 'health=200 port=31415 pid=42 listener_pid=42', stderr: '' }; }
    return runner.run(host, command);
  } };
  expect(promoteHq('msb1', true, capture).ok).toBe(true);
  for (const response of ['503', 'timeout']) {
    const dir = mkdtempSync(join(tmpdir(), 'hq-promote-health-fail-'));
    try {
      mkdirSync(join(dir, '.elanous-hqstate'));
      writeFileSync(join(dir, 'lsof'), '#!/bin/sh\ncase "$*" in *-iTCP:31415*) if [ -f "$HOME/nexus-pid" ] && kill -0 "$(cat "$HOME/nexus-pid")" 2>/dev/null; then cat "$HOME/nexus-pid"; else exit 1; fi;; *) echo "$PPID";; esac\n');
      writeFileSync(join(dir, 'elanous'), '#!/bin/sh\necho $$ > "$HOME/nexus-pid"\nexec /usr/bin/sleep 60\n');
      writeFileSync(join(dir, 'curl'), response === 'timeout' ? '#!/bin/sh\nexit 28\n' : '#!/bin/sh\necho 503\n');
      writeFileSync(join(dir, 'sleep'), '#!/bin/sh\n/usr/bin/sleep 0.01\n');
      for (const name of ['lsof', 'elanous', 'curl', 'sleep']) chmodSync(join(dir, name), 0o700);
      const actual = spawnSync('bash', ['-c', isolateHealthBind(script)], { encoding: 'utf8', timeout: 20_000,
        env: { ...process.env, HOME: dir, PATH: `${dir}:${process.env.PATH}` } });
      expect(actual.status, actual.stderr).toBe(1);
      expect(actual.stderr).toContain('nexus stopped port=31415 released');
      const pid = Number(readFileSync(join(dir, 'nexus-pid'), 'utf8').trim());
      expect(() => process.kill(pid, 0)).toThrow();
      expect(actual.stderr).toContain(response === 'timeout' ? 'health=000' : 'health=503');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('a surviving new process cannot claim an existing process health=200 after launch', () => {
  const { runner } = hostRunner();
  const dir = mkdtempSync(join(tmpdir(), 'hq-promote-race-'));
  try {
    mkdirSync(join(dir, '.elanous-hqstate'));
    const lsof = join(dir, 'lsof');
    const elanous = join(dir, 'elanous');
    const curl = join(dir, 'curl');
    writeFileSync(lsof, '#!/bin/sh\ncase "$*" in *-iTCP:31415*) if [ ! -f "$HOME/probed" ]; then touch "$HOME/probed"; exit 1; fi; echo 44444;; *) echo "$PPID";; esac\n');
    writeFileSync(elanous, '#!/bin/sh\nprintf started > "$HOME/started"\nsleep 3\n');
    writeFileSync(curl, '#!/bin/sh\nprintf 200\n');
    for (const file of [lsof, elanous, curl]) chmodSync(file, 0o700);
    const capture: PromoteRunner = { ...runner, run(host, command) {
      if (command.includes('nexus run')) {
        const res = spawnSync('bash', ['-c', isolateHealthBind(command)], { encoding: 'utf8', env: { ...process.env, HOME: dir, PATH: `${dir}:${process.env.PATH}` }, timeout: 40_000 });
        return { status: res.status, stdout: res.stdout, stderr: res.stderr };
      }
      return runner.run(host, command);
    } };
    const result = promoteHq('msb1', true, capture);
    expect(existsSync(join(dir, 'started')), result.lines.at(-1)?.measurement).toBe(true);
    expect(result.lines.at(-1)).toMatchObject({ step: '⑤ nexus health', status: 'failed' });
    expect(result.lines.some(line => line.step.startsWith('⑥'))).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30_000); // the fake nexus sleeps 3 s and the health loop sleeps 2 s per probe: wall clock, not a bound under test

test('nexus health accepts only a 200 from the spawned listener PID', () => {
  const { runner } = hostRunner();
  const dir = mkdtempSync(join(tmpdir(), 'hq-promote-owner-'));
  try {
    mkdirSync(join(dir, '.elanous-hqstate'));
    const lsof = join(dir, 'lsof');
    const elanous = join(dir, 'elanous');
    const curl = join(dir, 'curl');
    writeFileSync(lsof, '#!/bin/sh\ncase "$*" in *-iTCP:31415*) if [ ! -f "$HOME/probed" ]; then touch "$HOME/probed"; exit 1; fi; cat "$HOME/nexus-pid";; *) echo "$PPID";; esac\n');
    writeFileSync(elanous, '#!/bin/sh\necho $$ > "$HOME/nexus-pid"\nsleep 3\n');
    writeFileSync(curl, '#!/bin/sh\nprintf 200\n');
    for (const file of [lsof, elanous, curl]) chmodSync(file, 0o700);
    const capture: PromoteRunner = { ...runner, run(host, command) {
      if (command.includes('nexus run')) {
        const res = spawnSync('bash', ['-c', isolateHealthBind(command)], { encoding: 'utf8', env: { ...process.env, HOME: dir, PATH: `${dir}:${process.env.PATH}` }, timeout: 40_000 });
        return { status: res.status, stdout: res.stdout, stderr: res.stderr };
      }
      return runner.run(host, command);
    } };
    const result = promoteHq('msb1', true, capture);
    expect(result.ok, result.lines.at(-1)?.measurement).toBe(true);
    expect(result.lines.find(line => line.step === '⑤ nexus health')?.measurement).toMatch(/health=200 port=31415 pid=\d+ listener_pid=\d+/);
    expect(result.lines.at(-1)?.step).toBe('⑥ steward rescue');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('target hq update executes against a temporary home, leaving live config untouched', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hq-promote-script-'));
  try {
    mkdirSync(join(dir, '.elanous-hqcfg'));
    mkdirSync(join(dir, '.elanous-hqstate'));
    mkdirSync(join(dir, '.elanous'));
    writeFileSync(join(dir, '.elanous-hqcfg', 'config.json'), JSON.stringify({ hq: { hostName: 'MacStudioB1', arbiter: 'gcp-dream' } }));
    writeFileSync(join(dir, '.elanous-hqstate', 'config.json'), JSON.stringify({ theme: 'blue', hq: { hostName: 'mbp' } }));
    writeFileSync(join(dir, '.elanous', 'config.json'), 'live sentinel');
    const { runner } = hostRunner();
    let script = '';
    const capture: PromoteRunner = { ...runner, run(host, command) {
      if (command.includes("config['hq'] = hq")) { script = command; return { status: 0, stdout: 'hq.hostName=MacStudioB1', stderr: '' }; }
      return runner.run(host, command);
    } };
    expect(promoteHq('msb1', true, capture).ok).toBe(true);
    const actual = spawnSync('sh', ['-c', script], { encoding: 'utf8', env: { ...process.env, HOME: dir } });
    expect(actual.status, actual.stderr).toBe(0);
    expect(actual.stdout.trim()).toBe('hq.hostName=MacStudioB1');
    expect(JSON.parse(readFileSync(join(dir, '.elanous-hqstate', 'config.json'), 'utf8'))).toEqual({ theme: 'blue', hq: { hostName: 'MacStudioB1', arbiter: 'gcp-dream' } });
    expect(statSync(join(dir, '.elanous-hqstate', 'config.json')).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(dir, '.elanous', 'config.json'), 'utf8')).toBe('live sentinel');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('real CLI accepts mshq for the Joosungui-MacStudio host without invoking remote writes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hq-promote-cli-'));
  try {
    const fake = join(dir, 'ssh');
    const log = join(dir, 'commands');
    const configDir = join(dir, 'config');
    mkdirSync(configDir);
    writeFileSync(join(configDir, 'config.json'), JSON.stringify({ hq: { arbiter: 'gcp-dream' } }));
    writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$*" >> "$HQ_FAKE_LOG"\ncase "$*" in\n *'date +%s && echo ----'*) printf '1000000\\n----\\n{"holder":"Joosungui-MacStudio","generation":7,"acquiredAt":999000,"renewedAt":999999,"ttlSeconds":1500}\\n';;\n *'HQ_PROMOTE_MAX_AGE_SECONDS='*) printf '%s\\n' '{"ok":true,"tag":"20261201-063109","ageSeconds":60,"maxAgeSeconds":1800,"stale":false,"dbs":1,"dbsOk":1,"bad":[],"lint":0}';;\n *'hq promote --help'*) echo host=Joosungui-MacStudio;;\n *) echo OK;;\nesac\n`);
    chmodSync(fake, 0o700);
    const cli = spawnSync('bun', [join(import.meta.dir, '../../bin/elanous.mjs'), '--test', '--config-dir', configDir, 'hq', 'promote', '--to', 'mshq', '--json'], {
      encoding: 'utf8', timeout: 60_000, env: { ...process.env, HOME: dir, PATH: `${dir}:${process.env.PATH}`, HQ_FAKE_LOG: log },
    });
    expect(cli.status, cli.stderr).toBe(0);
    const report = JSON.parse(cli.stdout.trim().split('\n').at(-1)!);
    expect(report.lines.map((line: { step: string }) => line.step[0]).filter((step: string) => '①②③④⑤⑥'.includes(step)))
      .toEqual(['①', '②', '③', '④', '⑤', '⑥']);
    expect(readFileSync(log, 'utf8')).not.toMatch(/HQ_PROMOTE_MIRROR_TAG=|mkdtemp|nexus run|steward mode rescue/);
    expect(report.apply).toBe(false);
    const absent = join(dir, 'absent');
    writeFileSync(fake, readFileSync(fake, 'utf8').replace('"holder":"Joosungui-MacStudio"', '"holder":"MacBookProM5"'));
    const denied = spawnSync('bun', [join(import.meta.dir, '../../bin/elanous.mjs'), '--test', '--config-dir', configDir, 'hq', 'promote', '--to', 'mshq', '--apply', '--json'], {
      encoding: 'utf8', timeout: 60_000, env: { ...process.env, HOME: dir, PATH: `${dir}:${process.env.PATH}`, HQ_FAKE_LOG: absent },
    });
    expect(denied.status).toBe(1);
    expect(JSON.parse(denied.stdout.trim().split('\n').at(-1)!).lines.at(-1)).toMatchObject({ step: '① lease', status: 'failed' });
    expect(readFileSync(absent, 'utf8')).not.toMatch(/HQ_PROMOTE_MIRROR_TAG=|mkdtemp|nexus run|steward mode rescue/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);

test('default SSH runner retains shell quotes and newlines in the remote script', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hq-remote-bash-'));
  const oldPath = process.env.PATH;
  try {
    const ssh = join(dir, 'ssh');
    writeFileSync(ssh, '#!/bin/sh\nshift 3\nexec sh -c "$1"\n');
    chmodSync(ssh, 0o700);
    process.env.PATH = `${dir}:${oldPath}`;
    const result = defaultPromoteRunner().run('msb1', `printf '%s\\n' 'quoted value'\nprintf '%s\\n' second`);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('quoted value\nsecond\n');
  } finally { process.env.PATH = oldPath; rmSync(dir, { recursive: true, force: true }); }
});

test('host is data, not shell syntax', () => {
  const { runner, calls } = hostRunner();
  expect(() => promoteHq('msb1; touch /tmp/unsafe', true, runner)).toThrow('invalid host');
  expect(calls).toHaveLength(0);
});

test('a second --apply on the same host is refused before copy, and a finished apply releases the host lock', () => {
  const { runner, calls } = hostRunner();
  expect(promoteHq('msb1', true, runner).ok).toBe(true);
  expect(calls.at(-1)).toBe(promoteLockRelease);
  expect(calls.some(c => c.startsWith(promoteLockAcquire))).toBe(true);
  const held: PromoteRunner = { ...runner, run(host, script) {
    if (script.startsWith(promoteLockAcquire)) return { status: 1, stdout: '', stderr: 'promote lock held: 4242 2026-10-04T10:00:00Z' };
    return runner.run(host, script);
  } };
  calls.length = 0;
  const refused = promoteHq('msb1', true, held);
  expect(refused.ok).toBe(false);
  expect(refused.lines.at(-1)).toMatchObject({ step: '③ copy to promotion universe', status: 'failed' });
  expect(refused.lines.at(-1)?.measurement).toContain('promote lock held');
  expect(calls.some(c => c.includes('HQ_PROMOTE_MIRROR_TAG='))).toBe(false);
  expect(calls).not.toContain(promoteLockRelease); // the other apply still owns it
});

test('the host lock is exclusive in a real shell until released', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hq-promote-lock-'));
  try {
    const sh = (script: string) => spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env, HOME: dir } });
    expect(sh(promoteLockAcquire).status).toBe(0);
    const second = sh(promoteLockAcquire);
    expect(second.status).toBe(1);
    expect(second.stderr).toContain('promote lock held:');
    expect(sh(promoteLockRelease).status).toBe(0);
    expect(sh(promoteLockAcquire).status).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a failed health check also stops grandchildren of the new nexus', () => {
  const { runner } = hostRunner();
  let script = '';
  const capture: PromoteRunner = { ...runner, run(host, command) {
    if (command.includes('nexus run')) { script = command; return { status: 0, stdout: 'health=200 port=31415 pid=42 listener_pid=42', stderr: '' }; }
    return runner.run(host, command);
  } };
  expect(promoteHq('msb1', true, capture).ok).toBe(true);
  const dir = mkdtempSync(join(tmpdir(), 'hq-promote-tree-'));
  let grandchild = 0;
  try {
    mkdirSync(join(dir, '.elanous-hqstate'));
    writeFileSync(join(dir, 'lsof'), '#!/bin/sh\ncase "$*" in *-iTCP:31415*) exit 1;; *) echo "$PPID";; esac\n');
    writeFileSync(join(dir, 'elanous'), '#!/bin/sh\n( /bin/sleep 60 & echo $! > "$HOME/grandchild-pid"; wait ) &\nexec /bin/sleep 60\n');
    writeFileSync(join(dir, 'curl'), '#!/bin/sh\necho 503\n');
    writeFileSync(join(dir, 'sleep'), '#!/bin/sh\n/bin/sleep 0.05\n');
    for (const name of ['lsof', 'elanous', 'curl', 'sleep']) chmodSync(join(dir, name), 0o700);
    const actual = spawnSync('bash', ['-c', isolateHealthBind(script)], { encoding: 'utf8', timeout: 20_000,
      env: { ...process.env, HOME: dir, PATH: `${dir}:${process.env.PATH}` } });
    expect(actual.status, actual.stderr).toBe(1);
    grandchild = Number(readFileSync(join(dir, 'grandchild-pid'), 'utf8').trim());
    expect(grandchild).toBeGreaterThan(0);
    let alive = true;
    for (let i = 0; i < 50 && alive; i++) {
      try { process.kill(grandchild, 0); spawnSync('/bin/sleep', ['0.05']); } catch { alive = false; }
    }
    expect(alive).toBe(false);
  } finally {
    if (grandchild > 0) { try { process.kill(grandchild); } catch { /* already gone */ } }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('promoteServices rotates the GUARDIAN-delegated signer after a successful promote: done · skipped when never delegated · failed surfaces stderr', () => {
  const ctx = { to: 'msb1', direction: 'promote' as const, dryRun: false, runId: 'r1' };
  for (const [signerRun, expectSuffix] of [
    [{ status: 0, stdout: '{}', stderr: '' }, 'signer-rotate-guardian:done'],
    [{ status: 1, stdout: '', stderr: 'CREDENTIAL_OWNER_NOT_GUARDIAN_DELEGATED' }, 'signer-rotate-guardian:skipped(not-delegated)'],
  ] as const) {
    const { runner } = hostRunner();
    const wrapped: PromoteRunner = { ...runner, run(host, script) {
      if (script.includes('signer rotate-guardian')) return signerRun;
      return runner.run(host, script);
    } };
    const result = defaultHqMovePorts(wrapped).promoteServices(ctx) as HqMoveStepOutcome;
    expect(result.ok).toBe(true);
    expect(result.measurement).toContain(expectSuffix);
  }
  const { runner } = hostRunner();
  const failing: PromoteRunner = { ...runner, run(host, script) {
    if (script.includes('signer rotate-guardian')) return { status: 1, stdout: '', stderr: 'ECONNREFUSED ssh to msb1' };
    return runner.run(host, script);
  } };
  const failed = defaultHqMovePorts(failing).promoteServices(ctx) as HqMoveStepOutcome;
  expect(failed.ok).toBe(false);
  expect(failed.measurement).toContain('signer-rotate-guardian:failed');
  expect(failed.measurement).toContain('ECONNREFUSED');
});

test('12-05 promotion keeps every local secret name and the sealed vault', () => {
  const home = mirrorHome();
  try {
    const target = join(home.dir, '.elanous-hqstate');
    mkdirSync(join(target, 'vault'), { recursive: true });
    const names = ['FAKE_BOT_TOKEN', 'FAKE_OTHER_TOKEN'];
    writeFileSync(join(target, 'secrets.json'), JSON.stringify({
      version: 1, syncGeneration: 7, secrets: Object.fromEntries(names.map(name => [name, 'fake-canary'])),
    }), { mode: 0o600 });
    writeFileSync(join(target, 'secret-sync.generation'), '7\n');
    writeFileSync(join(target, 'vault', 'sealed'), 'test-envelope');
    writeFileSync(join(home.mirror, 'secrets.json'), '{"version":1,"secrets":{"STALE":"fake-stale"}}');
    const result = promoteHq(STANDBY, true, realMirrorRunner(home.env));
    expect(result.ok, formatPromote(result)).toBe(true);
    expect(Object.keys(JSON.parse(readFileSync(join(target, 'secrets.json'), 'utf8')).secrets)).toEqual(names);
    expect(existsSync(join(target, 'vault', 'sealed'))).toBe(true);
    expect(readFileSync(join(target, 'secret-sync.generation'), 'utf8').trim()).toBe('7');
    expect(statSync(join(target, 'secrets.json')).mode & 0o777).toBe(0o600);
    expect(formatPromote(result)).not.toContain('fake-canary');
  } finally { rmSync(home.dir, { recursive: true, force: true }); }
});

test('promotion during sync stops before the swap and refuses a stale store after the lock clears', () => {
  const home = mirrorHome();
  try {
    const target = join(home.dir, '.elanous-hqstate');
    mkdirSync(target);
    const lock = join(target, 'secrets.json.lock');
    writeFileSync(lock, String(process.pid));
    writeFileSync(join(target, 'secret-sync.generation'), '8\n');
    writeFileSync(join(target, 'secrets.json'), '{"version":1,"syncGeneration":7,"secrets":{"FAKE_BOT_TOKEN":"fake-canary"}}');
    const busy = promoteHq(STANDBY, true, realMirrorRunner(home.env));
    expect(busy.lines.at(-1)?.measurement).toContain('secret store is busy');
    expect(existsSync(lock)).toBe(true);
    unlinkSync(lock);
    const stale = promoteHq(STANDBY, true, realMirrorRunner(home.env));
    expect(stale.lines.at(-1)?.measurement).toContain('final sync required');
    expect(existsSync(join(target, 'secrets.json'))).toBe(true);
    expect(existsSync(join(target, 'release'))).toBe(false);
    expect(existsSync(lock)).toBe(false);
  } finally { rmSync(home.dir, { recursive: true, force: true }); }
});

test.skipIf(Boolean(missingVaultTools))('T1 backs up inline config secrets while promotion preserves the existing target config' + vaultTestSkipReason, () => {
  const home = mirrorHome();
  try {
    const target = join(home.dir, '.elanous-hqstate');
    mkdirSync(target);
    const localValue = 'fixture-local';
    const vaultValue = 'fixture-source';
    writeFileSync(join(target, 'config.json'), JSON.stringify({
      telegram: { enabled: false, botToken: localValue, localOnly: true },
      workspaceKey: 'stale-route', repoPath: '/target/local-repo', targetOnly: true,
    }));
    const source = join(home.dir, 'source');
    renameSync(home.mirror, source);
    const vault = createHqConfigVaultFixture(home.dir, source);
    const workspaceKey = 'public-routing-key';
    writeFileSync(join(source, 'config.json'), JSON.stringify({
      telegram: { enabled: true, botToken: vaultValue, channels: [{ name: 'main', botToken: vaultValue }] },
      'fixture/~': { password: vaultValue },
      workspaceKey, repoPath: '/source/repo', cwd: '/home/host-b/tools', label: '/home/host-b-extra/tools',
    }));
    const graph = join(home.dir, 'backup-graph.json');
    writeFileSync(graph, JSON.stringify([
      { host: 'host-a', path: 'release/features.sqlite', tags: ['backup', 't1', 'sqlite'] },
      { host: 'host-a', path: 'federation.yaml', tags: ['backup', 't1', 'path'] },
    ]));
    const standby = join(home.dir, 'standby');
    const lintLog = join(home.dir, 'backup-lint.log');
    const lint = join(home.dir, 'bin', 'eln');
    // The backup invokes eln, not the promotion fixture's elanous executable.
    writeFileSync(lint, '#!/bin/sh\n[ "$1 $2 $3 $5" = "federation lint --file --json" ] || exit 1\nprintf "%s %s %s %s\\n" "$1" "$2" "$3" "$5" > "$HQ_TEST_LINT_LOG"\nprintf "[]\\n"\n');
    chmodSync(lint, 0o700);
    const backup = vault.backup({
      ...home.env, HOME: '/home/host-b', HQ_BACKUP_SRC: source, HQ_BACKUP_GRAPH_FILE: graph,
      HQ_BACKUP_LOCAL_MODE: '1', HQ_BACKUP_WORK: join(home.dir, 'work'), HQ_TEST_LINT_LOG: lintLog,
      HQ_BACKUP_STANDBY_ROOT: standby, HQ_BACKUP_MIRROR: home.mirror,
    });
    expect(backup.status, backup.stderr).toBe(0);
    expect(readFileSync(lintLog, 'utf8')).toBe('federation lint --file --json\n');
    const mirrorText = readFileSync(join(home.mirror, 'config.redacted.json'), 'utf8');
    expect(mirrorText.includes(vaultValue)).toBe(false);
    expect(JSON.parse(mirrorText).cwd).toBe('/home/host-b/tools');
    expect(existsSync(join(home.mirror, 'config-secrets.json.age'))).toBe(false);
    expect(existsSync(join(target, 'secrets.json'))).toBe(false);
    const archive = join(standby, 't1/latest/config-secrets.json.age');
    expect(readFileSync(archive).includes(vaultValue)).toBe(false);
    const restore = vault.restore(archive, target, home.env);
    expect(restore.status, restore.stderr).toBe(0);
    const result = promoteHq(STANDBY, true, realMirrorRunner(home.env));
    expect(result.ok, formatPromote(result)).toBe(true);
    expect(JSON.parse(readFileSync(join(target, 'config.json'), 'utf8'))).toEqual({
      telegram: { enabled: false, botToken: localValue, localOnly: true },
      workspaceKey: 'stale-route', repoPath: '/target/local-repo', targetOnly: true,
    });
    // Exercise the original vault-restore path too: target preservation must not
    // mask a regression when a fresh standby has no config of its own.
    renameSync(join(target, 'config.json'), join(home.dir, 'saved-target-config.json'));
    const freshResult = promoteHq(STANDBY, true, realMirrorRunner(home.env));
    expect(freshResult.ok, formatPromote(freshResult)).toBe(true);
    const freshConfig = JSON.parse(readFileSync(join(target, 'config.json'), 'utf8'));
    expect(freshConfig.telegram.enabled).toBe(true);
    expect(freshConfig.telegram.botToken).toBe(vaultValue);
    expect(freshConfig.telegram.channels[0].botToken).toBe(vaultValue);
    expect(freshConfig['fixture/~'].password).toBe(vaultValue);
    expect([backup.stdout, backup.stderr, restore.stdout, restore.stderr, formatPromote(result), formatPromote(freshResult)]
      .every(output => !output.includes(localValue) && !output.includes(vaultValue))).toBe(true);
  } finally { rmSync(home.dir, { recursive: true, force: true }); }
});

test('promotion refuses both configs missing without changing target state', () => {
  const home = mirrorHome();
  try {
    unlinkSync(join(home.mirror, 'config.redacted.json'));
    const target = join(home.dir, '.elanous-hqstate');
    mkdirSync(target);
    writeFileSync(join(target, 'sentinel'), 'original');
    const result = promoteHq(STANDBY, true, realMirrorRunner(home.env));
    expect(result.ok).toBe(false);
    const measurement = result.lines.at(-1)?.measurement;
    expect(measurement?.startsWith('config-missing-both')).toBe(true);
    expect(measurement).toContain(' · 해소 = DR 어댑터 config 문(대상 config 를 넣고 다시 승격)');
    expect(readFileSync(join(target, 'sentinel'), 'utf8')).toBe('original');
    expect(existsSync(join(target, 'config.json'))).toBe(false);
  } finally { rmSync(home.dir, { recursive: true, force: true }); }
});

test.each([false, true])('older mirror preserves the config and checks Telegram enabled=%s before warning', (enabled) => {
  const home = mirrorHome();
  try {
    unlinkSync(join(home.mirror, 'config.redacted.json'));
    const target = join(home.dir, '.elanous-hqstate');
    mkdirSync(target);
    const localConfig = JSON.stringify({ owner: 'target', telegram: { enabled } });
    writeFileSync(join(target, 'config.json'), localConfig);
    const result = promoteHq(STANDBY, true, realMirrorRunner(home.env));
    expect(result.ok, formatPromote(result)).toBe(true);
    const warning = result.lines.find(line => line.step === 'config-redacted-missing');
    expect(warning?.measurement).toBe(enabled ? undefined : 'telegram off until vault restore');
    expect(readFileSync(join(target, 'config.json'), 'utf8')).toBe(localConfig);
  } finally { rmSync(home.dir, { recursive: true, force: true }); }
});

test('promotion restores an omitted Telegram bot token from the catalogued vault entry', () => {
  const home = mirrorHome();
  try {
    const target = join(home.dir, '.elanous-hqstate');
    mkdirSync(target);
    const fixtureValue = 'fixture-restored';
    writeFileSync(join(target, 'secrets.json'), JSON.stringify({ version: 1, secrets: { ELANOUS_TELEGRAM_BOT_TOKEN: fixtureValue } }));
    writeFileSync(join(home.mirror, 'config.redacted.json'), '{"telegram":{"enabled":true}}');
    const result = promoteHq(STANDBY, true, realMirrorRunner(home.env));
    expect(result.ok, formatPromote(result)).toBe(true);
    const config = JSON.parse(readFileSync(join(target, 'config.json'), 'utf8'));
    expect(config.telegram.botToken === fixtureValue).toBe(true);
    expect(formatPromote(result).includes(fixtureValue)).toBe(false);
  } finally { rmSync(home.dir, { recursive: true, force: true }); }
});

test('promotion refuses an enabled Telegram config without restored secrets or with inline credentials', () => {
  const home = mirrorHome();
  try {
    const redacted = join(home.mirror, 'config.redacted.json');
    const target = join(home.dir, '.elanous-hqstate');
    mkdirSync(target);
    const assertRefused = (reason: string, hint?: string) => {
      const result = promoteHq(STANDBY, true, realMirrorRunner(home.env));
      const measurement = result.lines.at(-1)?.measurement;
      expect(measurement?.startsWith(reason)).toBe(true);
      if (hint) expect(measurement).toContain(hint);
      expect(result.ok).toBe(false);
      expect(existsSync(join(target, 'config.json'))).toBe(false);
      expect(existsSync(join(target, 'release'))).toBe(false);
    };
    const hint = ' · 해소 = DR 어댑터 config 문(대상 config 또는 금고 항목을 넣고 다시 승격)';
    writeFileSync(redacted, '{"telegram":{"enabled":true}}');
    assertRefused('config-secret-unresolved:/tabs/telegram:1/tokenRef', hint);
    writeFileSync(redacted, '{"telegram":{"enabled":true,"botToken":"<redacted>"}}');
    assertRefused('config-secret-unresolved:/telegram/botToken', hint);
    writeFileSync(redacted, '{"telegram":{"enabled":true,"channels":[{"botToken":"fixture-value"}]}}');
    assertRefused('promotion redacted config contains inline credential fields');
  } finally { rmSync(home.dir, { recursive: true, force: true }); }
});

function standbyUnitPromotion(mode: 'missing' | 'install' | 'ready' | 'incomplete', apply = true) {
  const { runner } = hostRunner();
  const installed = new Set<string>();
  let leaseCalls = 0;
  let writes = 0;
  const result = promoteHq('msb1', apply, {
    lease() {
      leaseCalls++;
      return runner.lease();
    },
    run(host, script) {
      const label = script.match(/com\.elanous\.[\w-]+\.service/)?.[0] ?? '';
      const reply = (status: number, stdout = '', stderr = '') => ({ status, stdout, stderr });
      if (script.includes('unsupported service platform') || (label && script.startsWith('test -f'))) {
        return reply(mode === 'ready' || installed.has(label) ? 0 : 1);
      }
      if (script.includes('uname -s')) return reply(0, '/tmp/host-b\nLinux');
      if (script.startsWith('mkdir -p') && label) {
        writes++;
        if (mode === 'missing') return reply(1, '', 'read-only filesystem');
        if (mode !== 'incomplete' || label !== 'com.elanous.telegram.service') installed.add(label);
        return reply(0);
      }
      return runner.run(host, script);
    },
  }, { checkStandbyPlists: true });
  return { result, leaseCalls, writes };
}

test('a missing standby unit blocks the lease stage when installation fails', () => {
  const { result, leaseCalls, writes } = standbyUnitPromotion('missing');
  expect(leaseCalls).toBe(0);
  expect(writes).toBe(4);
  expect(result.ok).toBe(false);
  expect(result.lines).toContainEqual(expect.objectContaining({ step: '⑧a standby service plists', status: 'failed' }));
});

test('standby units are rechecked before proceeding, and an already complete inventory is left alone', () => {
  const installed = standbyUnitPromotion('install');
  expect(installed.result.ok).toBe(true);
  expect(installed.leaseCalls).toBeGreaterThan(0);
  expect(installed.writes).toBe(4);
  expect(installed.result.lines).toContainEqual(expect.objectContaining({ step: '⑧a install standby service plists', status: 'done' }));
  const ready = standbyUnitPromotion('ready');
  expect(ready.result.ok).toBe(true);
  expect(ready.leaseCalls).toBeGreaterThan(0);
  expect(ready.writes).toBe(0);
});

test('installer success cannot override incomplete verification, and dry-run does not install', () => {
  const incomplete = standbyUnitPromotion('incomplete');
  expect(incomplete.result.ok).toBe(false);
  expect(incomplete.leaseCalls).toBe(0);
  expect(incomplete.result.lines).toContainEqual(expect.objectContaining({ step: '⑧a standby service plists', status: 'failed', measurement: expect.stringContaining('plists=3/4') }));
  const dry = standbyUnitPromotion('missing', false);
  expect(dry.result.ok).toBe(false);
  expect(dry.writes).toBe(0);
  expect(dry.leaseCalls).toBe(0);
});

// Enabled Telegram requires a token from the restored vault when no target config exists.
test('promotion uses mirrored redacted telegram config when no target config exists', () => {
  const home = mirrorHome();
  try {
    mkdirSync(join(home.dir, '.elanous'));
    const target = join(home.dir, '.elanous-hqstate');
    mkdirSync(target);
    writeFileSync(join(target, 'secrets.json'), JSON.stringify({
      version: 1, secrets: { ELANOUS_TELEGRAM_BOT_TOKEN: 'fixture-restored' },
    }));
    writeFileSync(join(home.mirror, 'config.redacted.json'), JSON.stringify({ telegram: { enabled: true } }));
    const result = promoteHq(STANDBY, true, realMirrorRunner(home.env));
    expect(result.ok, formatPromote(result)).toBe(true);
    expect(JSON.parse(readFileSync(join(home.dir, '.elanous-hqstate', 'config.json'), 'utf8')).telegram.enabled).toBe(true);
  } finally { rmSync(home.dir, { recursive: true, force: true }); }
});

// A matching redacted mirror leaves the enabled target config and its local token intact.
test('promotion preserves existing target config and fails closed without any config', () => {
  const home = mirrorHome();
  try {
    const target = join(home.dir, '.elanous-hqstate');
    mkdirSync(target);
    const existing = { telegram: { enabled: true, botToken: 'fixture-local' } };
    writeFileSync(join(target, 'config.json'), JSON.stringify(existing));
    writeFileSync(join(home.mirror, 'config.redacted.json'), '{"telegram":{"enabled":true}}');
    const result = promoteHq(STANDBY, true, realMirrorRunner(home.env));
    expect(result.ok, formatPromote(result)).toBe(true);
    expect(JSON.parse(readFileSync(join(target, 'config.json'), 'utf8'))).toEqual(existing);
    rmSync(join(target, 'config.json'));
    rmSync(join(home.mirror, 'config.redacted.json'));
    const missing = promoteHq(STANDBY, true, realMirrorRunner(home.env));
    expect(missing.ok).toBe(false);
    expect(existsSync(join(target, 'config.json'))).toBe(false);
  } finally { rmSync(home.dir, { recursive: true, force: true }); }
});

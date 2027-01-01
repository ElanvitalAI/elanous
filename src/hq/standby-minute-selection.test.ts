import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveDrillIo, minuteMirrorStandby } from './standby-readiness-live.js';
import { loadHqReadinessPolicy } from './standby-policy.js';
import { liveReadinessIo } from './standby-readiness-live.js';

test('selection reads the mirror under the remote home, including spaces', () => {
  const root = mkdtempSync(join(tmpdir(), 'standby-remote-'));
  try {
    const home = join(root, 'remote home');
    const mirror = join(home, '.elanous-hqstate-mirror');
    mkdirSync(mirror, { recursive: true });
    writeFileSync(join(mirror, '.mirror-applied'), '12345\n');
    const sources = { configDir: root, env: { HQ_BACKUP_PEER: 'first' }, userConfigStandby: () => undefined };
    const selection = minuteMirrorStandby(root, now, sources, (_peer, script) => {
      const result = spawnSync('bash', ['-c', script], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
      return { status: result.status, stdout: result.stdout };
    });
    expect(selection.peer).toBe('first');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('drill rechecks the remote mirror before promotion and refuses a vanished stamp', () => {
  const root = mkdtempSync(join(tmpdir(), 'standby-recheck-'));
  try {
    const home = join(root, 'remote home');
    const mirror = join(home, '.elanous-hqstate-mirror');
    const stamp = join(mirror, '.mirror-applied');
    mkdirSync(mirror, { recursive: true });
    writeFileSync(stamp, '12345\n');
    const script = join(root, 'switch.sh');
    writeFileSync(script, 'switch');
    let promotions = 0;
    const remote = (_peer: string, command: string) => {
      const result = spawnSync('bash', ['-c', command], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
      return { status: result.status, stdout: result.stdout };
    };
    const io = liveDrillIo({ stateRoot: root, ledgerDir: root, simScript: script }, { incidentOwner: 'OP' }, {
      now, peerSources: { configDir: root, env: { HQ_BACKUP_PEER: 'first' }, userConfigStandby: () => undefined },
      ssh: remote, promote: () => { promotions++; return 'promoted'; },
    });
    expect(io.peer).toBe('first');
    expect(io.promote()).toBe('promoted');
    rmSync(stamp);
    expect(io.promote()).toBe('selected standby mirror no longer readable');
    expect(promotions).toBe(1);
    expect(io.selectionChecks).toContain('first=mirror no longer readable');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const now = new Date('2026-12-27T05:30:00Z');
const remote = (peer: string) => ({ status: 0, stdout: peer === 'first' ? '12345' : '' });

test('a broken same-minute selection fails closed and the next minute can select again', () => {
  const root = mkdtempSync(join(tmpdir(), 'standby-minute-'));
  try {
    const dir = join(root, 'hq-standby', 'selections'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${Math.floor(now.getTime() / 60000)}.json`), '{');
    const sources = { configDir: root, env: { HQ_BACKUP_PEER: 'first' }, userConfigStandby: () => undefined };
    expect(minuteMirrorStandby(root, now, sources, remote)).toEqual({ peer: null, checks: ['standby selection unavailable'] });
    expect(minuteMirrorStandby(root, new Date(now.getTime() + 60000), sources, remote).peer).toBe('first');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('two processes racing with different observations publish one shared selection', async () => {
  const root = mkdtempSync(join(tmpdir(), 'standby-race-'));
  try {
    const module = join(import.meta.dir, 'standby-readiness-live.ts');
    const program = `import { minuteMirrorStandby } from ${JSON.stringify(module)};
      const [root, target] = process.argv.slice(1);
      const remote = (peer) => ({ status: 0, stdout: peer === target ? '12345' : '' });
      const sources = { configDir: root, env: { HQ_BACKUP_PEER: target }, userConfigStandby: () => undefined };
      console.log(JSON.stringify(minuteMirrorStandby(root, new Date('2026-12-27T05:30:00Z'), sources, remote)));`;
    const a = Bun.spawn(['bun', '-e', program, root, 'first'], { stdout: 'pipe', stderr: 'pipe' });
    const b = Bun.spawn(['bun', '-e', program, root, 'second'], { stdout: 'pipe', stderr: 'pipe' });
    const [outA, outB, codeA, codeB] = await Promise.all([new Response(a.stdout).text(), new Response(b.stdout).text(), a.exited, b.exited]);
    expect([codeA, codeB]).toEqual([0, 0]);
    const left = JSON.parse(outA); const right = JSON.parse(outB);
    expect(left).toEqual(right);
    expect(['first', 'second']).toContain(left.peer);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('readiness probe reads the remote mirror stamp under spaces and rejects non-integer or missing stamps', () => {
  const root = mkdtempSync(join(tmpdir(), 'standby-ready-probe-'));
  try {
    const home = join(root, 'remote home');
    const mirror = join(home, '.elanous-hqstate-mirror');
    const stamp = join(mirror, '.mirror-applied');
    mkdirSync(mirror, { recursive: true });
    writeFileSync(stamp, '12345\n');
    const remote = (_peer: string, command: string) => {
      const result = spawnSync('bash', ['-c', command], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
      return { status: result.status, stdout: result.stdout };
    };
    const io = liveReadinessIo({ stateRoot: root, ledgerDir: root }, loadHqReadinessPolicy(), now, {
      dryRun: true,
      peerSources: { configDir: root, env: { HQ_BACKUP_PEER: 'first' }, userConfigStandby: () => undefined },
      ssh: remote,
    });
    expect(io.peer).toBe('first');
    expect(io.probeMirrorAppliedSec()).toBe(12345);
    writeFileSync(stamp, '1e5\n');
    expect(io.probeMirrorAppliedSec()).toBeNull();
    writeFileSync(stamp, '12.5\n');
    expect(io.probeMirrorAppliedSec()).toBeNull();
    writeFileSync(stamp, '0\n');
    expect(io.probeMirrorAppliedSec()).toBeNull();
    rmSync(stamp);
    expect(io.probeMirrorAppliedSec()).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { runDrill } from './standby-readiness.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveDrillIo, liveReadinessIo, type StandbyPeerSources } from './standby-readiness-live.js';
import { loadHqReadinessPolicy } from './standby-policy.js';

// Compiled in both the root and PWA environments: Next makes ProcessEnv.NODE_ENV required.
const emptyIsolatedEnvIsAccepted: { env: {} } extends StandbyPeerSources ? true : false = true;
test('standby sources accept an empty isolated environment', () => {
  expect(emptyIsolatedEnvIsAccepted).toBe(true);
});

test('same minute preserves the selected standby when observations change', () => {
  const root = mkdtempSync(join(tmpdir(), 'standby-minute-'));
  try {
    writeFileSync(join(root, 'federation.yaml'), 'hq:\n  authorityLocation: primary\n  standby:\n    cloud: first\n    warm: second\n');
    const peerSources = { env: {}, configDir: root, userConfigStandby: () => undefined };
    const paths = { stateRoot: root, ledgerDir: root, simScript: join(root, 'switch.sh') };
    const policy = loadHqReadinessPolicy();
    let firstOnline = false;
    const remote = (peer: string) => peer === 'first' && !firstOnline ? { status: 255, stdout: '' } : { status: 0, stdout: '1798286400 applied' };
    const now = new Date();
    const ready = liveReadinessIo(paths, policy, now, { peerSources, ssh: remote });
    firstOnline = true;
    const drill = liveDrillIo(paths, policy, { peerSources, ssh: remote, now });
    expect(ready.peer).toBe('second');
    expect(drill.peer).toBe('second');
    const afterExpiry = liveDrillIo(paths, policy, { peerSources, ssh: remote, now: new Date(now.getTime() + 60_000) });
    expect(afterExpiry.peer).toBe('first');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a selected standby that loses its mirror fails without promotion', () => {
  const root = mkdtempSync(join(tmpdir(), 'standby-lost-'));
  try {
    const now = new Date('2026-12-26T12:00:00Z');
    const paths = { stateRoot: root, ledgerDir: root, simScript: join(root, 'switch.sh') };
    let online = true;
    const remote = () => online ? { status: 0, stdout: '1798286400 applied' } : { status: 255, stdout: '' };
    const policy = loadHqReadinessPolicy();
    liveReadinessIo(paths, policy, now, { peer: 'second', ssh: remote });
    online = false;
    const io = liveDrillIo(paths, policy, { peer: 'first', ssh: remote, now });
    const result = runDrill({ ...io, get selectionDetail() { return io.selectionDetail; }, mail: () => {} }, now);
    expect(result.result).toBe('FAIL');
    expect(result.row).toContain('standby=second');
    expect(result.row).toContain('recheck:second=unreachable');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('corrupt published selection fails closed and a crashed temporary writer does not block a new minute', () => {
  const root = mkdtempSync(join(tmpdir(), 'standby-corrupt-'));
  try {
    const now = new Date('2026-12-26T12:00:00Z');
    const dir = join(root, 'hq-standby', 'selection-minutes');
    mkdirSync(join(dir, '.pending-crashed'), { recursive: true });
    writeFileSync(join(dir, `${Math.floor(now.getTime() / 60_000)}.json`), '{broken');
    const paths = { stateRoot: root, ledgerDir: root, simScript: join(root, 'switch.sh') };
    const remote = () => ({ status: 0, stdout: '1798286400 applied' });
    const policy = loadHqReadinessPolicy();
    const bad = liveDrillIo(paths, policy, { peer: 'first', ssh: remote, now });
    expect(bad.peer).toBeNull();
    expect(bad.selectionDetail).toBe('selection=unreadable-record');
    const recovered = liveDrillIo(paths, policy, { peer: 'first', ssh: remote, now: new Date(now.getTime() + 60_000) });
    expect(recovered.peer).toBe('first');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('shadow readiness cannot choose the live drill standby', () => {
  const root = mkdtempSync(join(tmpdir(), 'standby-shadow-'));
  try {
    const now = new Date('2026-12-26T12:00:00Z');
    const paths = { stateRoot: root, ledgerDir: root, simScript: join(root, 'switch.sh') };
    const remote = () => ({ status: 0, stdout: '1798286400 applied' });
    const policy = loadHqReadinessPolicy();
    expect(liveReadinessIo(paths, policy, now, { peer: 'first', ssh: remote, dryRun: true }).peer).toBe('first');
    expect(liveDrillIo(paths, policy, { peer: 'second', ssh: remote, now }).peer).toBe('second');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('two concurrent processes publish one complete choice', async () => {
  const root = mkdtempSync(join(tmpdir(), 'standby-race-'));
  try {
    const moduleUrl = pathToFileURL(join(import.meta.dir, 'standby-readiness-live.ts')).href;
    const policyUrl = pathToFileURL(join(import.meta.dir, 'standby-policy.ts')).href;
    const script = `
      import { existsSync, writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      import { liveDrillIo, liveReadinessIo } from ${JSON.stringify(moduleUrl)};
      import { loadHqReadinessPolicy } from ${JSON.stringify(policyUrl)};
      const [root, peer] = process.argv.slice(1);
      const now = new Date('2026-12-26T12:00:00Z');
      const paths = { stateRoot: root, ledgerDir: root, simScript: join(root, 'switch.sh') };
      const remote = () => {
        writeFileSync(join(root, peer), 'ready');
        const end = Date.now() + 5000;
        while (!existsSync(join(root, peer === 'first' ? 'second' : 'first'))) {
          if (Date.now() > end) throw Error('barrier timeout');
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
        }
        return { status: 0, stdout: '1798286400 applied' };
      };
      const policy = loadHqReadinessPolicy();
      const io = peer === 'first' ? liveReadinessIo(paths, policy, now, { peer, ssh: remote }) : liveDrillIo(paths, policy, { peer, ssh: remote, now });
      console.log(JSON.stringify({peer: io.peer}));`;
    const children = ['first', 'second'].map(peer => Bun.spawn([process.execPath, '-e', script, root, peer], { stdout: 'pipe', stderr: 'pipe' }));
    const results = await Promise.all(children.map(async child => ({ code: await child.exited, out: await new Response(child.stdout).text(), err: await new Response(child.stderr).text() })));
    expect(results.map(r => [r.code, r.err])).toEqual([[0, ''], [0, '']]);
    const peers = results.map(r => JSON.parse(r.out).peer);
    expect(['first', 'second']).toContain(peers[0]);
    expect(peers[1]).toBe(peers[0]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 15_000);

// READINESS-HOSTCHECKS-INFO (12-21 14:5x): kind checks added by READINESS-MANUAL-CHECKLISTS (#49112) refused every fleet ·
// pregate · tsc candidate (minih/msb1 tailnet_name · aws5 data_disk — both probe misreads). They are an information line now.
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { loadReadinessContract } from './contract.js';
import { loadReadinessPolicy, readinessBlocks, readinessHostCheckGaps } from './index.js';
import { resourceProbes } from './resource-probes.js';

const P = loadReadinessPolicy();
const C = loadReadinessContract();
const at = new Date(Date.now() - 60_000).toISOString();
const base = ['base', 'ssh', 'tailnet', 'bun', 'node', 'git', 'repo', 'node_modules', 'disk', 'memory', 'clock'];
const lane = ['gh_auth', 'brain_login', 'gate_role', 'impl_role', 'worker_identity', 'gh', 'codex', 'work_tree', 'git_identity', 'eln_version', 'gate_runtime', 'pty_spawn', 'gate_mirror'];

describe('kind checks are information, never an admission refusal', () => {
  test('a ready permanent host missing tailnet_name is admitted to ta-launch · pregate · tsc and the gap is named', () => {
    const f = { host: 'mac-like', preemptible: false, readiness: { verdict: 'ready' as const, at, failed: [], passed: [...base, ...lane, 'root_disk', 'unheld'] } };
    for (const purpose of ['ta-launch', 'pregate', 'tsc']) expect(readinessBlocks(f, purpose, P, null, C)).toBeNull();
    expect(readinessHostCheckGaps(f, null, C)).toBe('readiness host: tailnet_name not passed');
  });
  test('a not-ready verdict still refuses', () => {
    const f = { host: 'h', preemptible: false, readiness: { verdict: 'not-ready' as const, at, failed: ['node'], passed: base.filter(x => x !== 'node') } };
    expect(readinessBlocks(f, 'pregate', P, null, C)).toBe('readiness not-ready: node');
  });
});

describe('probe readings', () => {
  const tailnet = resourceProbes.find(s => s.includes('tailnet_name'))!.split('\n').slice(1).join('\n').replace(/^"\$TS" status --json 2>\/dev\/null \| /, '');
  const run = (j: unknown) => spawnSync('sh', ['-c', tailnet], { input: JSON.stringify(j), encoding: 'utf8' }).stdout.trim();
  test('tailnet_name: the OS hostname may differ from the tailnet name · a -N suffix beside its base or a same-name peer fails', () => {
    expect(run({ Self: { DNSName: 'minih.tail.ts.net.', HostName: 'MacMini-Home' }, Peer: { a: { DNSName: 'msb1.tail.ts.net.', HostName: 'x' } } })).toBe('tailnet_name=ok');
    expect(run({ Self: { DNSName: 'aws5-1.tail.ts.net.', HostName: 'aws5' }, Peer: { a: { DNSName: 'aws5.tail.ts.net.', HostName: 'aws5' } } })).toBe('');
    expect(run({ Self: { DNSName: 'aws5.tail.ts.net.', HostName: 'aws5' }, Peer: { a: { DNSName: 'aws5.tail.ts.net.', HostName: 'aws5' } } })).toBe('');
  });
  test('data_disk: an unset TMPDIR in the probe shell does not fail a data-volume fleet-work', () => {
    const s = resourceProbes.find(x => x.includes('data_disk'))!;
    const fake = `df() { case "$2" in /) echo h; echo "/dev/root 1 1 1 1% /";; *) echo h; echo "/dev/data 1 1 1 1% /data";; esac; }\n`;
    expect(spawnSync('sh', ['-c', fake + s], { env: { HOME: '/home/u', PATH: process.env.PATH }, encoding: 'utf8' }).stdout.trim()).toBe('data_disk=ok');
    expect(spawnSync('sh', ['-c', fake + s], { env: { HOME: '/home/u', PATH: process.env.PATH, TMPDIR: '/' }, encoding: 'utf8' }).stdout.trim()).toBe('');
  });
});

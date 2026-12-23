import { expect, test } from 'bun:test';
import { scene } from './GOAL-HQ-MIRROR-AND-ALERT-SEND-RECOVERY-PROOF.js';
for (const kind of ['overrun', 'killed', 'overload', 'send-failed', 'push-cut', 'apply-cut', 'stage-then-hash', 'long-step'] as const) {
  test(`real mirror recovery: ${kind}`, async () => {
    const result = await scene(kind);
    expect(result.checks).toEqual({ recovered: true, complete: true, retained: true, edge: true, oneAlert: true });
  });
}

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boundedCopy, recoverMirror, recoveryPolicy } from '../../../../scripts/hq-mirror-recovery.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
test('bounded attempts cannot close on exit zero; CEO only after measured total loss', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mirror-bound-'));
  const raw = Bun.YAML.parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/hq-backup-chain.yaml'), 'utf8')) as any;
  const p = recoveryPolicy(raw); let now = Date.now(); let copies = 0; const sent: string[][] = [];
  let health = 'ready';
  const deps = { now: () => now, age: () => null, target: () => 'fixture-standby',
    hosts: (): HostFact[] => [{ roles: [], paid: false, paidApproved: false, hq: false, priority: 0, health: 'healthy', note: null, host: 'fixture-standby', source: 'ledger', tags: ['lifecycle:standby'], registryHealth: health,
      ncpu: 1, load1: 0, loadAt: new Date(now).toISOString() }],
    copy: async () => { copies++; return { code: 0, reason: '' }; },
    send: (args: string[]) => { sent.push(args); return { code: 0, err: '', out: '{"mailId":1}' }; },
  };
  try {
    for (let n = 0; n <= p.attempts; n++) { await recoverMirror(root, raw.rpo.mirror_min, p, deps); now += p.backoffMs; }
    expect(copies).toBe(p.attempts);
    expect(JSON.parse(readFileSync(join(root, 'incident.json'), 'utf8')).closed).not.toBe(true);
    expect(sent.some(args => args[0] === 'notify')).toBe(false);
    health = 'down'; await recoverMirror(root, raw.rpo.mirror_min, p, deps); await recoverMirror(root, raw.rpo.mirror_min, p, deps);
    expect(sent.filter(args => args[0] === 'notify')).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('stuck copier is killed at its policy time budget', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mirror-timeout-'));
  try {
    const script = join(root, 'copier.sh'); writeFileSync(script, 'while :; do :; done');
    const raw = Bun.YAML.parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/hq-backup-chain.yaml'), 'utf8')) as any;
    const result = await boundedCopy(script, process.env, raw.mirror.recovery.timeout_ms[1]);
    expect(result.code).not.toBe(0); expect(result.reason).toBe('copy-time-budget-exceeded');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an idle device with health standby is never a mirror target', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mirror-target-'));
  const raw = Bun.YAML.parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/hq-backup-chain.yaml'), 'utf8')) as any;
  const now = Date.now(); const copies: string[] = []; const sent: string[][] = [];
  const host = (name: string, registryHealth: string, tags: string[]): HostFact => ({ roles: [], paid: false, paidApproved: false, hq: false, priority: 0,
    health: 'healthy', note: null, host: name, source: 'ledger', tags, registryHealth, ncpu: 32, load1: 64, loadAt: new Date(now).toISOString() });
  try {
    await recoverMirror(root, raw.rpo.mirror_min, recoveryPolicy(raw), { now: () => now, age: () => 65, target: () => 'warm',
      hosts: () => [host('win-test', 'standby', ['os:windows', 'role:win-test']), host('warm', 'ready', ['role:gate'])],
      copy: async name => { copies.push(name); return { code: 0, reason: '' }; },
      send: args => { sent.push(args); return { code: 0, err: '', out: '{"mailId":1}' }; } });
    expect(copies).toEqual(['warm']); // busy at 2.0 load per core still copies
    expect(sent[0]).toContain('--due');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

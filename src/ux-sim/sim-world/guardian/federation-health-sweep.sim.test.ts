import { oldFormText } from '../../../graph-v2/graph-document.js';
import { describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import {
  loadFedHealthSweepPolicy,
  loadLiaisonRouting,
  observeFederationHealth,
  recoverFederationHealth,
  verifyFederationHealthSweep,
} from '../../../kit/fed-health-sweep/index.js';

describe('FEDERATION-HEALTH-SWEEP-AUTONOMOUS', () => {
  test('organ.yaml & trigger YAML validate cleanly and resolve every liaison member & verb', () => {
    const all = loadOrgans();
    const organ = all.find(o => o.name === 'fed-health-sweep');
    expect(organ).toBeDefined();
    expect(organ!.errors).toEqual([]);
    expect(organ!.spec!.level).toBe('live');
    expect(organ!.members.every(m => m.resolved)).toBe(true);
    expect(organ!.verbs.every(v => v.resolved)).toBe(true);

    const parsed = parseGraphTemplateYaml(oldFormText(readFileSync('graphs/triggers/federation-health-sweep.yaml', 'utf8'), 'graphs/triggers/federation-health-sweep.yaml'), 'federation-health-sweep');
    expect(parsed.errors).toEqual([]);
    const kinds = new Set(parsed.template!.nodes.map(n => n.kind));
    for (const req of ['observe', 'decision', 'hitl', 'subgraph', 'judge', 'agent', 'gate']) {
      expect(kinds.has(req)).toBe(true);
    }
  });

  test('pure 11-step sweep enforces spot-only host retire and ELANOUS_ACTOR=GUARDIAN attribution', () => {
    const root = mkdtempSync(join(tmpdir(), 'fed-health-pure-'));
    try {
      const now = new Date('2026-12-09T01:00:00.000Z');
      const old = new Date(now.getTime() - 90 * 60_000).toISOString();
      const twoHours = new Date(now.getTime() + 2 * 3_600_000).toISOString();
      mkdirSync(join(root, 'host-registry'), { recursive: true });
      mkdirSync(join(root, 'oauth'), { recursive: true });
      mkdirSync(join(root, 'loop-agents', 'guardian'), { recursive: true });
      writeFileSync(join(root, 'host-registry', 'hosts.json'), JSON.stringify({
        hosts: [
          { host: 's1', spot: true, status: 'ghost', providerState: 'missing' },
          { host: 'p1', spot: false, status: 'ghost', providerState: 'missing' },
        ],
      }));
      writeFileSync(join(root, 'oauth', 'grok-auth.json'), JSON.stringify({ account: 'g1', expiresAt: twoHours, renewable: true }));
      writeFileSync(join(root, 'loop-agents', 'guardian', 'stage-clamp.json'), JSON.stringify({ clamps: [{ stage: 'test', expiresAt: old }] }));

      const obs = observeFederationHealth(root, now, loadFedHealthSweepPolicy(), loadLiaisonRouting(), 'GUARDIAN');
      expect(obs.checkedCount).toBe(11);
      expect(obs.spotGhostCount).toBe(1);
      expect(obs.permanentGhostCount).toBe(1);
      expect(obs.grokExpiringCount).toBe(1);
      expect(obs.staleClampCount).toBe(1);
      expect(obs.tailnetHumanNeeded).toBe(0);

      const rec = recoverFederationHealth(root, obs, 'execute-recover', now, loadFedHealthSweepPolicy(), 'GUARDIAN');
      expect(rec.actor).toBe('GUARDIAN');
      expect(rec.unresolved).toEqual([]);
      const verify = verifyFederationHealthSweep(root, now.getTime() - 1_000);
      expect(verify.outcome).toBe('ok');
      expect(existsSync(join(root, 'loop-agents', 'guardian', 'organs', 'fed-health-sweep.json'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('escalate-only emits signals without mutating state while stale recovery fails verify', () => {
    const root = mkdtempSync(join(tmpdir(), 'fed-health-escalate-'));
    try {
      const t0 = new Date('2026-12-09T01:00:00.000Z');
      const expired = new Date(t0.getTime() - 90 * 60_000).toISOString();
      mkdirSync(join(root, 'host-registry'), { recursive: true });
      mkdirSync(join(root, 'loop-agents', 'guardian'), { recursive: true });
      writeFileSync(join(root, 'host-registry', 'hosts.json'), JSON.stringify({
        hosts: [{ host: 's1', spot: true, status: 'ghost', providerState: 'missing' }],
      }));
      writeFileSync(join(root, 'loop-agents', 'guardian', 'stage-clamp.json'), JSON.stringify({
        extraKeep: true,
        clamps: [{ stage: 'stale', expiresAt: expired }],
      }));

      const obs0 = observeFederationHealth(root, t0, loadFedHealthSweepPolicy(), loadLiaisonRouting(), 'GUARDIAN');
      const esc = recoverFederationHealth(root, obs0, 'escalate-only', t0, loadFedHealthSweepPolicy(), 'GUARDIAN');
      expect(esc.unresolved.map(u => u.subject)).toEqual(['s1', 'stale']);
      expect(esc.signals.flatMap(s => s.subjects)).toEqual(['s1', 'stale']);
      const hostsAfterEsc = JSON.parse(readFileSync(join(root, 'host-registry', 'hosts.json'), 'utf8')) as { hosts: Array<{ status: string }> };
      expect(hostsAfterEsc.hosts[0]?.status).toBe('ghost');
      expect(verifyFederationHealthSweep(root, t0.getTime() - 1_000).outcome).toBe('ok');

      // Stale recovery vs newer observation must fail verify
      const t1 = new Date(t0.getTime() + 60_000);
      observeFederationHealth(root, t1, loadFedHealthSweepPolicy(), loadLiaisonRouting(), 'GUARDIAN');
      const staleCheck = verifyFederationHealthSweep(root, t0.getTime());
      expect(staleCheck.outcome).toBe('fail');

      // execute-recover preserves extra fields on stage-clamp.json
      recoverFederationHealth(root, observeFederationHealth(root, t1), 'execute-recover', t1, loadFedHealthSweepPolicy(), 'GUARDIAN');
      const clampsAfter = JSON.parse(readFileSync(join(root, 'loop-agents', 'guardian', 'stage-clamp.json'), 'utf8')) as { extraKeep?: boolean; clamps: unknown[] };
      expect(clampsAfter.extraKeep).toBe(true);
      expect(clampsAfter.clamps).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('failure paths · read failure, write failure, simultaneous anomalies, and mid-sweep restart', () => {
    const t0 = new Date('2026-12-09T02:00:00.000Z');
    const policy = loadFedHealthSweepPolicy();
    const liaison = loadLiaisonRouting();

    // 1) Observation read failure injection -> failure action + owner signal row recorded on GUARDIAN ledger
    const readRoot = mkdtempSync(join(tmpdir(), 'fed-health-read-fail-'));
    try {
      mkdirSync(join(readRoot, 'host-registry'), { recursive: true });
      writeFileSync(join(readRoot, 'host-registry', 'hosts.json'), '{broken json');
      const obsReadErr = observeFederationHealth(readRoot, t0, policy, liaison, 'GUARDIAN');
      expect(obsReadErr.findings.some(f => f.subject === 'read-error:host-registry-reconcile')).toBe(true);
      const recReadErr = recoverFederationHealth(readRoot, obsReadErr, 'execute-recover', t0, policy, 'GUARDIAN');
      expect(recReadErr.actions.some(a => a.action === 'read-failure-signal' && a.outcome === 'failed')).toBe(true);
      expect(recReadErr.signals.some(s => s.subjects.includes('read-error:host-registry-reconcile'))).toBe(true);
      const ledgerRead = readFileSync(recReadErr.ledgerPath, 'utf8');
      expect(ledgerRead).toContain('read-failure-signal:read-error:host-registry-reconcile:failed');
      expect(verifyFederationHealthSweep(readRoot, t0.getTime() - 1_000).outcome).toBe('fail');
    } finally {
      rmSync(readRoot, { recursive: true, force: true });
    }

    // 2) Recovery write failure injection -> failure action + owner signal recorded on ledger · remaining recoveries unaffected
    const writeRoot = mkdtempSync(join(tmpdir(), 'fed-health-write-fail-'));
    const grokFile = join(writeRoot, 'oauth', 'grok-auth.json');
    try {
      const twoHours = new Date(t0.getTime() + 2 * 3_600_000).toISOString();
      const old = new Date(t0.getTime() - 90 * 60_000).toISOString();
      mkdirSync(join(writeRoot, 'oauth'), { recursive: true });
      mkdirSync(join(writeRoot, 'loop-agents', 'guardian'), { recursive: true });
      writeFileSync(grokFile, JSON.stringify({ account: 'grok-ro', expiresAt: twoHours, renewable: true }));
      writeFileSync(join(writeRoot, 'loop-agents', 'guardian', 'stage-clamp.json'), JSON.stringify({ clamps: [{ stage: 'test', expiresAt: old }] }));
      const obs = observeFederationHealth(writeRoot, t0, policy, liaison, 'GUARDIAN');
      chmodSync(grokFile, 0o444);
      const rec = recoverFederationHealth(writeRoot, obs, 'execute-recover', t0, policy, 'GUARDIAN');
      expect(rec.actions.some(a => a.action === 'recover-write-failed' && a.target === 'grok-ro' && a.outcome === 'failed')).toBe(true);
      expect(rec.actions.some(a => a.action === 'prune-stage-clamp' && a.outcome === 'applied')).toBe(true);
      expect(rec.signals.some(s => s.topic.includes('write-failed') && s.subjects.includes('grok-ro'))).toBe(true);
      const ledgerWrite = readFileSync(rec.ledgerPath, 'utf8');
      expect(ledgerWrite).toContain('recover-write-failed:grok-ro:failed');
      expect(verifyFederationHealthSweep(writeRoot, t0.getTime() - 1_000).outcome).toBe('fail');
    } finally {
      try { chmodSync(grokFile, 0o644); } catch { /* ignore */ }
      rmSync(writeRoot, { recursive: true, force: true });
    }

    // 3) Simultaneous anomalies + 4) mid-sweep restart -> complete per-anomaly recovery + subsequent cycle green
    const rebootRoot = mkdtempSync(join(tmpdir(), 'fed-health-reboot-'));
    try {
      const old = new Date(t0.getTime() - 90 * 60_000).toISOString();
      const twoHours = new Date(t0.getTime() + 2 * 3_600_000).toISOString();
      mkdirSync(join(rebootRoot, 'host-registry'), { recursive: true });
      mkdirSync(join(rebootRoot, 'oauth'), { recursive: true });
      mkdirSync(join(rebootRoot, 'loop-agents', 'dsp'), { recursive: true });
      mkdirSync(join(rebootRoot, 'loop-agents', 'guardian'), { recursive: true });
      writeFileSync(join(rebootRoot, 'host-registry', 'hosts.json'), JSON.stringify({
        hosts: [
          { host: 's1', spot: true, status: 'ghost', providerState: 'missing' },
          { host: 's2', spot: true, status: 'ghost', providerState: 'missing' },
        ],
      }));
      writeFileSync(join(rebootRoot, 'oauth', 'grok-auth.json'), JSON.stringify({ account: 'g1', expiresAt: twoHours, renewable: true }));
      writeFileSync(join(rebootRoot, 'loop-agents', 'dsp', 'last-tick.json'), JSON.stringify({ at: old, status: 'running' }));
      writeFileSync(join(rebootRoot, 'loop-agents', 'guardian', 'stage-clamp.json'), JSON.stringify({ clamps: [{ stage: 's', expiresAt: old }] }));
      // Leave an orphan temp file simulating a crash mid-write on reboot
      writeFileSync(join(rebootRoot, 'loop-agents', 'guardian', 'stage-clamp.json.tmp.999999.dead'), '{torn');

      const obs1 = observeFederationHealth(rebootRoot, t0, policy, liaison, 'GUARDIAN');
      expect(obs1.anomalyCount).toBe(5);
      // Crash occurred before recovery finished (e.g. only partial escalate-only before reboot); next cycle runs execute-recover
      recoverFederationHealth(rebootRoot, obs1, 'escalate-only', t0, policy, 'GUARDIAN');
      const t1 = new Date(t0.getTime() + 60_000);
      const obs2 = observeFederationHealth(rebootRoot, t1, policy, liaison, 'GUARDIAN');
      const rec2 = recoverFederationHealth(rebootRoot, obs2, 'execute-recover', t1, policy, 'GUARDIAN');
      expect(rec2.unresolved).toEqual([]);
      expect(rec2.actions.filter(a => a.outcome === 'applied').length).toBe(5);
      expect(verifyFederationHealthSweep(rebootRoot, t1.getTime() - 1_000).outcome).toBe('ok');
      const ledgerLines = readFileSync(rec2.ledgerPath, 'utf8').trim().split('\n').filter(Boolean);
      expect(ledgerLines.length).toBe(2);
    } finally {
      rmSync(rebootRoot, { recursive: true, force: true });
    }
  });

  test('sim pack guardian/federation-health-sweep passes on both engines for seed 1', async () => {
    const res = await runSimKit({ ref: 'guardian/federation-health-sweep', seeds: [1], engine: 'both', isolate: 'inline' });
    expect(res.receipt.verdict).toBe('green');
    expect(res.receipt.totals.pass).toBe(res.receipt.totals.runs);
  }, 120_000);
});

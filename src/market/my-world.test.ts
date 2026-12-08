// MARKET-CORE-MY-WORLD (0.4.9 P1): unit tests for "My World" screen model
// (machines · agents · keys · costs) and proof-gated public savings metrics.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildMyWorldScreen,
  gateSavingsMetrics,
  renderMyWorldScreen,
} from './my-world.js';
import { MyWorldLedger, myWorldProofDigest, type MyWorldLedgerSnapshot } from './my-world-store.js';

const VALID_SHA = 'a'.repeat(64);

const SNAPSHOT: MyWorldLedgerSnapshot = {
  machines: [
    { id: 'studio-mac', platform: 'macos', status: 'ready' },
    { id: 'home-linux', platform: 'linux', status: 'offline' },
  ],
  agents: [
    { id: 'llm-cost-guardian', name: 'LLM Cost Guardian', kpiStatus: 'healthy', securityBadge: 'strict-4/4' },
    { id: 'task-butler', name: 'Task Butler', kpiStatus: 'attention', securityBadge: 'strict-4/4' },
  ],
  keys: [
    { id: 'primary-sub', provider: 'subscription-a', billingMode: 'subscription', configured: true },
    { id: 'backup-api', provider: 'provider-b', billingMode: 'api-credit', configured: false },
  ],
  costs: { periodDays: 7, paidCreditUsd: 4.2, subscriptionUtilizationPct: 84 },
  estimatedCostSavedUsd: 38,
  estimatedHoursSaved: 6.5,
};

describe('MARKET-CORE-MY-WORLD ("My World" screen & proof-gated savings)', () => {
  test('hides savings numbers before verification proof and reveals them only with a verified receipt', () => {
    const unverified = gateSavingsMetrics({
      estimatedCostSavedUsd: 142.5,
      estimatedHoursSaved: 18.4,
      proof: null,
    });
    expect(unverified.proofStatus).toBe('unverified');
    expect(unverified.publishable).toBe(false);
    expect(unverified.costSavedUsd).toBeNull();
    expect(unverified.hoursSaved).toBeNull();
    expect(unverified.displayLine).not.toContain('142.5');
    expect(unverified.displayLine).toContain('pending verified measurement proof');

    const verified = gateSavingsMetrics({
      estimatedCostSavedUsd: 142.5,
      estimatedHoursSaved: 18.4,
      proof: {
        command: 'elanous cost proof --window 7d',
        measuredWindowDays: 7,
        sha256: VALID_SHA,
        verified: true,
      },
    });
    expect(verified.proofStatus).toBe('verified');
    expect(verified.publishable).toBe(true);
    expect(verified.costSavedUsd).toBe(142.5);
    expect(verified.hoursSaved).toBe(18.4);
    expect(verified.displayLine).toContain('$142.50 saved');
    expect(verified.displayLine).toContain('18.4h saved');
  });

  test('renders every machine, agent, key, and cost and rejects raw secrets in key slots', () => {
    const screen = buildMyWorldScreen({
      machines: SNAPSHOT.machines,
      agents: SNAPSHOT.agents,
      keys: SNAPSHOT.keys,
      costs: SNAPSHOT.costs,
      savings: { estimatedCostSavedUsd: 38.0, estimatedHoursSaved: 6.5 },
    });

    const rendered = renderMyWorldScreen(screen);
    expect(rendered).toContain('Machines: 1/2 ready');
    expect(rendered).toContain('Machine studio-mac (macos): ready');
    expect(rendered).toContain('Machine home-linux (linux): offline');
    expect(rendered).toContain('Agents: 1/2 healthy');
    expect(rendered).toContain('Agent llm-cost-guardian "LLM Cost Guardian": healthy strict-4/4');
    expect(rendered).toContain('Agent task-butler "Task Butler": attention strict-4/4');
    expect(rendered).toContain('Keys: 1/2 configured');
    expect(rendered).toContain('Key primary-sub provider=subscription-a billing=subscription configured=yes');
    expect(rendered).toContain('Key backup-api provider=provider-b billing=api-credit configured=no');
    expect(rendered).toContain('$4.20 paid credits');
    expect(rendered).toContain('84% subscription utilization');
    expect(rendered).toContain('pending verified measurement proof');
    expect(rendered).not.toContain('38.00');

    expect(() =>
      buildMyWorldScreen({
        machines: [],
        agents: [],
        keys: [{ id: 'sk-1234567890abcdef', provider: 'x', billingMode: 'api-credit', configured: true }],
        costs: { periodDays: 7, paidCreditUsd: 0, subscriptionUtilizationPct: 0 },
        savings: { estimatedCostSavedUsd: 0, estimatedHoursSaved: 0 },
      }),
    ).toThrow('raw secret material');
  });

  test('ledger hides savings until a matching proof, then discloses the proof amounts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'my-world-'));
    const ledger = new MyWorldLedger(join(dir, 'ledger.db'));
    ledger.writeSnapshot('ada', SNAPSHOT);
    const before = ledger.loadScreen('ada', 'ada');
    expect(before.ok).toBe(true);
    expect(before.loading).toBe(false);
    if (!before.ok) return;
    expect(before.model.savings.costSavedUsd).toBeNull();
    expect(before.model.savings.hoursSaved).toBeNull();
    expect(before.text).toContain('Machine studio-mac (macos): ready');
    expect(before.text).toContain('Agent task-butler "Task Butler": attention strict-4/4');
    expect(before.text).toContain('Key primary-sub provider=subscription-a');
    expect(before.text).toContain('$4.20 paid credits');
    expect(before.text).not.toContain('38.00');
    expect(before.text).not.toContain('6.5h');

    const digest = myWorldProofDigest(SNAPSHOT, { command: 'elanous cost proof --window 7d', measuredWindowDays: 7 });
    const tampered = ledger.commitProof('ada', 'ada', {
      command: 'elanous cost proof --window 7d',
      measuredWindowDays: 7,
      sha256: 'b'.repeat(64)
    });
    expect(tampered.ok).toBe(false);
    expect(tampered.disclosed).toBe(false);
    const stillHidden = ledger.loadScreen('ada', 'ada');
    expect(stillHidden.ok && stillHidden.model.savings.costSavedUsd).toBeNull();

    const committed = ledger.commitProof('ada', 'ada', {
      command: 'elanous cost proof --window 7d',
      measuredWindowDays: 7,
      sha256: digest
    });
    expect(committed.ok).toBe(true);
    const after = ledger.loadScreen('ada', 'ada');
    expect(after.ok).toBe(true);
    if (!after.ok) return;
    expect(after.loading).toBe(false);
    expect(after.model.savings.costSavedUsd).toBe(38);
    expect(after.model.savings.hoursSaved).toBe(6.5);
    expect(after.model.savings.proofReceipt?.sha256).toBe(digest);
    expect(after.text).toContain('$38.00 saved');
    expect(after.text).toContain('6.5h saved');
    ledger.close();
  });

  test('refuses other users, unauthorized writes, read failures, proof-write failures, races, and restarts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'my-world-edge-'));
    const path = join(dir, 'ledger.db');
    const ledger = new MyWorldLedger(path);
    const revision = ledger.writeSnapshot('ada', SNAPSHOT);
    const digest = myWorldProofDigest(SNAPSHOT, { command: 'elanous cost proof --window 7d', measuredWindowDays: 7 });

    const stranger = ledger.loadScreen('bob', 'ada');
    expect(stranger.ok).toBe(false);
    expect(stranger.loading).toBe(false);
    expect(stranger.error).toContain('another user');
    expect(stranger.text).not.toContain('38.00');
    expect(stranger.text).not.toContain('studio-mac');

    const unauthorized = ledger.commitProof('bob', 'ada', {
      command: 'elanous cost proof --window 7d',
      measuredWindowDays: 7,
      sha256: digest
    });
    expect(unauthorized.ok).toBe(false);
    expect(ledger.loadScreen('ada', 'ada').ok && ledger.loadScreen('ada', 'ada').model?.savings.publishable).toBe(false);

    ledger.failNextRead = true;
    const readFailed = ledger.loadScreen('ada', 'ada');
    expect(readFailed.ok).toBe(false);
    expect(readFailed.loading).toBe(false);
    expect(readFailed.error).toContain('read failed');
    expect(readFailed.model).toBeNull();

    ledger.failNextProofWrite = true;
    const writeFailed = ledger.commitProof('ada', 'ada', {
      command: 'elanous cost proof --window 7d',
      measuredWindowDays: 7,
      sha256: digest
    });
    expect(writeFailed.ok).toBe(false);
    expect(writeFailed.disclosed).toBe(false);
    expect(writeFailed.revision).toBe(revision);
    const unchanged = ledger.loadScreen('ada', 'ada');
    expect(unchanged.ok && unchanged.model.savings.costSavedUsd).toBeNull();
    expect(unchanged.ok && unchanged.revision).toBe(revision);

    const raced = ledger.commitProof('ada', 'ada', {
      command: 'elanous cost proof --window 7d',
      measuredWindowDays: 7,
      sha256: digest
    }, revision + 9);
    expect(raced.ok).toBe(false);
    expect(ledger.loadScreen('ada', 'ada').ok && ledger.loadScreen('ada', 'ada').revision).toBe(revision);

    const landed = ledger.commitProof('ada', 'ada', {
      command: 'elanous cost proof --window 7d',
      measuredWindowDays: 7,
      sha256: digest
    }, revision);
    expect(landed.ok).toBe(true);
    expect(landed.revision).toBe(revision + 1);

    ledger.close();
    const restored = new MyWorldLedger(path).loadScreen('ada', 'ada');
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.model.savings.costSavedUsd).toBe(38);
    expect(restored.model.savings.hoursSaved).toBe(6.5);
    expect(restored.model.savings.proofReceipt?.sha256).toBe(digest);
    expect(restored.text).toContain('Machine home-linux (linux): offline');
  });
});

// MARKET-CORE-MY-WORLD — My World shows machines, agents, keys, costs, and proof-gated savings from the simulated-world ledger.
// Drives the real My World ledger against a fake universe under ctx.universeRoot and checks each done-when
// line against independent literals (내부 문서 `SIMKIT` §1 §4).
import { join } from 'node:path';
import { MyWorldLedger, myWorldProofDigest, type MyWorldLedgerSnapshot, type MyWorldProofCommit } from '../../../market/my-world-store.js';
import type { SimWorldScenario } from '../types.js';

/** Independent literals — never read back from the product and then reused as the expected value. */
const ownerId = 'ada';
const strangerId = 'bob';
const proofCommand = 'elanous cost proof --window 7d';

const WORLD: MyWorldLedgerSnapshot = {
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

const SECRET_WORLD: MyWorldLedgerSnapshot = {
  ...WORLD,
  keys: [{ id: 'sk-1234567890abcdef', provider: 'provider-b', billingMode: 'api-credit', configured: true }],
};

function proofFor(_snapshot: MyWorldLedgerSnapshot, sha256: string): MyWorldProofCommit {
  return { command: proofCommand, measuredWindowDays: 7, sha256 };
}

function fail(diff: string): { ok: false; diff: string; reason: string } {
  return { ok: false, diff, reason: diff };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MARKET-CORE-MY-WORLD',
    title: 'My World shows machines, agents, keys, costs, and proof-gated savings from the simulated-world ledger',
    async run(ctx) {
      const dbPath = join(ctx.universeRoot, 'my-world-ledger.db');
      const ledger = new MyWorldLedger(dbPath);
      const digest = myWorldProofDigest(WORLD, { command: proofCommand, measuredWindowDays: 7 });
      try {
        const revision = ledger.writeSnapshot(ownerId, WORLD, '2026-12-08T00:00:00.000Z');
        const before = ledger.loadScreen(ownerId, ownerId);
        if (!before.ok || before.loading !== false) return fail('loading did not end on a successful simulated-world read');
        const hidden = before.text;
        const itemLines = [
          'Machine studio-mac (macos): ready',
          'Machine home-linux (linux): offline',
          'Agent llm-cost-guardian "LLM Cost Guardian": healthy strict-4/4',
          'Agent task-butler "Task Butler": attention strict-4/4',
          'Key primary-sub provider=subscription-a billing=subscription configured=yes',
          'Key backup-api provider=provider-b billing=api-credit configured=no',
          `Costs (${7}d): $${(4.2).toFixed(2)} paid credits · ${84}% subscription utilization`,
        ];
        for (const line of itemLines) {
          if (!hidden.includes(line)) return fail(`screen omitted ledger item: ${line}`);
        }
        if (before.model.savings.costSavedUsd !== null || before.model.savings.hoursSaved !== null) {
          return fail('savings amounts were public before proof');
        }
        if (hidden.includes('$38.00') || hidden.includes('6.5h') || hidden.includes('38')) {
          return fail('savings digits leaked into the pre-proof screen');
        }
        if (!hidden.includes('pending verified measurement proof')) return fail('pre-proof screen did not say savings are hidden');

        const stranger = ledger.loadScreen(strangerId, ownerId);
        if (stranger.ok || stranger.loading !== false || !stranger.error?.includes('another user')) {
          return fail('another user opened this world');
        }
        if (stranger.text.includes('studio-mac') || stranger.text.includes('$38.00') || stranger.text.includes('primary-sub')) {
          return fail('another user saw world items');
        }
        const unauthorized = ledger.commitProof(strangerId, ownerId, proofFor(WORLD, digest));
        if (unauthorized.ok || unauthorized.revision !== revision) return fail('unauthorized actor changed the ledger');

        const secretLedger = new MyWorldLedger(join(ctx.universeRoot, 'secret-keys.db'));
        secretLedger.writeSnapshot(ownerId, SECRET_WORLD);
        const secretScreen = secretLedger.loadScreen(ownerId, ownerId);
        secretLedger.close();
        const secretBlob = `${secretScreen.text}\n${secretScreen.error ?? ''}`;
        if (secretScreen.loading !== false || secretBlob.includes('sk-1234567890abcdef')) {
          return fail('raw secret key was exposed on the screen');
        }
        if (secretScreen.ok) return fail('a secret-shaped key slot was accepted');

        const tampered = ledger.commitProof(ownerId, ownerId, proofFor(WORLD, 'b'.repeat(64)));
        if (tampered.ok || tampered.disclosed) return fail('tampered proof disclosed savings');
        const stillHidden = ledger.loadScreen(ownerId, ownerId);
        if (!stillHidden.ok || stillHidden.model.savings.costSavedUsd !== null || stillHidden.revision !== revision) {
          return fail('tampered proof changed the ledger or the screen');
        }

        ledger.failNextRead = true;
        const readFailed = ledger.loadScreen(ownerId, ownerId);
        if (readFailed.ok || readFailed.loading !== false || readFailed.model !== null || !readFailed.error?.includes('read failed')) {
          return fail('simulated-world read failure did not show an error and end loading');
        }

        ledger.failNextProofWrite = true;
        const writeFailed = ledger.commitProof(ownerId, ownerId, proofFor(WORLD, digest), revision);
        if (writeFailed.ok || writeFailed.disclosed || writeFailed.revision !== revision) {
          return fail('proof-write failure disclosed numbers or moved the ledger');
        }
        const afterWriteFail = ledger.loadScreen(ownerId, ownerId);
        if (!afterWriteFail.ok || afterWriteFail.model.savings.publishable || afterWriteFail.revision !== revision) {
          return fail('proof-write failure did not keep savings hidden on the unchanged ledger');
        }

        const lost = ledger.commitProof(ownerId, ownerId, proofFor(WORLD, digest), revision + 4);
        if (lost.ok) return fail('a stale concurrent proof update landed');
        const consistent = ledger.loadScreen(ownerId, ownerId);
        if (!consistent.ok || consistent.revision !== revision || consistent.model.savings.costSavedUsd !== null) {
          return fail('screen disagreed with the finalized ledger after a concurrent proof update');
        }
        const won = ledger.commitProof(ownerId, ownerId, proofFor(WORLD, digest), revision);
        if (!won.ok || won.revision !== revision + 1) return fail('the current-revision proof did not finalize');
        const disclosed = ledger.loadScreen(ownerId, ownerId);
        if (!disclosed.ok || disclosed.loading !== false) return fail('loading did not end after a valid proof');
        if (disclosed.model.savings.costSavedUsd !== 38 || disclosed.model.savings.hoursSaved !== 6.5) {
          return fail('disclosed savings did not match the proof amounts');
        }
        if (disclosed.model.savings.proofReceipt?.sha256 !== digest) return fail('disclosed proof did not match the committed receipt');
        if (!disclosed.text.includes('$38.00 saved') || !disclosed.text.includes('6.5h saved')) {
          return fail('screen did not publish the proven savings amounts');
        }
        for (const line of itemLines) {
          if (!disclosed.text.includes(line)) return fail(`post-proof screen omitted ledger item: ${line}`);
        }

        ledger.close();
        const restoredLedger = new MyWorldLedger(dbPath);
        const restored = restoredLedger.loadScreen(ownerId, ownerId);
        restoredLedger.close();
        if (!restored.ok || restored.model.savings.costSavedUsd !== 38 || restored.model.savings.hoursSaved !== 6.5) {
          return fail('restart did not restore disclosure from the finalized ledger');
        }
        if (restored.model.savings.proofReceipt?.sha256 !== digest) return fail('restart restored a different proof');
        if (!restored.text.includes('Machine home-linux (linux): offline')) return fail('restart dropped a ledger item');

        ctx.recorder.event('market:my-world', {
          seed: ctx.seed,
          engine: ctx.engine,
          hiddenBeforeProof: true,
          disclosedAfterProof: true,
          revision: won.revision,
        });
        ctx.recorder.event('simkit.metric', { tasks: 8, completed: 8, hints: 0, calls: 1, costUsd: 0, timeMs: 1 });
        return { ok: true };
      } finally {
        try { ledger.close(); } catch { /* already closed on the restart path */ }
      }
    },
  },
];

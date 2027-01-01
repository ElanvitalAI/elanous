import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { rolloutSummary } from '../../../../scripts/office-rollout.js';
import { validateChatCard } from '../../../domains/chat-card.js';
import { decodeInstallResult, runOfficeRollout, type RolloutPorts } from '../../../platform/office-rollout.js';
import { rolloutFixture } from '../supervisors/GOAL-OFFICE-ELANOUS-ROLLOUT-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as offlineScenarios } from './office-rollout-offline-midway.js';
import { simWorldScenarios as halfInstallScenarios } from './office-rollout-half-install.js';
import { simWorldScenarios as wrongClockScenarios } from './office-rollout-wrong-clock.js';
const expectations: Record<string, { status: string; reason: string; card: boolean }> = {
  'DISK-FULL': { status: 'failed', reason: 'install-disk', card: false },
  'ANTIVIRUS': { status: 'needs-human', reason: 'av-blocked', card: true },
  'UAC': { status: 'needs-human', reason: 'uac-required', card: false },
  'DOCTOR': { status: 'failed', reason: 'doctor-failed', card: false },
  'NO-SCREEN': { status: 'needs-human', reason: 'skydive-check-required', card: false },
};

const facts = {
  'DISK-FULL': { status: 'failed', reason: 'install-failed', win32: 112 },
  'ANTIVIRUS': { status: 'failed', reason: 'install-failed', win32: 225 },
  'UAC': { status: 'needs-human', reason: 'uac-required' },
  'DOCTOR': { status: 'failed', reason: 'doctor-failed' },
  'NO-SCREEN': { status: 'installed', reason: 'installed' },
} as const;

const edgeScenarios: SimWorldScenario[] = Object.entries(facts).map(([edge, event]) => {
  const id = 'OFFICE-ROLLOUT-EDGE-' + edge;
  return {
    id, title: `Windows rollout with a healthy peer and ${edge}`,
    async run({ recorder }) {
      const { root, dir, targets, plan, artifact } = rolloutFixture(2);
      const affected = targets[0]!.id;
      const peer = targets[1]!.id;
      const screened: string[] = [];
      const ports: RolloutPorts = {
        artifact,
        install: async target => decodeInstallResult(JSON.stringify(target.id === affected
          ? event : { status: 'installed', reason: 'installed' })),
        screen: async target => {
          screened.push(target.id);
          return target.id === affected ? null : { opened: true, version: plan.version };
        },
      };
      try {
        const receipt = await runOfficeRollout({ root, ports });
        assert.deepEqual(JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8')), receipt);
        const { reason, status, card } = expectations[edge]!;
        assert.deepEqual(receipt.rows, [
          { id: affected, status, reason, version: null },
          { id: peer, status: 'verified', reason: 'first-screen-verified', version: plan.version },
        ]);
        assert.deepEqual(screened.sort(), edge === 'NO-SCREEN' ? [affected, peer].sort() : [peer]);
        const summary = rolloutSummary(receipt);
        assert.equal(!!summary.card, card);
        if (card) {
          assert.ok(validateChatCard(summary.card).ok);
          assert.equal(summary.card?.kind, 'status-list');
          assert.deepEqual(summary.card?.data.items, [{ reason, count: 1,
            note: 'Antivirus blocked setup. Ask an administrator to review the detection.' }]);
          for (const target of targets) assert.ok(!JSON.stringify(summary).includes(target.id));
        }
        recorder.event('office.rollout.edge', { status, reason, card });
        return { ok: true };
      } catch (error) {
        if (!(error instanceof assert.AssertionError)) throw error;
        return simWorldFailure(`${id}: ${error.message}`, 'rollout receipt or card mismatch');
      } finally { rmSync(root, { recursive: true, force: true }); }
    },
  };
});

/** Named pack entry: the desktop world loader resolves this scene by its contract ref. */
export const simWorldScenarios: SimWorldScenario[] = [...edgeScenarios, ...offlineScenarios, ...halfInstallScenarios, ...wrongClockScenarios];
export const scene = {
  id: 'OFFICE-ROLLOUT-SIM-EDGE-PACK',
  ref: 'desktop/OFFICE-ROLLOUT-SIM-EDGE-PACK',
  scenarios: simWorldScenarios,
};

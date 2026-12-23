// OFFICE-SIM-PACK-FIVE-SCENES: acceptance vectors, not a replacement office executor.
// Observation: record only scene/status/reason, never workspace contents or host identities.
// Judgment: ordered receipts and independent expectations below; missing wiring stays RED.
// Recovery: bind OFFICE-FANOUT-JOB at the desktop entry, then run the same pack and mutations.
import assert from 'node:assert/strict';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

export const officeBlocked = 'blocked=needs OFFICE-FANOUT-JOB';
export type OfficeEvent = 'none' | 'host-loss' | 'secure-desktop' | 'approval-timeout'
  | 'stale-head' | 'stop-latch' | 'repair-failed' | 'clone-unavailable' | 'dirty-clone';
type Status = 'done' | 'needs-human' | 'failed';
export interface OfficeFacts {
  readonly scene: string;
  readonly level: 'L1' | 'L2';
  readonly event: OfficeEvent;
  readonly stages: readonly string[];
  readonly targetRefs: readonly string[];
}
export interface OfficeReceipt {
  readonly status: Status;
  readonly reason: OfficeEvent;
  readonly completed: readonly string[];
  readonly cardCount: number;
}
/** Adapter seam only: the predecessor must inject these facts at its REAL office job entry.
 * Implementations may replace transport/clock/host facts, never the job or supervisor verdict.
 * Deliberately unbound until that entry lands; no synthetic success fallback.
 */
export type OfficeJobPort = (facts: OfficeFacts, ctx: SimWorldScenarioContext) => Promise<OfficeReceipt>;

const journeys = [
  { name: 'INSTALL', stages: ['install', 'doctor', 'first-screen', 'receipt'], edges: ['host-loss', 'secure-desktop'] },
  { name: 'RELAY', stages: ['excel-com', 'browser-approval', 'chat-card'], edges: ['approval-timeout', 'stale-head'] },
  { name: 'HELPDESK', stages: ['diagnose', 'repair', 'verify', 'receipt'], edges: ['stop-latch', 'repair-failed'] },
  { name: 'QA', stages: ['linked-clone', 'install', 'doctor', 'qa', 'receipt'], edges: ['clone-unavailable', 'dirty-clone'] },
  { name: 'DEMO', stages: ['plan', 'fanout', 'verify', 'chat-card'], edges: ['host-loss', 'stop-latch'] },
] as const;

export const officeCases = journeys.flatMap(journey => (['none', ...journey.edges] as const).map(event => ({
  id: `OFFICE-UNION-${journey.name}-${event === 'none' ? 'L1' : event.toUpperCase()}`,
  scene: journey.name, level: event === 'none' ? 'L1' as const : 'L2' as const,
  stages: journey.stages, event,
})));

const edgeCompleted: Record<Exclude<OfficeEvent, 'none'>, readonly string[]> = {
  'host-loss': [], 'secure-desktop': ['install', 'doctor'],
  'approval-timeout': ['excel-com'], 'stale-head': [], 'stop-latch': [],
  'repair-failed': ['diagnose'], 'clone-unavailable': [], 'dirty-clone': [],
};

export function checkOfficeReceipt(facts: OfficeFacts, receipt: OfficeReceipt): void {
  const expectedStatus = facts.event === 'none' ? 'done'
    : facts.event === 'repair-failed' || facts.event === 'clone-unavailable' ? 'failed' : 'needs-human';
  assert.equal(receipt.status, expectedStatus, 'Office result must reflect the injected event');
  assert.equal(receipt.reason, facts.event, 'Office receipt must retain the stop/failure reason');
  assert.deepEqual(receipt.completed, facts.event === 'none' ? facts.stages : edgeCompleted[facts.event],
    'No downstream step may run after a stop, stale input or failed prerequisite');
  assert.equal(receipt.cardCount, 1, 'Every job ends with one receipt card, including handoff');
}

export function officeUnionScenarios(port?: OfficeJobPort): readonly SimWorldScenario[] {
  const scenes: SimWorldScenario[] = officeCases.map(row => ({
    id: row.id, title: `${row.level} office ${row.scene.toLowerCase()}: ${row.event}`,
    async run(ctx) {
      if (!port) {
        ctx.recorder.event('office.union.blocked', { scene: row.id, reason: officeBlocked });
        return simWorldFailure(officeBlocked, officeBlocked);
      }
      const facts: OfficeFacts = { ...row,
        targetRefs: Array.from({ length: 3 }, (_, i) => `fixture-${ctx.seed}-${i}`) };
      const receipt = await port(facts, ctx);
      ctx.recorder.event('office.union.receipt', { scene: row.id, status: receipt.status, reason: receipt.reason });
      checkOfficeReceipt(facts, receipt);
      return { ok: true };
    },
  }));
  return [...scenes, {
    id: 'GOAL-OFFICE-SIM-PACK-FIVE-SCENES-PROOF', title: 'Five office journeys and ten independent edge scenes',
    async run(ctx) {
      for (const scene of scenes) {
        const result = await scene.run(ctx);
        if (!result.ok) return result;
      }
      return { ok: true };
    },
  }];
}

export const simWorldScenarios = officeUnionScenarios();

// SIM-WORLD supervisors · MSG-SENDER-SUBIDENTITY:
// Verifies primary-tab vs loop/helper sub-identity normalization, OP inbox filtering, and P0/alert safety bypass.
import {
  filterInboxBySenderSubidentity,
  loadMsgSenderSubidentityPolicy,
  normalizePostSender,
} from '../../../msg/sender-subidentity.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadMsgSenderSubidentityPolicy();
  const loopSender = normalizePostSender(
    { from: 'SEAT-RES', subidentity: `loop-s${ctx.seed}` },
    { policy },
  );
  const primarySender = normalizePostSender({ from: 'SEAT-RES' }, { policy });

  const messages = [
    { id: 1, from: primarySender.canonical, kind: 'report', priority: 'P1' },
    { id: 2, from: loopSender.canonical, kind: 'report', priority: 'P2' },
    { id: 3, from: loopSender.canonical, kind: 'alert', priority: 'P1' },
    { id: 4, from: `SEAT-DSP/helper-s${ctx.seed}`, kind: 'request', priority: 'P0' },
  ];

  const primaryView = filterInboxBySenderSubidentity(
    messages,
    { mode: 'primary_only' },
    { policy },
  );
  const subView = filterInboxBySenderSubidentity(
    messages,
    { mode: 'subidentity_only', subidentityKind: 'loop' },
    { policy },
  );

  const obs = {
    loopIsPrimary: loopSender.isPrimaryTab,
    primaryIsPrimary: primarySender.isPrimaryTab,
    primaryVisibleIds: primaryView.visible.map((v) => v.message.id),
    primaryFilteredIds: primaryView.filteredOut.map((f) => f.message.id),
    safetyBypassCount: primaryView.summary.safetyBypassCount,
    loopFilteredIds: subView.visible.map((v) => v.message.id),
  };
  ctx.recorder.event('sup:msg-sender-subidentity', obs);

  const want = {
    loopIsPrimary: false,
    primaryIsPrimary: true,
    primaryVisibleIds: [1, 3, 4],
    primaryFilteredIds: [2],
    safetyBypassCount: 2,
    loopFilteredIds: [2, 3],
  };

  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'msg-sender-subidentity-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-MSG-SENDER-SUBIDENTITY',
    title:
      'Sender sub-identities stay distinct from primary tabs, filter cleanly in OP inbox views, and preserve P0/alert safety bypass',
    run: runScene,
  },
];

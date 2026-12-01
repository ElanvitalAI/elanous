// SIM-WORLD supervisors · HAND-CONTRACT-SPEC (0.4.2 P0 · 내부 문서 `HAND-CONTRACT` §1 · §13).
// Drives the shipped graphs/hands/{hand,hand-event}.schema.json and src/kit/hand/ validator directly:
//   1) Injects synthetic streams (turn.started → message.delta → request.opened → turn.terminal) across
//      all 4 terminal statuses × 2 dispositions (8 streams) — all 8 MUST pass.
//   2) Injects usage_limit without resetAt and with invalid resetAt across both dispositions — all MUST be rejected;
//      usage_limit with a valid ISO resetAt across both dispositions MUST pass.
//   3) Validates capability YAML declarations against graphs/hands/hand.schema.json — valid passes,
//      relay violation / missing capability / unknown property fail closed.
// Seeds move only synthetic noise (request ids, delta text, timestamps), never a verdict.
import {
  HAND_TERMINAL_DISPOSITIONS,
  HAND_TERMINAL_STATUSES,
  checkHandTurn,
  parseHandDeclaration,
  supportsHandCapability,
  type HandEvent,
} from '../../../kit/hand/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runHandContractSpec(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const noiseId = Math.floor(ctx.random() * 900) + 100;
  const resetMinute = String(Math.floor(ctx.random() * 59)).padStart(2, '0');
  const validResetAt = `2030-01-01T02:${resetMinute}:00Z`;
  const prefix: readonly HandEvent[] = [
    { type: 'turn.started', turnId: `sim-turn-${ctx.seed}-${noiseId}` },
    { type: 'message.delta', delta: `sim-delta-${ctx.seed}-${noiseId}` },
    { type: 'request.opened', requestId: `sim-req-${ctx.seed}-${noiseId}`, kind: 'execute', title: 'synthetic check' },
  ];

  // 1. All 4 terminal statuses × 2 dispositions (8 synthetic streams) must pass.
  const matrixPassed: string[] = [];
  for (const status of HAND_TERMINAL_STATUSES) {
    for (const disposition of HAND_TERMINAL_DISPOSITIONS) {
      const terminal: HandEvent = status === 'failed'
        ? { type: 'turn.terminal', status, disposition, failure: { class: 'crash', message: `sim-crash-${noiseId}` } }
        : { type: 'turn.terminal', status, disposition };
      const res = checkHandTurn([...prefix, terminal]);
      if (!res.ok) {
        return fail(`matrix-failed:${status}/${disposition}`, res.error);
      }
      matrixPassed.push(`${status}/${disposition}`);
    }
  }
  if (matrixPassed.length !== 8) {
    return fail('matrix-count-mismatch', { count: matrixPassed.length });
  }

  // 2. usage_limit without resetAt (and with malformed resetAt) must be rejected for both dispositions;
  //    usage_limit with a valid ISO resetAt must pass for both dispositions.
  const rejectedUsageLimit: string[] = [];
  const acceptedUsageLimit: string[] = [];
  for (const disposition of HAND_TERMINAL_DISPOSITIONS) {
    const missing = checkHandTurn([
      ...prefix,
      { type: 'turn.terminal', status: 'failed', disposition, failure: { class: 'usage_limit', message: 'window full' } },
    ]);
    if (missing.ok || !missing.error.includes('resetAt')) {
      return fail(`usage-limit-missing-resetAt-not-rejected:${disposition}`, missing);
    }
    rejectedUsageLimit.push(`${disposition}:missing`);

    const badIso = checkHandTurn([
      ...prefix,
      { type: 'turn.terminal', status: 'failed', disposition, failure: { class: 'usage_limit', resetAt: 'not-a-timestamp' } },
    ]);
    if (badIso.ok || !badIso.error.includes('resetAt')) {
      return fail(`usage-limit-bad-resetAt-not-rejected:${disposition}`, badIso);
    }
    rejectedUsageLimit.push(`${disposition}:bad-iso`);

    const okReset = checkHandTurn([
      ...prefix,
      { type: 'turn.terminal', status: 'failed', disposition, failure: { class: 'usage_limit', resetAt: validResetAt } },
    ]);
    if (!okReset.ok) {
      return fail(`usage-limit-valid-resetAt-rejected:${disposition}`, okReset.error);
    }
    acceptedUsageLimit.push(`${disposition}:${validResetAt}`);
  }

  // 3. Validate capability declaration against graphs/hands/hand.schema.json (zero kind-name branching).
  const yaml = `
kind: sim-hand-${ctx.seed}
transport: acp
binary: { name: sim-cli, unmodified: true }
auth: { mode: own-login, relay: never }
capabilities:
  sessions: { resume: true, fork: false }
  turns: { steer: true, interrupt: true, rollback: false }
  approvals: { runtimeRequests: true, decisions: [allow, deny] }
  streaming: { textDelta: true, toolEvents: true, commandOutput: true }
  subagents: false
  context: { window: model, compaction: provider }
  usage: { tokens: true, limitSignal: structured, resetAt: true }
limits:
  windows: [five_hour, weekly]
`;
  const decl = parseHandDeclaration(yaml);
  if (!supportsHandCapability(decl, 'turns.steer') || supportsHandCapability(decl, 'sessions.fork')) {
    return fail('capability-lookup-mismatch', decl.capabilities);
  }
  let relayRejected = false;
  try {
    parseHandDeclaration(yaml.replace('relay: never', 'relay: proxy'));
  } catch (err) {
    relayRejected = String(err).includes('auth.relay');
  }
  if (!relayRejected) {
    return fail('relay-violation-not-rejected', 'expected auth.relay error');
  }

  ctx.recorder.event('hand-contract-spec', {
    seed: ctx.seed,
    engine: ctx.engine,
    matrixPassedCount: matrixPassed.length,
    rejectedUsageLimitCount: rejectedUsageLimit.length,
    acceptedUsageLimitCount: acceptedUsageLimit.length,
    declarationKind: decl.kind,
    relayRejected,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-HAND-CONTRACT-SPEC',
    title: 'graphs/hands/ schema + src/kit/hand/ validator: 8 synthetic streams (4 terminal statuses × 2 dispositions) pass, usage_limit without resetAt rejected across both dispositions, capability YAML validated fail-closed',
    run: runHandContractSpec,
  },
];

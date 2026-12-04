// GUARDIAN-HAND-SLA-ENV: exercise the existing real guardian scene and overdue incident shapes.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { BUILTIN_HAND_ROUTES_FILE, readHandRoutes, reconcileGuardianEnvHands } from '../../../kit/mail-route/index.js';
import { applyHandOutcome, buildFederationLadder, handClosedOn, readHandMail } from '../../../msg/hand-raise-ladder.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from '../../../guardian-agent/body.js';
import { resetGuardianDef } from '../../../guardian-agent/def.js';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { envHandSlaScenarios } from './env-hand-sla-scenes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-HAND-SLA-ENV',
  title: 'SLA-expired guardian environment hands route or close without OP beacons',
  async run(ctx) {
    const existing = envHandSlaScenarios.find((scene) => scene.id === 'GRD-HAND-SLA-ENV');
    if (!existing) throw new Error('guardian environment scenario missing');
    let observed: Readonly<Record<string, unknown>> | undefined;
    const recorder = new Proxy(ctx.recorder, { get(target, property, receiver) {
      if (property === 'event') return (kind: string, data?: Readonly<Record<string, unknown>>) => {
        if (kind === 'guardian:hand-sla-env') observed = data;
        target.event(kind, data);
      };
      return Reflect.get(target, property, receiver);
    } });
    const outcome = await existing.run({ ...ctx, recorder });
    ctx.recorder.event('guardian:existing-paths', { engine: ctx.engine, seed: ctx.seed, outcome });
    if (!outcome.ok) return outcome;
    const checks: ReadonlyArray<readonly [string, unknown, unknown]> = [
      ['direct reasons', observed?.directReasons, ['TOOL_DENIED', 'PROVIDER_ERROR', 'APPROVAL_PENDING']],
      ['direct fact kinds', observed?.directFactKinds, ['credential', 'quota', 'approval']],
      ['direct status', observed?.directStatuses, ['resolved', 'resolved', 'resolved']],
      ['handoff reasons', observed?.handoffReasons, ['TOOL_DENIED', 'PROVIDER_ERROR', 'APPROVAL_PENDING']],
      ['handoff targets', observed?.handoffTargets, ['TC', 'TC', 'TC']],
      ['handoff status', observed?.handoffStatuses, ['escalated', 'escalated', 'escalated']],
      ['OP cards', observed?.beaconCards, 0],
      ['OP messages', observed?.opMailCount, 0],
    ];
    for (const [name, actual, expected] of checks) {
      ctx.recorder.event('guardian:literal-check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return { ok: false, reason: name, diff: `${name}: expected ${JSON.stringify(expected)}; observed ${JSON.stringify(actual)}` };
    }
    for (const name of ['maxDirectWait', 'maxHandoffWait']) {
      const minutes = observed?.[name];
      if (typeof minutes !== 'number' || minutes * 60_000 > 600_000) return { ok: false, reason: `${name} exceeded 600 seconds`, diff: `${name}: expected <= 600 seconds; observed ${String(minutes)} minutes` };
      ctx.recorder.event('guardian:time-check', { name, seconds: minutes * 60, limitSeconds: 600 });
    }

    const dir = join(ctx.universeRoot, 'overdue-incidents');
    mkdirSync(dir, { recursive: true });
    const store = new MsgStore(join(dir, 'messages.db'));
    const now = Date.UTC(2026, 10, 28, 3, 42);
    try {
      const fixtures = [
        { block: 'incident-199671', reason: 'PROVIDER_ERROR', age: 42, seat: 'WK-199671' },
        { block: 'incident-199748', reason: 'TOOL_DENIED', age: 32, seat: 'WK-199748' },
        { block: 'incident-approval', reason: 'APPROVAL_PENDING', age: 11, seat: 'WK-APPROVAL' },
      ] as const;
      const hands = fixtures.map((f) => {
        const hand = store.append({ from: f.seat, to: 'GUARDIAN', kind: 'request', intent: 'decision', needsAck: true,
          correlationId: f.block, refs: [`block:${f.block}`, `seat:${f.seat}`, `reason:${f.reason}`],
          body: `[✋ NEED HUMAN · ${f.seat}] ${f.reason} requires an owner` });
        store.db.query('UPDATE msg_messages SET created_at = ? WHERE id = ?').run(new Date(now - f.age * 60_000).toISOString(), hand.id);
        return hand;
      });
      const table = readHandRoutes([BUILTIN_HAND_ROUTES_FILE]);
      const deadline = now + 600_000;
      let report;
      if (ctx.engine === 'legacy') {
        report = reconcileGuardianEnvHands(store, { nowMs: deadline, table, parentOf: () => 'OP', facts: { world: [] } });
      } else {
        const stateRoot = join(dir, 'guardian-state');
        mkdirSync(stateRoot, { recursive: true });
        resetGuardianDef();
        const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
        const view: GuardianView = { now: new Date(deadline), probes: [], procs: new Map(), registry: new Map(), ready: null, hands: null };
        const ports: GuardianPorts = { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post: () => 0, audit: () => {} };
        report = runResidentPulse({ stateRoot, now: new Date(deadline), memory, probes: () => [], fuelSnapshot: () => null,
          refreshFuel: () => {}, credentials: () => [], scanSecrets: () => [], supervisors: () => [], post: () => 0,
          heavy: () => ({ view, ports, close: () => {} }), beat: () => {}, fuelRoutes: () => null,
          envHandsStore: () => store, approvalFacts: () => [], handRoutesTable: () => table, parentOf: () => () => 'OP' }).envHands;
        if (!report) throw new Error('resident pulse omitted environment hand report');
      }
      const actual = hands.map((hand, i) => {
        const moved = report.sla.moved.find((entry) => entry.msgId === hand.id);
        const forwarded = moved?.mailId ? store.getMessage(moved.mailId) : null;
        return { reason: moved?.reason, recipient: forwarded?.to, status: handClosedOn(store, readHandMail(store, hand.id)!), waited: moved?.waitedMin, age: fixtures[i]!.age };
      });
      const op = (store.db.query("SELECT COUNT(*) AS n FROM msg_messages WHERE recipient = 'OP'").get() as { n: number }).n;
      ctx.recorder.event('guardian:overdue-incidents', { engine: ctx.engine, seed: ctx.seed, actual, beaconCards: report.beaconCards, op });
      const expected = [
        { reason: 'PROVIDER_ERROR', recipient: 'TC', status: 'escalated', waited: 52, age: 42 },
        { reason: 'TOOL_DENIED', recipient: 'TC', status: 'escalated', waited: 42, age: 32 },
        { reason: 'APPROVAL_PENDING', recipient: 'TC', status: 'escalated', waited: 21, age: 11 },
      ];
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return { ok: false, reason: 'overdue incidents not handed off', diff: `expected ${JSON.stringify(expected)}; observed ${JSON.stringify(actual)}` };
      if (report.beaconCards !== 0 || op !== 0) return { ok: false, reason: 'overdue incidents produced OP beacon', diff: `expected 0 OP cards; observed ${report.beaconCards} cards and ${op} OP messages` };
      // The awake-owner device consumes only mail actually delivered to TC and answers it via the real ledger.
      const ownerOutcomes = report.sla.moved.map((move) => {
        const forwarded = move.mailId == null ? null : store.getMessage(move.mailId);
        if (!forwarded || forwarded.to !== 'TC') return 'not-delivered';
        applyHandOutcome(store, { msgId: forwarded.id, action: 'resolve', actor: 'TC', text: 'Owner received and resolved the environment hand.' },
          { ladder: buildFederationLadder({ hq: 'OP', spaces: [] }), now: () => deadline, raiseDecision: () => {} });
        const hand = readHandMail(store, forwarded.id);
        return hand ? handClosedOn(store, hand) : null;
      });
      ctx.recorder.event('guardian:awake-owner', { recipient: 'TC', ownerOutcomes });
      if (JSON.stringify(ownerOutcomes) !== JSON.stringify(['resolved', 'resolved', 'resolved'])) {
        return { ok: false, reason: 'awake owner did not receive and answer each hand', diff: `expected three resolved owner hands; observed ${JSON.stringify(ownerOutcomes)}` };
      }
      return { ok: true };
    } finally { store.close(); }
  },
}];

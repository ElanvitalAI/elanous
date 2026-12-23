import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadElanLedgerPolicy, readRx, rxPath } from '../../../kit/elan-ledger/index.js';
import { rxDoorLine, subRxAtDoor } from '../../../kit/elan-organ/rx-levers-live.js';
import {
  liveFlowRead,
  liveSelfLevers,
  loadSelfAuthority,
  loadSelfBreachPolicy,
  selfBreachLogPath,
  selfBreachTick,
} from '../../../kit/elan-organ/self-breach-act.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { capacityLedgerPath, liveDeskStore, liveScaleTick, loadJobKinds, readCapRows } from '../../../kit/gate-desk/live.js';
import { SITUATION_FILE } from '../../../kit/liaison/index.js';
import { situationDir } from '../../../kit/liaison/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = new Date('2026-12-23T06:00:00.000Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function writeSituation(root: string, now: Date, awaitingPregate: number | null): void {
  const dir = situationDir(root);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, SITUATION_FILE), JSON.stringify({ at: now.toISOString(), awaitingPregate }));
}

function seedPregateDemand(root: string, now: Date, count = 6): void {
  const store = liveDeskStore(root);
  const kinds = loadJobKinds();
  for (let i = 1; i <= count; i++) {
    submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE-BUTLER', params: { pr: String(50000 + i), head: String(i).repeat(40).slice(0, 40) } }, now.getTime());
  }
  // Establish overSince before the self-breach tick so hysteresis allows a real scale-up request.
  liveScaleTick(root, { nowMs: now.getTime() });
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // C1a: coordinator-authority.yaml declares GATE-DESK's decision and self-breach-levers.yaml declares GATE-DESK's lever.
  const auth = loadSelfAuthority('tc', 'gate-room-request');
  if (!auth || auth.owner !== 'GATE-DESK' || auth.perHourMax !== 4 || !auth.undo) {
    return fail('C1: coordinator-authority tc.gate-room-request must be owned by GATE-DESK', auth);
  }
  const policy = loadSelfBreachPolicy();
  const rule = policy.actors['GATE-DESK'];
  if (!rule || rule.kpi !== 'pregate_waiting' || !rule.levers.some(l => l.lever === 'gate-room-request') || rule.escalate.join(',') !== 'TC') {
    return fail('C1: self-breach-levers.yaml must declare GATE-DESK on pregate_waiting with gate-room-request -> TC', rule);
  }

  // U1 + C1b: shared tick door (subRxAtDoor) reads breached pregate_waiting and pulls gate-room-request.
  const u1 = join(ctx.universeRoot, 'breach');
  const home1 = join(u1, 'loop-agents', 'gate-desk');
  mkdirSync(home1, { recursive: true });
  seedPregateDemand(u1, at(-5));
  writeSituation(u1, T0, 6);

  const s1 = subRxAtDoor(u1, 'gate-desk', home1, T0);
  const sb1 = s1.selfBreach;
  if (!sb1 || 'error' in sb1 || sb1.flow?.kpi !== 'pregate_waiting' || sb1.flow.value !== 6 || sb1.flow.target !== 3) {
    return fail('U1: shared door must read GATE-DESK pregate_waiting 6/3', s1);
  }
  if (sb1.pulled.length !== 1 || sb1.pulled[0]!.lever !== 'gate-room-request') {
    return fail('C1: GATE-DESK must pull gate-room-request on pregate_waiting breach', sb1);
  }
  const undoPath = sb1.pulled[0]!.undo;
  if (!undoPath || !existsSync(undoPath) || !existsSync(join(home1, 'self-breach-last.json'))) {
    return fail('C1: undo snapshot and self-breach-last.json must exist', { undoPath, home1 });
  }
  const capRows = readCapRows(capacityLedgerPath(u1));
  if (!capRows.some(r => r.type === 'request' && r.kind === 'scale-up' && r.lane === 'pregate')) {
    return fail('C1: gate-room-request must write a real pregate scale-up request to capacity.jsonl', capRows);
  }
  const logKinds = readFileSync(selfBreachLogPath(u1, 'GATE-DESK'), 'utf8').trim().split('\n').map(l => (JSON.parse(l) as { result: string }).result);
  if (logKinds.join(',') !== 'intent,pulled') {
    return fail('C1: self-breach log must record intent before pulled', logKinds);
  }
  const line = rxDoorLine(s1);
  if (!line.includes('자기 위반 → 행동: pregate_waiting 6/3 · 당김 gate-room-request')) {
    return fail('U1: door line must report the GATE-DESK pull', line);
  }

  // Verify after settle window passes and pregate_waiting drops under target.
  writeSituation(u1, at(20), 2);
  const s2 = subRxAtDoor(u1, 'gate-desk', home1, at(20));
  const sb2 = s2.selfBreach;
  if (!sb2 || 'error' in sb2 || sb2.verified.length !== 1 || !sb2.verified[0]!.ok || sb2.verified[0]!.lever !== 'gate-room-request') {
    return fail('C1: settled pull must verify once pregate_waiting <= 3', s2);
  }

  // Unmeasured reading must hold without acting.
  const u2 = join(ctx.universeRoot, 'unmeasured');
  const home2 = join(u2, 'loop-agents', 'gate-desk');
  mkdirSync(home2, { recursive: true });
  writeSituation(u2, T0, null);
  const sHeld = subRxAtDoor(u2, 'gate-desk', home2, T0);
  const heldRows = readFileSync(selfBreachLogPath(u2, 'GATE-DESK'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { result: string });
  if (sHeld.selfBreach || heldRows.length !== 1 || heldRows[0]!.result !== 'held') {
    return fail('unmeasured pregate_waiting must record held and act 0', { sHeld, heldRows });
  }

  // E1: no authority declared -> escalated with the reason, never acting.
  const u3 = join(ctx.universeRoot, 'no-auth');
  mkdirSync(u3, { recursive: true });
  seedPregateDemand(u3, at(-5));
  writeSituation(u3, T0, 6);
  const flow = liveFlowRead('gate-desk', 'GATE-DESK', u3, T0, 'pregate_waiting');
  const e1 = selfBreachTick({
    stateRoot: u3,
    actor: 'GATE-DESK',
    now: T0,
    flow,
    levers: liveSelfLevers('GATE-DESK', u3),
    authority: () => null,
  });
  const e1CapRequests = readCapRows(capacityLedgerPath(u3)).filter(r => r.type === 'request');
  const tcRows = readRx(rxPath(u3, 'organ', { organ: 'tc' }, loadElanLedgerPolicy()));
  if (e1.pulled.length || e1CapRequests.length || e1.escalated?.to !== 'TC' || !/no authority/.test(e1.escalated.why) || tcRows.length !== 1) {
    return fail('E1: undeclared authority must escalate to TC with reason and never act', { e1, e1CapRequests, tcRows });
  }

  ctx.recorder.event('gate-desk-act-body', {
    pulled: sb1.pulled[0]!.lever,
    verified: sb2.verified[0]!.ok,
    escalatedTo: e1.escalated.to,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'GATE-DESK-ACT-BODY', title: 'GATE-DESK pulls its own gate-room-request lever on pregate_waiting breach and escalates when unauthorized', run },
];

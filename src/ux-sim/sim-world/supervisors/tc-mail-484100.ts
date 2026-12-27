import { readRx } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { intakeOrganMail } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { createBody, type TrainManagerDeps } from '../../../loop-agent/bodies/train-manager.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { readRuntimePins, putRuntimePin, releaseRuntimePin } from '../../../kit/lane-pins/index.js';
import type { LedgerRow } from '../../../land-graph/land-graph.js';
import { pr } from './delegates.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic reconstruction; this establishes intake only, not the disposition of the historical request.
const body = '[기차 매니저 → L0 TC] HAND-106 mail#483812: 권한 밖 명령 요청 {"cmd":"propose-pin","target":"lane:src/kit/remote-hand/hq-gate-wrapper.test.ts","why":"hot_file_churn_refusals 4/60m 위반';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-484100', title: 'Synthetic train manager escalation intake',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 484100, from: 'TRAIN-MANAGER', kind: 'request', body, refs: ['loop:train-manager'] };
    const goals: Array<{ id: string; owner: string; source: number; claim: string }> = [];
    let acked = false; let replies = 0;
    const port = ctx.recorder.wrapSeams({ unread: () => acked ? [] : [mail], reply: () => { replies++; }, ack: () => { acked = true; },
      fileGoal: (id: string, _title: string, owner: string, source: number, _body: string, claim: string) => {
        goals.push({ id, owner, source, claim }); return id;
      } });
    const now = new Date('2026-12-24T03:00:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const mailRows = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).filter(r => r.id === 'tc:mail#484100');
    if (acked || replies || goals.length || mailRows.length !== 1 || mailRows[0]?.status !== 'open' || !mailRows[0]?.why?.includes('cause not known')) return { ok: false, diff: 'mail must remain unread with one open row' };
    // The mail has no PR order, so it is not an authorization to execute its command. The
    // train manager's own authority observes current facts and applies a reversible pin.
    const root = join(ctx.universeRoot, 'train');
    const file = 'src/kit/remote-hand/hq-gate-wrapper.test.ts';
    const prs = [pr(51001, [file]), pr(51002, [file]), pr(51003, [file])];
    const rows: LedgerRow[] = [51001, 51002, 51003, 51002].map((n, i) => ({
      at: new Date(now.getTime() - (i + 1) * 60000).toISOString(), pr: n,
      head: `old${i}`, mode: 'live', event: 'refused', cls: 'merge-conflict', why: 'fixture',
    } as LedgerRow));
    const card = loadCard('train-manager');
    const deps: TrainManagerDeps = {
      readLedger: () => rows, listPrs: async () => prs, policy: () => null,
      post: () => 1, runtimePins: ms => readRuntimePins(root, ms),
      putPin: (pin, ms) => { putRuntimePin(root, pin, ms); },
      releasePin: (f, ms) => releaseRuntimePin(root, f, ms),
    };
    const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {}, llm: null };
    const train = createBody({ stateRoot: root, card }, deps);
    const report = await tickAgent(card, train, ports, now);
    if (report.kpi !== 4 || JSON.stringify(report.acted) !== JSON.stringify(['apply-pin:lane:src/kit/remote-hand/hq-gate-wrapper.test.ts']))
      return { ok: false, diff: `Train manager must apply its own authorized pin for four refusals: ${JSON.stringify(report.acted)} kpi ${report.kpi}` };
    const pins = readRuntimePins(root, now.getTime());
    if (pins.length !== 1 || pins[0]?.file !== 'src/kit/remote-hand/hq-gate-wrapper.test.ts' || pins[0]?.by !== 'TRAIN-MANAGER' || pins[0]?.prs.length !== 3)
      return { ok: false, diff: 'Authorized runtime pin must be durably recorded for the requested lane' };
    const again = await tickAgent(card, train, ports, new Date(now.getTime() + 60000));
    if (again.acted.length !== 0 || readRuntimePins(root, now.getTime() + 60000).length !== 1)
      return { ok: false, diff: 'Replaying the train tick must not apply a second pin' };
    if (readRuntimePins(root, now.getTime() + 120 * 60000).length !== 0)
      return { ok: false, diff: 'Runtime pin must expire at its authorized TTL' };
    const failedRoot = join(ctx.universeRoot, 'unreadable');
    const failedPorts: AgentPorts = { memory: fileAgentMemory(failedRoot, card.id, card.supervisor), post: () => null, beat: () => {}, llm: null };
    const failedDeps: TrainManagerDeps = { ...deps, readLedger: () => null, runtimePins: ms => readRuntimePins(failedRoot, ms), putPin: (pin, ms) => { putRuntimePin(failedRoot, pin, ms); } };
    const failed = await tickAgent(card, createBody({ stateRoot: failedRoot, card }, failedDeps), failedPorts, now);
    if (failed.kpi !== null || failed.acted.length !== 0 || readRuntimePins(failedRoot, now.getTime()).length !== 0)
      return { ok: false, diff: 'Unreadable ledger must not authorize a pin or report a zero KPI' };
    const heldRoot = join(ctx.universeRoot, 'held');
    const heldPorts: AgentPorts = { memory: fileAgentMemory(heldRoot, card.id, card.supervisor), post: () => null, beat: () => {}, llm: null, holdOn: () => 'HOLD-OP-1' };
    const heldDeps: TrainManagerDeps = { ...deps, runtimePins: ms => readRuntimePins(heldRoot, ms), putPin: (pin, ms) => { putRuntimePin(heldRoot, pin, ms); } };
    const held = await tickAgent(card, createBody({ stateRoot: heldRoot, card }, heldDeps), heldPorts, now);
    if (held.acted.length !== 0 || readRuntimePins(heldRoot, now.getTime()).length !== 0 || !(held.deferred ?? []).some(x => x.includes('HOLD-OP-1')))
      return { ok: false, diff: 'A hold must prevent the runtime pin' };
    ctx.recorder.event('tc-mail-484100.intake', { result: 'filed-once', disposition: 'train-manager-runtime-pin' });
    return { ok: true };
  },
}];

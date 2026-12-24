// TC-MAIL-458259: distinguish the ready backlog KPI from the number of eligible hands.
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { intakeOrganMail, liveOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-mail.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { createBody, type DspDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-458259',
  title: 'DSP backlog demand and unavailable hands',
  async run(ctx) {
    const now = new Date('2026-12-23T05:40:00.000Z');
    const storePath = join(ctx.universeRoot, 'tc-mail.sqlite');
    // Reserve the synthetic message id without posting hundreds of thousands of unrelated messages.
    const seedStore = new MsgStore(storePath);
    seedStore.close();
    const db = new Database(storePath);
    db.query("INSERT OR REPLACE INTO sqlite_sequence(name, seq) VALUES ('msg_messages', 458258)").run();
    db.close();
    const store = new MsgStore(storePath, { now: () => now });
    const ask = '[DSP (배정자) → TC] LAND-GRAPH mail#458168: mail#458168 처리 중 14:40 빈손 요청 손과 적격 유휴 0, KPI 표시 626과 틱 기록 1 불일치 확인 요청; HAND-110·HAND-105 적격 손 없음 실패';
    const sent = store.post({ from: 'DSP', to: 'TC', kind: 'request', body: ask });
    store.close();
    const tc = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!tc || sent.id !== 458259) return { ok: false, reason: 'Synthetic TC request was not created', diff: JSON.stringify({ id: sent.id }) };
    const live = liveOrganMail(storePath);
    const filed: Array<{ cell: string; title: string; owner: string; mail: number | string; body: string; claim: string }> = [];
    const port = { ...live, fileGoal: (cell: string, title: string, owner: string, mail: number | string, body: string, claim: string) => {
      filed.push({ cell, title, owner, mail, body, claim }); return cell;
    } };
    const intake = intakeOrganMail(tc, 'tc-super-agent', ctx.universeRoot, now, port);
    const replay = intakeOrganMail(tc, 'tc-super-agent', ctx.universeRoot, now, port);
    const rows = readRx(prescriptionsPath(ctx.universeRoot, 'tc'));
    const checkStore = new MsgStore(storePath);
    const unread = checkStore.listByRecipient('TC');
    const replies = checkStore.listByRecipient('DSP');
    const receipts = checkStore.listReceipts({ messageId: 458259 });
    checkStore.close();
    const mailEvidence = { intake, replay, filed, rows, unread: unread.length, replies: replies.map(m => ({ replyTo: m.replyTo, body: m.body })), receipts };
    ctx.recorder.event('tc-mail-intake', mailEvidence);
    if (intake.read !== 1 || intake.routed?.['fleet-goal'] !== 1 || replay.read !== 0 || filed.length !== 1
      || filed[0]?.cell !== 'TC-MAIL-458259' || filed[0]?.mail !== 458259 || filed[0]?.owner !== 'TC'
      || filed[0]?.body !== ask || !filed[0]?.claim.includes('HAND-110·HAND-105')
      || !rows.some(r => r.id === 'tc:mail#458259' && r.status === 'verified') || unread.length !== 0
      || replies.filter(m => m.replyTo === 458259).length !== 1 || !receipts.some(r => r.state === 'seen')) {
      return { ok: false, reason: 'TC mail intake did not file and acknowledge the request once', diff: JSON.stringify(mailEvidence) };
    }
    const card = loadCard('dsp');
    const memory = fileAgentMemory(ctx.universeRoot, card.id, card.supervisor);
    const ports: AgentPorts = { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null };
    const deps: DspDeps = {
      readHands: () => [{ seat: 'HAND-110', state: 'working', cell: 'BUSY-110' }, { seat: 'HAND-105', state: 'working', cell: 'BUSY-105' }],
      readCells: () => ({ version: '0.4.27', cells: Array.from({ length: 626 }, (_, i) => ({ id: `READY-${i}`, title: 'Ready', status: 'yellow' as const, priority: 'P1', paths: [] })) }),
      readHints: () => ({}), hint: () => { throw new Error('unexpected hint'); }, unhint: () => false,
      modelFor: () => ({ line: 'model: easy', tier: 'easy' }), post: () => null, wake: () => 'unexpected wake',
    };
    const body = createBody({ stateRoot: ctx.universeRoot, card }, deps);
    const tick = await tickAgent(card, body, ports, now);
    const actionCtx = { now, card, state: memory.readState(), recall: null, level: 'live' as const, obs: {}, by: 'DSP' } as Parameters<(typeof body.actions)[string]['run']>[1];
    const a = await withPolicies(card.policies, async () => body.actions.assign!.run('READY-0@HAND-110', actionCtx));
    const b = await withPolicies(card.policies, async () => body.actions.assign!.run('READY-1@HAND-105', actionCtx));
    const cases = memory.cases(100);
    const tickCase = cases.find(c => c.kind === 'tick');
    const observed = { kpi: tick.kpi, kpiLine: tick.kpiLine, tick: tickCase?.why, a, b };
    ctx.recorder.event('dsp-demand', observed);
    if (tick.kpi !== 626 || !tickCase?.why.includes('626') || a.ok || a.line !== 'HAND-110: No eligible idle hand' || b.ok || b.line !== 'HAND-105: No eligible idle hand') {
      return { ok: false, reason: 'DSP backlog or unavailable hand outcome differs', diff: JSON.stringify(observed) };
    }
    return { ok: true };
  },
}];

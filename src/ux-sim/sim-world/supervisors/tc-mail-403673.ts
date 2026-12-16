import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

const body = '[graph-trigger exception] dsp-agent window 2026-12-15T19:42:00.000Z (live) failed 2/2 attempts: graph run failed: tick: Command failed: timed out after 600000 ms: supply watermark · unknown · 큐 110 · pregate ? · 배치 ? · 실행 중 손 15 · 칸 0 · watermark not crossed supply refill · filled · 큐 11/15 · 빈 호스트 2 · 주입 15 · pin 높음 2·중간 3·낮음 6 · 사다리 승급 1·낮음주입 1·대기 1 · queue 11 → 15 (line 15) · injected 4 · authored 11 · ladder promoted 1 · low-brief 1 · pending 1 · tiers P0/P1 53→11→4 · promote asked 8 · first pass injected 11. Goal: file-mtime {stateRoot}/loop-agents/dsp/last-tick.json. Re-run: eln loop trigger retry dsp-agent --window 2026-12-15T19:42:00.000Z. Owner supervisor: loop:dsp';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-403673', title: 'dsp-agent exception is delegated with evidence-based recovery',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 403673, from: 'GRAPH-TRIGGER', kind: 'request', body };
    const other = { ...mail, id: 403674, body: body.replaceAll('2026-12-15T19:42:00.000Z', '2026-12-15T19:43:00.000Z') };
    const goals: { id: string; owner: string; source: number; body: string; claim: string }[] = [];
    let replies = 0; let seen = false;
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail, other],
      reply: () => { replies++; },
      ack: (address: string, id: number, options?: { seenRequired?: boolean }) => { seen ||= address === 'TC' && id === mail.id && options?.seenRequired === true; },
      fileGoal: (id: string, _title: string, owner: string, source: number, goalBody: string, claim: string) => { goals.push({ id, owner, source, body: goalBody, claim }); return id; },
    });
    const now = new Date('2026-12-15T19:50:00Z');
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const goal = goals[0]; const claim = `[GRAPH-TRIGGER mail#403673] ${body}`;
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === 'tc:mail#403673');
    if (!seen || replies !== 2 || goals.length !== 2 || goal?.id !== 'TC-MAIL-403673' || goal.owner !== 'TC' || goal.source !== mail.id || goal.claim !== claim || row?.symptom !== claim || row.actor !== 'DSP' || row.door !== 'fleet-goal' || row.status !== 'verified') return { ok: false, diff: 'mail not preserved and delegated exactly once' };
    if (!goal.body.startsWith(body + '\n\n') || !['두 시도', 'loop:dsp', 'eln loop trigger retry', 'mtime', '직접', '미결', 'watermark'].every(s => goal.body.includes(s))) return { ok: false, diff: 'missing retry, evidence, and no-fabrication recovery guidance' };
    if (goals[1]?.body !== other.body) return { ok: false, diff: 'guidance leaked to a different window' };
    return { ok: true };
  },
}];

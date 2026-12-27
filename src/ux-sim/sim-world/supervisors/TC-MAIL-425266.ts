import { writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { CommitmentLedger } from '../../../commitment/ledger.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { armWaker, evaluateWaker, measurePredicate } from '../../../msg/self-timer-watch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-425266', title: 'OP expiry reports the actual file probe even when a receipt arrives later',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const mail = { id: 425266, from: 'OP', kind: 'request', at: '2026-12-18T00:30:00Z',
      body: 'w1787–1789 만료 알림은 file exists라고 했으나 OP 직접 Read는 파일 없음. 관측·감시 수리선에서 재현해 주세요.' };
    const goals: string[] = [];
    let seen = false;
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail], ack: (_address: string, id: number) => { seen ||= id === mail.id; }, reply: () => {},
      fileGoal: (id: string) => { goals.push(id); return id; },
    });
    let clock = new Date(mail.at);
    const tick = () => intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, clock, port);
    tick();
    tick();
    const row = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === 'tc:mail#425266');
    if (goals.length || seen || row?.status !== 'open' || row.actor !== 'DSP' || row.door !== 'fleet-goal' || !row.why?.includes('cause not known') || row.symptom !== `mail #425266 from OP: ${mail.body.slice(0, 160)}`) return { ok: false, diff: 'expected unread mail and an open fleet row without a cell' };

    const now = () => clock;
    const emit = () => {};
    const ledger = new CommitmentLedger({ root: join(ctx.universeRoot, 'ledger'), now, emit, newId: () => 'c-1f73e042' });
    const path = join(ctx.universeRoot, 'receipt.md');
    const condition = 'file:' + path;
    const seat = mail.from;
    const { entry } = ledger.add({ seat, sessionId: 'op', text: 'Watch ' + condition, evidence: 'msg:425266', doneWhen: condition });
    const notices: string[] = [];
    const deps = { ledger, now, emit, root: join(ctx.universeRoot, 'wakers'), newId: () => 'w-d13accd0',
      postNotice: async (_seat: string, body: string) => notices.push(body) };
    const { waker } = armWaker({ seat, commitmentId: entry.id, condition, autoClose: true }, deps);
    clock = new Date(waker.deadlineAt);
    const result = await evaluateWaker(seat, waker.id, deps);
    const notice = notices[0] ?? '';
    if (result.outcome !== 'expired' || notices.length !== 1 || ledger.get(seat, entry.id)?.status !== 'open' ||
        !notice.includes(`NOT MET · facts: file not found ${path} (host=${hostname()}, checkedAt=${waker.deadlineAt})`) || notice.includes('facts: file exists'))
      return { ok: false, diff: 'missing receipt expiry: ' + notice.split('\n')[1] };
    writeFileSync(path, 'late receipt');
    const late = await measurePredicate(condition, { seat, sinceIso: mail.at }, deps);
    const replay = await evaluateWaker(seat, waker.id, deps);
    if (late.kind !== 'met' || late.evidence !== 'file exists ' + path || replay.outcome !== 'closed' || notices.length !== 1)
      return { ok: false, diff: 'late receipt must satisfy only a fresh check' };

    // No waker tick occurs until after the deadline and after the receipt arrives.
    clock = new Date(mail.at);
    const delayedPath = join(ctx.universeRoot, 'delayed-receipt.md');
    const delayedCondition = 'file:' + delayedPath;
    const delayedLedger = new CommitmentLedger({ root: join(ctx.universeRoot, 'delayed-ledger'), now, emit, newId: () => 'c-delayed' });
    const delayedEntry = delayedLedger.add({ seat, sessionId: 'op', text: 'Watch delayed receipt', evidence: 'msg:425266', doneWhen: delayedCondition }).entry;
    const delayedNotices: string[] = [];
    const delayedDeps = { ledger: delayedLedger, now, emit, root: join(ctx.universeRoot, 'delayed-wakers'), newId: () => 'w-delayed',
      postNotice: async (_seat: string, body: string) => delayedNotices.push(body) };
    const delayedWaker = armWaker({ seat, commitmentId: delayedEntry.id, condition: delayedCondition, autoClose: true }, delayedDeps).waker;
    const before = await measurePredicate(delayedCondition, { seat, sinceIso: mail.at }, delayedDeps);
    clock = new Date(Date.parse(delayedWaker.deadlineAt) + 1000);
    writeFileSync(delayedPath, 'late receipt');
    const delayedTick = await evaluateWaker(seat, delayedWaker.id, delayedDeps);
    const fresh = await measurePredicate(delayedCondition, { seat, sinceIso: mail.at }, delayedDeps);
    const delayedReplay = await evaluateWaker(seat, delayedWaker.id, delayedDeps);
    return before.kind === 'not-met' && delayedTick.outcome === 'expired' &&
      delayedLedger.get(seat, delayedEntry.id)?.status === 'open' && delayedNotices.length === 1 &&
      fresh.kind === 'met' && delayedReplay.outcome === 'closed'
      ? { ok: true } : { ok: false, diff: `delayed first tick: ${delayedTick.outcome}, commitment: ${delayedLedger.get(seat, delayedEntry.id)?.status}` };
  },
}];

import { writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { CommitmentLedger } from '../../../commitment/ledger.js';
import { intakeOrganMail } from '../../../kit/elan-organ/coordinator-observe.js';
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
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail], ack: () => {}, reply: () => {},
      fileGoal: (id: string) => { goals.push(id); return id; },
    });
    let clock = new Date(mail.at);
    const tick = () => intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, clock, port);
    tick();
    tick();
    if (goals.join() !== 'TC-MAIL-425266') return { ok: false, diff: 'expected one goal across mail replay' };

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
    return late.kind === 'met' && late.evidence === 'file exists ' + path && replay.outcome === 'closed' && notices.length === 1
      ? { ok: true } : { ok: false, diff: 'late receipt must satisfy only a fresh check' };
  },
}];

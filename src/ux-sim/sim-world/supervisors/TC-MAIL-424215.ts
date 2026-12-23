import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { groupLoadCauses, loadMandate } from '../../../kit/op-mandate/index.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic snapshot and mail from the board claim. The intake tick is five minutes after delivery.
const body = '[OP · 오더 · 기한 30분 · 다음 틱 검증] 원격 손 ssh 문 우회 1.2코어(bun 4개 · sshd-session 자식) — 넥서스 원격 문(403) 수리가 주범 · 칸 HQ-REMOTE-HANDS-403-SSH-FALLBACK · 손 TUI 정리 아님 · 승격 아님 · HQ load/cpu 2.84 · causes worktrees@OP=113 · ssh-fallback=1.2';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-424215', title: 'TC preserves the SSH fallback deadline and next-tick Nexus checks',
  async run(ctx) {
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ missing' };
    const samples = groupLoadCauses(loadMandate().hq_overload, [
      { pid: 10, cmd: 'sshd-session: remote', pcpu: 0 },
      ...[11, 12, 13, 14].map(pid => ({ pid, ppid: 10, cmd: 'bun eln work hq-tool', pcpu: 30 })),
      { pid: 15, cmd: 'bun eln', pcpu: 90 },
    ], [{ seat: 'OP', count: 113 }]);
    const ssh = samples.find(s => s.cause === 'ssh-fallback');
    if (ssh?.value !== 1.2 || ssh.count !== 4) return { ok: false, diff: 'incorrect SSH attribution' };
    const mail = { id: 424215, from: 'OP', kind: 'request', at: '2026-12-18T20:00:00Z', body };
    const other = { ...mail, id: 424216, body: body.replace('HQ-REMOTE-HANDS-403-SSH-FALLBACK', 'OTHER') };
    const goals: { id: string; owner: string; source: number | string; body: string; claim: string }[] = [];
    const seen = new Set<number>();
    const port = ctx.recorder.wrapSeams({
      unread: () => [mail, other],
      reply: () => {},
      ack: (address: string, id: number, opts?: { seenRequired?: boolean }) => {
        if (address === 'TC' && opts?.seenRequired) seen.add(id);
      },
      fileGoal: (id: string, _title: string, owner: string, source: number | string, body: string, claim: string) => {
        goals.push({ id, owner, source, body, claim });
        return id;
      },
    });
    const tick = (at: string) => intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, new Date(at), port);
    tick('2026-12-18T20:05:00Z');
    tick('2026-12-18T20:15:00Z');
    const rows = readRx(prescriptionsPath(ctx.universeRoot, organ.id));
    const row = rows.find(r => r.id === 'tc:mail#424215');
    const goal = goals[0];
    if (goals.length !== 2 || goal?.id !== 'TC-MAIL-424215' || goal.owner !== 'TC' || goal.source !== mail.id ||
        goal.claim !== `[OP mail#424215] ${body}` || !seen.has(mail.id) || row?.actor !== 'DSP' || row.status !== 'verified')
      return { ok: false, diff: 'expected one TC goal and seen receipt on replay' };
    if (row.due !== '2026-12-18T20:30:00.000Z') return { ok: false, diff: `OP deadline drifted to ${row.due}` };
    if (goals[1]?.body !== other.body || rows.find(r => r.id === 'tc:mail#424216')?.due !== '2026-12-18T21:05:00.000Z')
      return { ok: false, diff: 'unrelated OP order changed' };
    const checks = [row.due, 'HQ-REMOTE-HANDS-403-SSH-FALLBACK', '/hq/q', '/hq/mail/stream', '403', '다음 틱', 'ssh-fallback', '손 TUI 정리', '승격 금지'];
    if (!goal.body.startsWith(body + '\n\n') || !checks.every(s => goal.body.slice(body.length).includes(s)))
      return { ok: false, diff: 'missing Nexus recovery or next-tick evidence requirements' };
    // A failed first delegation must keep its original deadline on the next tick,
    // even when the mail has no send time or its send time is in the future.
    for (const [id, at] of [[424217, undefined], [424218, '2026-12-18T23:00:00Z']] as const) {
      const retryMail = { ...mail, id, at };
      let attempts = 0;
      let delegated = '';
      const retryPort = ctx.recorder.wrapSeams({
        unread: () => [retryMail],
        reply: () => {},
        ack: () => {},
        fileGoal: (_id: string, _title: string, _owner: string, _source: number | string, goalBody: string) => {
          attempts++;
          if (attempts === 1) throw new Error('simulated first delegation failure');
          delegated = goalBody;
          return `TC-MAIL-${id}`;
        },
      });
      intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, new Date('2026-12-18T20:05:00Z'), retryPort);
      const first = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === `tc:mail#${id}`);
      if (first?.status === 'verified' || first?.due !== '2026-12-18T20:35:00.000Z')
        return { ok: false, diff: `first failed delegation did not retain its deadline for ${id}` };
      intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, new Date('2026-12-18T20:15:00Z'), retryPort);
      const final = readRx(prescriptionsPath(ctx.universeRoot, organ.id)).find(r => r.id === `tc:mail#${id}`);
      if (attempts !== 2 || final?.status !== 'verified' || final.due !== first.due || !delegated.includes(final.due))
        return { ok: false, diff: `retry deadline mismatch for ${id}: first=${first.due}, final=${final?.due}, body=${delegated}` };
    }
    return { ok: true };
  },
}];

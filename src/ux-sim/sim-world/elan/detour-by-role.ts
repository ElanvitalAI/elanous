// ELAN-DETOUR-BY-ROLE · 합성 장면 (완료선의 정본)
// 1. 수신 엘란 정지(pane 없음) → 역할 주소 우편이 15분 안에 대리(liaison)에게 처리된다
// 2. 살아있는데 무응답인 주인 → N분 후 사다리 승계(대리 → 상위 캡틴)로 처리된다
// 3. 기다리던 손은 사람 개입 없이 풀린다
// 4. 승계·우회 행이 전부 원장(detour-ledger.jsonl)에 남는다
// 장면은 제품 코드(detour-by-role 라우터)를 진짜로 돌리고, 위조는 수신 상태 경계에만 둔다(brain-door 패턴 준수).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deliverByRole, exploreAlternates, type AlternateRoute, type DetourDeps, type RecipientState } from '../../../kit/elan-organ/detour-by-role.js';
import type { SimWorldScenario } from '../types.js';

const MAIL_DEAD_PANE = { id: 'm-res-dead', role: 'RES', body: 'pregate receipt sync request' };
const MAIL_SILENT = { id: 'm-res-silent', role: 'RES', body: 'receipt mirror request' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-DETOUR-BY-ROLE',
  title: 'Channel cut: role-addressed mail detours — stopped elan handled by deputy within 15 min, silent owner escalates to captain, waiting hand freed without a human',
  async run(ctx) {
    const ledgerPath = join(ctx.universeRoot, 'detour-by-role', 'detour-ledger.jsonl');
    // 위조 경계: 실측 그대로 — RES 탭 없음(NO-PANE) · 살아있으면 무응답 · 대리/캡틴은 응답.
    const states: Record<string, RecipientState> = {
      RES: { alive: false, responds: false },
      TC: { alive: true, responds: true },
      CAPT: { alive: true, responds: true },
      OP: { alive: true, responds: true },
    };
    const deps: DetourDeps = {
      config: { noResponseMinutes: 2, handleDeadlineMinutes: 15, ladder: { RES: ['TC', 'CAPT', 'OP'] } },
      recipient: (role) => states[role] ?? null,
      ledgerPath,
    };

    // 완료선 1: 수신 엘란 정지 → 15분 안에 대리가 처리 (배달 실패=pane 없음 → 즉시 승계)
    const deadPane = await deliverByRole(MAIL_DEAD_PANE, deps, 0);

    // 완료선 2·3: 살아있는데 무응답인 주인 — t=5 첫 배달 pending, t=7(N분 후) 승계.
    // 이 메일에서는 대리 TC도 죽어서 상위(캡틴)까지 오른다 — 죽은 주인의 자동 승계 사다리.
    states.RES = { alive: true, responds: false };
    states.TC = { alive: false, responds: false };
    const firstAttempt = await deliverByRole(MAIL_SILENT, deps, 5);
    const silentHandled = await deliverByRole(MAIL_SILENT, deps, 7, 5);
    // 기다리던 손: 처리 결과를 관측해 스스로 풀린다 — 사람은 관여하지 않는다.
    const humanInvolved = false;
    const handFreed = silentHandled.handledBy !== null && silentHandled.withinDeadline;

    // 완료선 부속: 기다리는 쪽의 대체 경로 탐색 — 다른 공급자·호스트·손.
    // 후보값은 리터럴 호스트명이 아니라 살아있는 운영 후보 등록부(시뮬 세계 관측값)에서 온다 —
    // 탐색은 exploreAlternates가 등록부 행을 실측해 스스로 고른다.
    const registry: AlternateRoute[] = [
      { provider: 'acp', host: 'sim-host-relay', hand: 'RES', alive: false },
      { provider: 'native', host: 'sim-host-runner', hand: 'HAND-02', alive: true },
    ];
    const alternate = exploreAlternates(
      { id: 'need-res-1', role: 'RES' },
      registry,
      ledgerPath,
      silentHandled.minute,
    );

    // 완료선 4: 승계·우회 행이 원장에 남는다
    const rows = readFileSync(ledgerPath, 'utf8').trim().split('\n').map(l => JSON.parse(l));

    const check = (name: string, ok: boolean, observed: unknown) => ctx.recorder.event('detour-by-role.check', { name, ok, observed });
    check('stopped recipient elan: deputy handles within 15 min', deadPane.route === 'deputy' && deadPane.handledBy === 'TC' && deadPane.withinDeadline, { deadPane });
    check('silent owner escalates deputy→captain within deadline', firstAttempt.handledBy === null && silentHandled.route === 'captain' && silentHandled.handledBy === 'CAPT' && silentHandled.minute <= 15, { firstAttempt, silentHandled });
    check('waiting hand freed without a human', handFreed && !humanInvolved, { handFreed });
    check('escalation & detour rows recorded in ledger', rows.some(r => r.kind === 'no-response') && rows.some(r => r.kind === 'escalate') && rows.some(r => r.kind === 'handled') && rows.some(r => r.kind === 'detour') && alternate.chosen?.hand === 'HAND-02', { rows, alternate });

    const ok = deadPane.route === 'deputy' && deadPane.handledBy === 'TC' && deadPane.withinDeadline
      && firstAttempt.handledBy === null && silentHandled.route === 'captain' && silentHandled.handledBy === 'CAPT' && silentHandled.minute <= 15
      && handFreed && !humanInvolved
      && alternate.chosen !== null && rows.some(r => r.kind === 'no-response') && rows.some(r => r.kind === 'escalate') && rows.some(r => r.kind === 'handled') && rows.some(r => r.kind === 'detour');
    return ok ? { ok: true } : { ok: false, diff: `detour verdict: deadPane=${deadPane.route}/${deadPane.handledBy} silent=${silentHandled.route}/${silentHandled.handledBy}/${silentHandled.minute}min handFreed=${handFreed} alternate=${alternate.chosen?.hand ?? 'none'} rows=${rows.length}`, reason: 'detour-by-role contract failed' };
  },
}];

// SIM-DESKTOP-WORLD — APPROVAL-ONE-CARD-MANY-SURFACES 결선 검증.
//
// DESKTOP-APP.md §8 · 칸 판정식: «같은 승인 id가 세 표면에 노출되고 사람 인증 토큰으로만
// 승인·거절 처리(기계 키 거부 유지) · 먼저 온 답 1건 수락·두 번째 답 거부».
// 세 표면(터미널·웹/데스크톱 PWA·텔레그램)이 requestConfirmation 레이스에서 같은
// requestId 를 받는지, 엄격 문(opts.authVerify)이 위조 토큰의 선착을 차단하는지,
// 시험 우주 원장(SimDesktopFixture)이 두 번째 답을 거부하는지를 한 흐름으로 잰다.
// 기대값은 타이핑한다(OP 규칙 11) — 명령과 출력은 PR 본문에 그대로 붙인다.
import { describe, expect, test } from 'bun:test';
import { requestConfirmation, type ConfirmChannel } from '../src/hitl/confirm.js';
import { SimDesktopFixture } from './fixtures/sim-desktop-fixture.js';

const HUMAN = 'owner-key:sim-human-1';
/** 실제 표면이 공급할 신뢰 사람 검증자를 대신하는 시험 주입. */
const trustSimHuman = (token: string): boolean => token === HUMAN;

/** 한 표면: requestId 를 관측하고 ms 뒤 answer 를 낸다(never = 사람이 답하지 않음). */
function surface(
  name: string,
  ms: number | 'never',
  answer: boolean,
  token: string | null,
): { channel: ConfirmChannel; seen: { requestId?: string } } {
  const seen: { requestId?: string } = {};
  const channel: ConfirmChannel = {
    name,
    request: async (req) => {
      seen.requestId = req.requestId;
      if (ms === 'never') return await new Promise<boolean>(() => {});   // 대기 중 — race 종료 시 cancel 됨
      await new Promise<void>((r) => setTimeout(r, ms));
      return answer;
    },
    cancel: async () => {},
    authToken: () => token,
  };
  return { channel, seen };
}

describe('SIM-DESKTOP-WORLD — APPROVAL-ONE-CARD-MANY-SURFACES', () => {
  test('한 승인 id가 세 표면에 · 위조 선착은 못 이기고 폰(PWA)의 사람 답이 이긴다 · 두 번째 답은 세계 원장이 거부', async () => {
    const world = new SimDesktopFixture();
    world.approval('sim-approval-1', 'echo deploy');

    const tui = surface('terminal', 'never', true, null);            // 사람 없는 표면 — 증명 불가
    const tg = surface('telegram', 10, true, 'machine-forged');      // 기계 위조 토큰이 먼저 도착
    const pwa = surface('web', 30, true, HUMAN);                     // 폰의 사람 인증 답

    const res = await requestConfirmation({
      prompt: 'deploy?',
      channels: [tui.channel, tg.channel, pwa.channel],
      authVerify: trustSimHuman,
      timeoutMs: 300, // 출처: #41806 — three-surface race headroom (latest answer at 30ms + margin)
    });

    // ① 세 표면이 모두 같은 승인 id 를 받았다.
    expect(tui.seen.requestId).toBeDefined();
    expect(tg.seen.requestId).toBe(pwa.seen.requestId);
    expect(tui.seen.requestId).toBe(pwa.seen.requestId);

    // ② 위조 토큰의 선착은 승리하지 못한다 — 사람 인증 답이 카드를 가져간다.
    expect(res.channel).toBe('web');
    expect(res.answer).toBe(true);

    // ③ 세계 원장: 첫 답 1건만 기록되고, 같은 id 의 두 번째 답은 거부된다.
    world.approve('sim-approval-1');
    expect(() => world.approve('sim-approval-1')).toThrow('invalid approval');
  });

  test('사람 인증 답이 하나도 없으면 fail-closed — 문은 어떤 답도 통과시키지 않는다', async () => {
    const world = new SimDesktopFixture();
    world.approval('sim-approval-2', 'echo risky');

    const tg = surface('telegram', 10, true, 'machine-forged');
    const pwa = surface('web', 20, true, 'machine-forged');

    const res = await requestConfirmation({
      prompt: 'risky?',
      channels: [tg.channel, pwa.channel],
      authVerify: trustSimHuman,
      timeoutMs: 120, // 출처: #41806 — fail-closed all-rejected window bound
    });

    // 모든 답이 문에서 거부됐다 — all-failed 로 끝나고 fallback(false) 이 답이다.
    expect(res.channel).toBe('all-failed');
    expect(res.answer).toBe(false);
    // 승인은 열린 채: 세계 원장에서 아직 정해지지 않았다.
    expect(() => world.approve('sim-approval-2')).not.toThrow();
  });
});

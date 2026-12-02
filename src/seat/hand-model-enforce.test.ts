import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HAND_MODEL_ENFORCE_BY,
  enforceHandModelPolicy,
  handModelEnforceReceiptPath,
  handModelTabRowFromPane,
  loadHandModelEnforcePolicy,
  modelFromArgv,
  readHandModelEnforceReceipts,
  readUsedShareLive,
  resolveHandSupplyModel,
  sameHandModel,
} from './hand-model-enforce.js';
import { readSeatModelDirective, seatModelPath, writeSeatModelDirective } from './model-by-difficulty.js';

const mkroot = (): string => mkdtempSync(join(tmpdir(), 'hand-model-enforce-'));
const now = new Date('2026-12-01T10:00:00.000Z');

// 고정 walk(주입) — tier 별 한 모델: hard=or-neon · medium/easy=or-glm · usedShare>0.9 이면 none.
const fakePick = (tier: string, usedShare: (provider: string) => number | null) =>
  usedShare('zhipu') !== null && (usedShare('zhipu') as number) > 0.9
    ? { none: true, note: '모든 계정 여유 없음' }
    : tier === 'hard'
      ? { provider: 'zhipu', model: 'or-neon', account: 'subscription', via: 'fallback-1', reasons: [] }
      : { provider: 'zhipu', model: 'or-glm', account: 'subscription', via: 'fallback-1', reasons: [] };
const usedShare = () => 0.2;

const env = (root: string, extra: Partial<Parameters<typeof enforceHandModelPolicy>[1]> = {}) => ({
  root,
  usedShare,
  claudeLaunchModel: 'opus',
  opSeat: 'OP',
  now,
  pick: fakePick as unknown as typeof import('./model-by-difficulty.js')['pickHandModel'],
  ...extra,
});

const claimDirective = (root: string, seat: string, model: string, tier: 'hard' | 'medium' | 'easy' = 'medium', cell = 'CELL-7') => {
  writeSeatModelDirective(root, {
    seat,
    cell,
    tier,
    provider: model === 'terra' ? 'xai' : model === 'arc-plan' ? 'grok' : 'zhipu',
    model,
    score: 1,
    reasons: ['fixture'],
    by: 'model-by-difficulty',
    at: '2026-12-01T09:00:00.000Z',
  });
  return readSeatModelDirective(root, seat) ?? null;
};

describe('sameHandModel', () => {
  test('맨 이름 · provider/model · 접두 provider · 대소문자', () => {
    expect(sameHandModel('or-glm', { provider: 'zhipu', model: 'or-glm' })).toBe(true);
    expect(sameHandModel('zhipu/or-glm', { provider: 'zhipu', model: 'or-glm' })).toBe(true);
    expect(sameHandModel('Zhipu/OR-GLM', { provider: 'zhipu', model: 'or-glm' })).toBe(true);
    expect(sameHandModel('grok/arc-plan', { provider: 'zhipu', model: 'or-glm' })).toBe(false);
    expect(sameHandModel('', { model: 'or-glm' })).toBe(false);
    expect(sameHandModel('or-glm', {})).toBe(false);
  });
});

describe('enforceHandModelPolicy', () => {
  test('ok — pick 그대로인 탭은 손대지 않는다(영수 없음)', () => {
    const root = mkroot();
    claimDirective(root, 'HAND-07', 'or-glm', 'medium');
    const out = enforceHandModelPolicy([{ seat: 'HAND-07', runtime: 'eln', model: 'or-glm' }], env(root));
    expect(out.outOfPolicy).toBe(0);
    expect(out.verdicts).toHaveLength(1);
    expect(out.verdicts[0].kind).toBe('ok');
    expect(out.receipts).toEqual([]);
    expect(readHandModelEnforceReceipts(root)).toEqual([]);
    expect(out.lines[0]).toBe('정책 밖 모델 탭 0');
  });

  test('switch — terra 탭(12-01 실측)은 지시문 재기록 + 영수 원장 → 다음 턴 경계 적용', () => {
    const root = mkroot();
    claimDirective(root, 'HAND-07', 'terra', 'medium');
    const out = enforceHandModelPolicy([{ seat: 'HAND-07', runtime: 'eln', model: 'terra', busyMs: 0 }], env(root));
    expect(out.outOfPolicy).toBe(1);
    const v = out.verdicts[0];
    expect(v.kind).toBe('switch');
    if (v.kind !== 'switch') return;
    expect(v.to).toBe('zhipu/or-glm');
    expect(v.dry).toBe(false);
    // 지시문이 새 pick으로 다시 쓰였다(같은 칸·티어 · at 갱신)
    const d = readSeatModelDirective(root, 'HAND-07');
    expect(d?.model).toBe('or-glm');
    expect(d?.cell).toBe('CELL-7');
    expect(d?.tier).toBe('medium');
    expect(d?.by).toBe(HAND_MODEL_ENFORCE_BY);
    expect(Date.parse(d?.at ?? '')).toBe(now.getTime());
    // 영수 원장(전환 영수 — from terra → to or-glm)
    const receipts = readHandModelEnforceReceipts(root);
    expect(receipts).toHaveLength(1);
    expect(receipts[0].seat).toBe('HAND-07');
    expect(receipts[0].from).toBe('terra');
    expect(receipts[0].to).toBe('zhipu/or-glm');
    expect(receipts[0].schema).toBe(1);
    expect(out.lines[0]).toBe('정책 밖 모델 탭 1(HAND-07)');
  });

  test('switch — 지시문 없는 idle 탭도 기본 티어 walk로 전환(기동 준수)', () => {
    const root = mkroot();
    const out = enforceHandModelPolicy([{ seat: 'HAND-05', runtime: 'eln', model: 'luna' }], env(root));
    expect(out.outOfPolicy).toBe(1);
    const d = readSeatModelDirective(root, 'HAND-05');
    expect(d?.model).toBe('or-glm');
    expect(d?.tier).toBe('medium');
    expect(readHandModelEnforceReceipts(root)).toHaveLength(1);
  });

  test('스윕 직후 재스윕하면 수렴 — «정책 밖 모델 탭» 0(다음 턴 관측)', () => {
    const root = mkroot();
    claimDirective(root, 'HAND-07', 'terra');
    enforceHandModelPolicy([{ seat: 'HAND-07', runtime: 'eln', model: 'terra' }], env(root));
    // 다음 턴 경계에서 관측되는 모델 = 다시 쓰인 지시문
    const observed = readSeatModelDirective(root, 'HAND-07')?.model ?? '';
    const out2 = enforceHandModelPolicy([{ seat: 'HAND-07', runtime: 'eln', model: observed }], env(root));
    expect(out2.outOfPolicy).toBe(0);
    expect(out2.verdicts[0].kind).toBe('ok');
    expect(readHandModelEnforceReceipts(root)).toHaveLength(1);
  });

  test('dry — 판정·영수만, 지시문·원장은 그대로', () => {
    const root = mkroot();
    claimDirective(root, 'HAND-07', 'terra');
    const out = enforceHandModelPolicy([{ seat: 'HAND-07', runtime: 'eln', model: 'terra' }], env(root, { dry: true }));
    expect(out.outOfPolicy).toBe(1);
    expect(out.verdicts[0].kind).toBe('switch');
    expect((out.verdicts[0] as { dry: boolean }).dry).toBe(true);
    expect(out.receipts).toHaveLength(1);
    expect(existsSync(seatModelPath(root, 'HAND-07'))).toBe(true);
    expect(readSeatModelDirective(root, 'HAND-07')?.model).toBe('terra');
    expect(existsSync(handModelEnforceReceiptPath(root))).toBe(false);
  });

  test('card — 30분+ 장기 턴은 경계가 틱 창 밖 → OP 카드, 지시문 그대로', () => {
    const root = mkroot();
    claimDirective(root, 'HAND-07', 'terra');
    const out = enforceHandModelPolicy(
      [{ seat: 'HAND-07', runtime: 'eln', model: 'terra', busyMs: loadHandModelEnforcePolicy().longTurnCardMs + 60_000 }],
      env(root),
    );
    expect(out.outOfPolicy).toBe(1);
    const v = out.verdicts[0];
    expect(v.kind).toBe('card');
    if (v.kind !== 'card') return;
    expect(v.why).toBe('long-turn');
    expect(v.card).toContain('OP card');
    expect(readSeatModelDirective(root, 'HAND-07')?.model).toBe('terra');
    expect(readHandModelEnforceReceipts(root)).toEqual([]);
  });

  test('card — claude 탭(sol → opus)은 재실행 카드(지시문 경로 없음)', () => {
    const root = mkroot();
    const out = enforceHandModelPolicy(
      [
        { seat: 'HAND-CC-1', runtime: 'claude', model: 'sol' },
        { seat: 'HAND-CC-2', runtime: 'claude', model: 'opus' },
      ],
      env(root),
    );
    expect(out.outOfPolicy).toBe(1);
    const [a, b] = out.verdicts;
    expect(a.kind).toBe('card');
    if (a.kind === 'card') expect(a.why).toBe('claude-spawn');
    expect(b.kind).toBe('ok');
    expect(seatModelPath ? existsSync(seatModelPath(root, 'HAND-CC-1')) : false).toBe(false);
  });

  test('card — 비-eln 탭(codex/grok/other)은 기동 커맨드 모델 → 재실행 카드', () => {
    const root = mkroot();
    const out = enforceHandModelPolicy([{ seat: 'HAND-AGY-2', runtime: 'other', model: 'terra-xl' }], env(root));
    expect(out.outOfPolicy).toBe(1);
    expect(out.verdicts[0].kind).toBe('card');
    if (out.verdicts[0].kind === 'card') expect(out.verdicts[0].why).toBe('spawn');
  });

  test('card — pick 없음(공급 절벽)은 눈먼 전환 금지', () => {
    const root = mkroot();
    claimDirective(root, 'HAND-07', 'terra');
    const out = enforceHandModelPolicy([{ seat: 'HAND-07', runtime: 'eln', model: 'terra' }], env(root, {
      usedShare: () => 0.95,
    }));
    expect(out.outOfPolicy).toBe(1);
    expect(out.verdicts[0].kind).toBe('card');
    if (out.verdicts[0].kind === 'card') expect(out.verdicts[0].why).toBe('no-pick');
    expect(readSeatModelDirective(root, 'HAND-07')?.model).toBe('terra');
  });

  test('exempt — OP 좌석(terra = OP 전용)은 자동 전환 금지', () => {
    const root = mkroot();
    const out = enforceHandModelPolicy([{ seat: 'OP', runtime: 'eln', model: 'terra-xl' }], env(root));
    expect(out.outOfPolicy).toBe(0);
    expect(out.verdicts[0].kind).toBe('exempt');
    expect(readHandModelEnforceReceipts(root)).toEqual([]);
    expect(existsSync(seatModelPath(root, 'OP'))).toBe(false);
  });

  test('여러 행 판정 혼합 + readback 첫 줄', () => {
    const root = mkroot();
    claimDirective(root, 'HAND-07', 'or-glm', 'easy');
    claimDirective(root, 'HAND-09', 'terra', 'hard');
    const out = enforceHandModelPolicy(
      [
        { seat: 'OP', runtime: 'eln', model: 'terra-xl' },
        { seat: 'HAND-07', runtime: 'eln', model: 'or-glm' },
        { seat: 'HAND-09', runtime: 'eln', model: 'terra' },
        { seat: 'HAND-CC-3', runtime: 'claude', model: 'sol' },
      ],
      env(root),
    );
    expect(out.outOfPolicy).toBe(2);
    expect(out.lines[0]).toBe('정책 밖 모델 탭 2(HAND-09,HAND-CC-3)');
    expect(out.verdicts.map(v => v.kind)).toEqual(['exempt', 'ok', 'switch', 'card']);
    // hard 티어 walk(or-neon)로 재기록
    expect(readSeatModelDirective(root, 'HAND-09')?.model).toBe('or-neon');
  });
});

describe('modelFromArgv / handModelTabRowFromPane', () => {
  test('argv --model/-m/--model= 파싱', () => {
    expect(modelFromArgv(['eln', '--provider', 'openai-codex', '--model', 'terra-xl'])).toBe('terra-xl');
    expect(modelFromArgv(['codex', '-m', 'sol-mini'])).toBe('sol-mini');
    expect(modelFromArgv(['claude', '--model=opus'])).toBe('opus');
    expect(modelFromArgv(['eln'])).toBeNull();
    expect(modelFromArgv('nope')).toBeNull();
    expect(modelFromArgv(undefined)).toBeNull();
  });

  test('pane 행 → 관측 행: 지시문 우선, 없으면 기동 커맨드라인, hand 아닌 행은 null', () => {
    const root = mkroot();
    claimDirective(root, 'HAND-07', 'or-glm');
    const fromDirective = handModelTabRowFromPane({ seat: 'HAND-07', kind: 'eln', command: ['eln', '--model', 'terra'] }, root);
    expect(fromDirective).toEqual({ seat: 'HAND-07', runtime: 'eln', model: 'or-glm' });
    const fromCommand = handModelTabRowFromPane({ seat: 'HAND-26', kind: 'eln', command: ['eln', '--model', 'arc-plan'] }, root);
    expect(fromCommand).toEqual({ seat: 'HAND-26', runtime: 'eln', model: 'arc-plan' });
    expect(handModelTabRowFromPane({ seat: 'TC', kind: 'eln' }, root)).toBeNull();
    expect(handModelTabRowFromPane({ seat: '', kind: 'eln' }, root)).toBeNull();
  });

  test('pane 행 → 라이브 보고 pane.model · WORKING busyMs · exited 제외 · agy exempt', () => {
    const root = mkroot();
    claimDirective(root, 'HAND-07', 'or-glm');
    const nowMs = Date.parse('2026-12-01T10:45:00.000Z');
    const sinceMs = Date.parse('2026-12-01T10:00:00.000Z');
    const liveRow = handModelTabRowFromPane(
      { seat: 'HAND-07', kind: 'eln', model: 'terra-xl', status: { state: 'WORKING', since: sinceMs }, command: ['eln'] },
      root,
      { nowMs },
    );
    expect(liveRow).toEqual({ seat: 'HAND-07', runtime: 'eln', model: 'terra-xl', busyMs: 45 * 60_000 });
    expect(handModelTabRowFromPane({ seat: 'HAND-08', kind: 'eln', state: 'exited', model: 'terra-xl' }, root)).toBeNull();

    const agyRow = handModelTabRowFromPane({ seat: 'HAND-AGY-5', kind: 'other', command: ['agy', '--effort', 'high'] }, root);
    expect(agyRow).toEqual({ seat: 'HAND-AGY-5', runtime: 'agy', model: '' });
    const agySweep = enforceHandModelPolicy([agyRow!], env(root));
    expect(agySweep.outOfPolicy).toBe(0);
    expect(agySweep.verdicts[0]).toMatchObject({ kind: 'exempt', seat: 'HAND-AGY-5', why: 'agy-subscription' });
  });

  test('readUsedShareLive 누락 파일 안전 fallback · resolveHandSupplyModel 공급 계획 계산', () => {
    const root = mkroot();
    const share = readUsedShareLive(join(root, 'missing-usage.json'));
    expect(share('zhipu')).toBeNull();

    claimDirective(root, 'HAND-09', 'terra', 'hard');
    expect(
      resolveHandSupplyModel('HAND-09', {
        root,
        usedShare,
        pick: fakePick as unknown as typeof import('./model-by-difficulty.js')['pickHandModel'],
      }),
    ).toEqual({ provider: 'zhipu', model: 'or-neon' });
    expect(
      resolveHandSupplyModel('OP', {
        root,
        usedShare,
        pick: fakePick as unknown as typeof import('./model-by-difficulty.js')['pickHandModel'],
      }),
    ).toBeNull();
  });
});
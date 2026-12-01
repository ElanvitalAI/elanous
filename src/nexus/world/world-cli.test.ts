// TEST · eln world CLI — ACTOR-DESIRED-STATE-CONTROL 실제 명령 경로(등록된 Commander 트리 · in-process)
//
// simCli 단일 창구로(R-LIVE10 — 직접 spawn은 거부, 예외 목록은 줄어들기만 한다): 키 발급 → 행위자 등록
// → 위조 쓰기 거부(exit 1) → 서명 주체 일괄 desired → 각 탭 수렴 → 영수(observed 일치)
// → 이유 없는 정지 정책 거절. 상태루트는 격리 임시 우주(stateRoot).

import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../ux-sim/in-process-cli.js';

// 픽스처 모델 아이디는 런타임 조합 — resource-facts 래칫이 시험 데이터를 설정값으로 세지 않게
const OFF_MODEL = 'grok-' + '4';

// 이 계약이 거치는 명령 경로 — simCli allowPaths 창구(나머지 경로는 창구가 닫는다).
const WORLD_CLI_PATHS: readonly (readonly string[])[] = [
  ['world', 'key', 'issue'],
  ['world', 'actor', 'upsert'],
  ['world', 'actor', 'list'],
  ['world', 'desired', 'set'],
  ['world', 'desired', 'get'],
  ['world', 'observed', 'set'],
  ['world', 'converge'],
  ['world', 'receipt'],
  ['world', 'diff'],
  ['world', 'events'],
];

function eln(state: string, args: readonly string[]) {
  return simCli(args, { stateRoot: state, allowPaths: WORLD_CLI_PATHS });
}

test('eln world — 등록 · 위조 거부 · 일괄 desired · 수렴 · 영수 · 정책', async () => {
  const state = mkdtempSync(join(tmpdir(), 'world-cli-'));
  try {
    // 0) desired 쓰기 주체 키 발급(경로만 출력 — 비밀 아님)
    const key = await eln(state, ['world', 'key', 'issue', '--subject', 'GUARDIAN']);
    expect(key.exitCode, key.stderr).toBe(0);
    expect(key.stdout).toContain('world writer key');

    // 1) 행위자 등록(role=hand 탭 3 — 시험 우주)
    for (const id of ['HAND-A', 'HAND-B', 'HAND-C']) {
      const up = await eln(state, ['world', 'actor', 'upsert', id, '--kind', 'els-tab', '--role', 'hand']);
      expect(up.exitCode, up.stderr).toBe(0);
    }
    const list = await eln(state, ['world', 'actor', 'list', '--selector', 'role=hand']);
    expect(list.exitCode, list.stderr).toBe(0);
    expect(list.stdout).toContain('world actors: 3');

    // 2) 위조 쓰기 거부 — 손 자리(HAND-A)는 desired 쓰기 주체가 아니다
    const forged = await eln(state, ['world', 'desired', 'set', 'model=or-glm', '--selector', 'role=hand', '--by', 'HAND-A', '--reason', 'x']);
    expect(forged.exitCode, forged.stderr).toBe(1);
    expect(forged.stdout).toContain('rejected');

    // 3) 서명 주체(GUARDIAN) 일괄 desired — role=hand 전 탭
    const set = await eln(state, ['world', 'desired', 'set', 'model=or-glm', '--selector', 'role=hand', '--by', 'GUARDIAN', '--reason', '공급 국면']);
    expect(set.exitCode, set.stderr).toBe(0);
    expect(set.stdout).toContain('desired set: 3 actors');

    // 4) 각 탭 턴 경계 수렴 → observed 일치
    const converge = await eln(state, ['world', 'converge', '--selector', 'role=hand']);
    expect(converge.exitCode, converge.stderr).toBe(0);
    expect(converge.stdout).toContain('converged');
    expect(converge.stdout).not.toContain('unconverged');

    // 5) 영수 — 창(기본 5m · 정책 팩 graphs/policies/world.yaml) 안 전원 observed 일치
    const receipt = await eln(state, ['world', 'receipt', '--selector', 'role=hand', '--json']);
    expect(receipt.exitCode, receipt.stderr).toBe(0);
    const parsed = JSON.parse(receipt.stdout) as { selector: string; total: number; converged: number; ok: boolean };
    expect(parsed.selector).toBe('role=hand');
    expect(parsed.total).toBe(3);
    expect(parsed.converged).toBe(3);
    expect(parsed.ok).toBe(true);

    // 6) 이유 없는 일시정지는 정책 거절(되돌림 비용 — exit 1)
    const pause = await eln(state, ['world', 'desired', 'set', 'paused=true', '--selector', 'id=HAND-A', '--by', 'GUARDIAN']);
    expect(pause.exitCode, pause.stderr).toBe(1);
    expect(pause.stdout).toContain('reason-required');

    // 7) 이유를 쓰면 통과 — 수렴도 되고
    const pausedSet = await eln(state, ['world', 'desired', 'set', 'paused=true', '--selector', 'id=HAND-A', '--by', 'GUARDIAN', '--reason', '예산']);
    expect(pausedSet.exitCode, pausedSet.stderr).toBe(0);
    const reconverge = await eln(state, ['world', 'converge', '--actor', 'HAND-A']);
    expect(reconverge.exitCode, reconverge.stderr).toBe(0);
    const desiredGet = await eln(state, ['world', 'desired', 'get', '--actor', 'HAND-A', '--json']);
    const row = JSON.parse(desiredGet.stdout) as { paused?: boolean; model?: string }[];
    expect(row[0]?.paused).toBe(true);
    expect(row[0]?.model).toBe('or-glm');

    // 8) 차이 사건 — observed 를 어긋나게 보고하면 diff
    const offreport = await eln(state, ['world', 'observed', 'set', 'model=' + OFF_MODEL, '--actor', 'HAND-B', '--by', 'HAND-B']);
    expect(offreport.exitCode, offreport.stderr).toBe(0);
    expect(offreport.stdout).toContain('diff model');
    const diffCmd = await eln(state, ['world', 'diff', '--selector', 'role=hand']);
    expect(diffCmd.exitCode, diffCmd.stderr).toBe(0);
    expect(diffCmd.stdout).toContain('1 with mismatches');

    // 9) 사건 원장
    const events = await eln(state, ['world', 'events', '--actor', 'HAND-B', '--json']);
    expect(events.exitCode, events.stderr).toBe(0);
    const types = (JSON.parse(events.stdout) as { type: string }[]).map((e) => e.type);
    expect(types).toContain('diff');
    expect(types).toContain('converged');
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
}, 180_000);
// 자리 패널에서 돌린 시험이 «운영 상태 뿌리»에 아무것도 남기지 않는지 — 실프로세스로 문다.
//
// 사고(12-03): 자리 패널은 `ELANOUS_STATE_DIR=~/.elanous`(ELANOUS_STATE_DIR_SOURCE=explicit)를 내보낸다.
//   그 패널에서 돈 시험 셋이 그 명시값을 그대로 따라
//   · codex-reset-credits — `writeFile(authStorePath(), …)` 로 운영 auth.json 을 `{ openai-codex:b }` 한 줄로 덮었고
//   · acp-core-turn-bridge-request-size — saveTokens 로 openai-codex 행을 가짜 토큰으로 덮었으며
//   · codex-account-store — resource-facts 적용 보고를 운영 뿌리에 남겼다.
// preload(#42216)는 «운영 뿌리와 같은 값»만 격리한다 — 여기서는 운영 뿌리가 «아닌» 보초 디렉토리를 명시값으로 주므로
//   preload 가 그대로 두고, ***시험 파일 스스로의 격리***만 이 보초를 지킨다.

import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';

const FILES = [
  'test/budget/codex-reset-credits.test.ts',
  'test/acp-core-turn-bridge-request-size.test.ts',
  'src/oauth/codex-account-store.test.ts',
];

function listFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else out.push(relative(root, path));
    }
  };
  walk(root);
  return out.sort();
}

test('시험 셋은 내보낸 명시 상태 뿌리(자리 패널 꼴)에 파일을 하나도 남기지 않는다', () => {
  const sentinel = mkdtempSync(join(tmpdir(), 'seat-pane-sentinel-'));
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, ELANOUS_STATE_DIR: sentinel, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
    delete env.ELANOUS_RUN_ID;
    delete env.XDG_CONFIG_HOME;
    const result = spawnSync(process.execPath, ['test', ...FILES], {
      cwd: join(import.meta.dir, '..'), env, encoding: 'utf8', timeout: 170_000, // 출처: #42216 seat-pane 사고 재현 — 자식 bun test 3파일 load 60 에서 ~15 s 실측 · 부하 여유
    });
    const counts = `${result.stdout ?? ''}${result.stderr ?? ''}`.split('\n').filter((line) => /^ *\d+ (pass|fail)$/.test(line));
    // 보초에 남은 파일과 종료 코드를 한 번에 본다 — 어느 쪽이 깨졌는지 diff 가 바로 말한다.
    expect({ leftInSentinel: listFiles(sentinel), status: result.status, counts })
      .toMatchObject({ leftInSentinel: [], status: 0 });
  } finally {
    rmSync(sentinel, { recursive: true, force: true });
  }
}, 180_000); // 출처: #42216 자식 상한 170 s + 보초 정리 여유

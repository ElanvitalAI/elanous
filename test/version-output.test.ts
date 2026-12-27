import { setDefaultTimeout, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Real Bun/CLI subprocesses can exceed Bun's 5 s test default under gate-pod load (spawn limit plus headroom).
setDefaultTimeout(240_000);

const repo = join(import.meta.dir, '..');
const cli = join(repo, 'bin/elanous.mjs');

function versionPattern(packageVersion: string, revision: string): RegExp {
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escape(packageVersion)}(?: \\d{6}_\\d{4})? ${escape(revision)}$`);
}

function matchesVersionOutput(output: string, packageVersion: string, revision: string): boolean {
  const fields = output.split(' ');
  return fields[0] === packageVersion && fields.at(-1) === revision &&
    (fields.length === 2 || (fields.length === 3 && /^\d{6}_\d{4}$/.test(fields[1]!)));
}

function version(cwd: string, flag = '--version'): string {
  const result = spawnSync('bun', [cli, flag], {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
  });
  expect(result.status).toBe(0);
  return result.stdout.trim();
}

// ⛔⭐ 이 파일은 「산출 «모양»」만 문다 — ***어느 트리의 리비전인가***는 여기 있지 않다.
//   📍 그 계약의 정본 = test/cli-version-revision.test.ts (#9325 · 2026-08-15)
//      ***설치된 도구 트리***의 HEAD 를 쓰고, 호출자 cwd 로 «절대» 폴백하지 않는다.
//      (못 재면 'unknown' — 그 칸도 그 파일 3번째 시험이 문다)
//   🪞 2026-08-26 정정: 여기 있던 두 번째 시험이 그 «반대»(cwd 에 git 이 없으면 unknown)를
//      물고 있었다. 두 시험이 같은 함수에 «정반대»를 요구했고, 늙은 쪽은 이쪽이다.
//      ⛔ 되살리지 마라 — B-1 관문은 「지금 도는 코드가 무엇인가」를 물으므로
//      cwd 를 따르면 pilot 바이너리가 «남의 트리» sha 를 자신 있게 말한다.
test('version reports the package version and current checkout revision', () => {
  const output = version(repo);
  const packageVersion = (JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as { version: string }).version;
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' });
  expect(head.status, head.stderr).toBe(0);
  // cliVersionLine keeps the revision last and may insert a KST build stamp (yymmdd_hhmm).
  expect(output).toMatch(versionPattern(packageVersion, head.stdout.trim()));
  expect(matchesVersionOutput(output, packageVersion, head.stdout.trim())).toBe(true);
});

test('version contract rejects a wrong package version separator', () => {
  const output = version(repo);
  const packageVersion = (JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as { version: string }).version;
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' });
  expect(head.status, head.stderr).toBe(0);
  expect(packageVersion).toContain('.');
  expect(output.replace(packageVersion, packageVersion.replace('.', 'x')))
    .not.toMatch(versionPattern(packageVersion, head.stdout.trim()));
});

test('version output accepts a KST stamp and preserves the exact version and revision', () => {
  expect(matchesVersionOutput('0.4.23 261221_1337 abc123', '0.4.23', 'abc123')).toBe(true);
  expect(matchesVersionOutput('0.4.23 abc123', '0.4.23', 'abc123')).toBe(true);
  expect(matchesVersionOutput('0x4x23 261221_1337 abc123', '0.4.23', 'abc123')).toBe(false);
  expect(matchesVersionOutput('0.4.23 261221_133 abc123', '0.4.23', 'abc123')).toBe(false);
  expect(matchesVersionOutput('0.4.23 261221_1337 wrong', '0.4.23', 'abc123')).toBe(false);
});

test('standalone -V uses the same package version and checkout revision', () => {
  expect(version(repo, '-V')).toBe(version(repo));
});

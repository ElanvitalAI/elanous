/**
 * 🩸 12-07 INSTALLER-PREPACK-RESTORE — bun pm pack 이 prepack 뒤에 실패하면 postpack 이
 * 달리지 않아 prepack 이 쓴 src/version/packed-revision.json 이 체크아웃에 untracked 로 남는다
 * (레일 self-update 의 "checkout contains untracked files" 차단 원인 · 본부 12-07 3회 관측).
 * 치환(bun -e) 실패 시에도 set -e 가 cp 복구 전에 죽어 package.json 이 치환된 채 남았다.
 * install.sh 는 pack 성패와 무관하게 체크아웃을 설치 전 상태로 원복해야 한다.
 *
 * 재현: package.json `files` 에 포함된 NOTICE 를 chmod 000 — prepack 은 성공한 뒤
 * tarball 조립이 EACCES 로 죽는다(bun 은 postpack 을 달리지 않는다 · 실측 rc1).
 */
import { test, expect } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const repo = join(import.meta.dir, '..');

test('pack 실패 후에도 체크아웃이 깨끗하다 — packed-revision 잔여·package.json 치환 없음', () => {
  const dest = mkdtempSync(join(tmpdir(), 'elanous-prepack-restore-'));
  const victim = join(repo, 'NOTICE');
  const mode = statSync(victim).mode;
  const run = (() => {
    chmodSync(victim, 0o000);
    try {
      return spawnSync('bash', [join(repo, 'scripts/install.sh'), '--prefix', join(dest, 'prefix'),
        '--no-modify-path', '--no-bootstrap-bun', '--no-install-deps', '--no-setup', '--yes'], {
        cwd: dest, encoding: 'utf8',
      });
    } finally {
      chmodSync(victim, mode);
    }
  })();
  // pack 실패로 설치는 실패해야 한다 — 치환·prepack 은 이미 실행된 뒤다.
  expect(run.status).not.toBe(0);
  expect(`${run.stdout ?? ''}${run.stderr ?? ''}`).toContain('package tarball was not created');
  // 체크아웃 원복: prepack 잔여물 없음 · package.json 수정 없음.
  expect(existsSync(join(repo, 'src', 'version', 'packed-revision.json'))).toBe(false);
  const status = spawnSync('git', ['-C', repo, 'status', '--porcelain', '--',
    'package.json', 'src/version/packed-revision.json'], { encoding: 'utf8' });
  expect(status.status).toBe(0);
  expect(status.stdout.trim()).toBe('');
});

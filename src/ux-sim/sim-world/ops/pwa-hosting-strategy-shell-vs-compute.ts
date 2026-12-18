import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { resolvePwaStaticDir } from '../../../nexus/static-dir-resolve.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Keep each consequence on the same line as its decision or table row.
const boundaries = [
  ['**A**', '정적 셸 = 공통 CDN/핸들 셸', '상태·API·실행 = 각자 컴퓨팅', '폐쇄망/로컬 단독 실행 시에만'],
  ['**C**', '로컬 PC가 잠들었을 때', '503', '릴레이 대역폭', 'UI 긴급 패치'],
  ['| **로컬 터널', '공통 셸(CDN)', '<handle>.elanous.app/v1/*', '릴레이 → 로컬 넥서스', '재연결'],
  ['| **매니지드 Pod', '공통 셸(CDN)', '<handle>.elanous.app/v1/*', '게이트웨이 → 사용자 Pod', '웜업'],
  ['| **로컬 전용 / 폐쇄망', '로컬 넥서스 내장 정적 서빙', '동일 PWA 빌드'],
  ['| **앱 매니저', '앱 목록', '빌드·시뮬레이션 실행은 각자 컴퓨팅', '격리 `<slug>.<handle>.elanous.app`'],
  ['| **웹 문서 매니저', '문서 트리', '문서 원문·인덱스·버전 스냅샷은 각자 컴퓨팅'],
  ['| **웹 드라이브', '파일 탐색기', '사전 서명 URL', '버킷에 직접 업로드·다운로드'],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PWA-HOSTING-STRATEGY-SHELL-VS-COMPUTE',
  title: 'Verify shared PWA shell, compute boundaries and isolated fallback',
  async run(ctx) {
    const doc = new URL('../../../../docs/conductor/PWA-HOSTING-STRATEGY.md', import.meta.url);
    const lines = readFileSync(doc, 'utf8').split('\n');
    for (const [label, ...terms] of boundaries) {
      const row = lines.find(line => line.includes(label));
      const missing = terms.filter(term => !row?.includes(term));
      ctx.recorder.event('hosting.boundary', { label, missing });
      if (missing.length) return simWorldFailure(label + ' missing ' + missing.join(', '));
    }

    // Exercise Nexus boot discovery in a synthetic installation before and after export.
    const root = realpathSync(ctx.universeRoot);
    const opts = { argvBin: join(root, 'bin/elanous.mjs'), env: { NODE_ENV: 'test' as const } };
    const before = resolvePwaStaticDir(opts);
    mkdirSync(join(root, 'apps/pwa/out'), { recursive: true });
    const after = resolvePwaStaticDir(opts);
    ctx.recorder.event('hosting.local', { before: before ?? null, after: after ?? null });
    if (before !== undefined) return simWorldFailure('Unexpected shell in an empty install');
    if (after !== join(root, 'apps/pwa/out')) return simWorldFailure('Nexus missed the local PWA export');
    return { ok: true };
  },
}];

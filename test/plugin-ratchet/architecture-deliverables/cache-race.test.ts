import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFParse } from 'pdf-parse';

const sample = join(import.meta.dir, '../../../docs/samples/architecture-deliverables/cloud-sim');

test('documented version recheck cannot prevent an invalidation-before-cache-write race', async () => {
  let dbVersion = 1;
  const cache = new Map<string, number>();
  const readVersion = dbVersion; // DB read returns v1.
  const checkedVersion = dbVersion; // Last non-atomic version check sees v1.
  expect(readVersion).toBe(checkedVersion);

  dbVersion = 2; // Admin commit happens after the check.
  cache.delete('catalog'); // Invalidation finishes before the pending fill.
  cache.set('catalog', readVersion);
  expect(cache.get('catalog')).toBe(1); // Stale v1 reappears after v2 commit.

  const html = readFileSync(join(sample, 'architecture.html'), 'utf8');
  const summary = html.match(/<div class="summary">([\s\S]*?)<\/div>/u)?.[1] ?? '';
  expect(summary).toContain('DB 조회 전후 버전 비교는 경합을 줄이지만 비교 직후 쓰기 확정이 일어날 수 있다');
  expect(summary).not.toContain('구버전 결과의 캐시 재기록을 막고');
  expect(html).toContain('비교 직후 DB 확정과 무효화가 일어나면 구버전이 다시 캐시될 수 있으므로 구버전 재캐시 0건은 보장하지 않는다');
  expect(html).toContain('DB 확정 이후 새 요청이 구버전 원본 읽기를 시작하지 않는다는 전제에서만');
  // source: #36838
  expect(html).toContain('보수적 노출 경계가 270초다');
  expect(html).not.toContain('구버전 캐시 쓰기 0건</td>');

  const parser = new PDFParse({ data: new Uint8Array(readFileSync(join(sample, 'architecture.pdf'))) });
  const pdf = (await parser.getText()).text.replace(/\s+/gu, '');
  expect(pdf).toContain('비교직후DB확정과무효화가일어나면구버전이다시캐시될수있으므로구버전재캐시0건은보장하지않는다');
  expect(pdf).toContain('DB확정이후새요청이구버전원본읽기를시작하지않는다는전제에서만');
  // source: #36838
  expect(pdf).toContain('보수적노출경계가270초다');
  await parser.destroy();
});

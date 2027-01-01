import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cut, findIn, PDF_ASSETS, PDF_OPTIONS } from './pdf-open';

const root = join(import.meta.dir, '../../..');

test('only the letters searched are covered, across pieces, spaces and a decomposed form', () => {
  const pieces = ['예약 시', '스템의 ', '요구', '사항', 'Booking'];
  const words = (query: string) => findIn(pieces, query).map((parts) => parts.map((p) => pieces[p.piece]!.slice(p.from, p.to)));
  expect(words('시스템')).toEqual([['시', '스템']]);
  expect(words('요구사항')).toEqual([['요구', '사항']]);
  expect(words('예약시스템'.normalize('NFD'))).toEqual([['예약 시', '스템']]);
  expect(words('oki')).toEqual([['oki']]);
  expect(words('없는말')).toEqual([]);
  expect(words('  ')).toEqual([]);
  const line = '예약이 겹치면 다른 시간을 보여 줍니다.';
  const [parts] = findIn([line], '겹치면 다른');
  expect(cut(line, [{ ...parts![0]!, here: true }])).toEqual([{ text: '예약이 ', mark: null }, { text: '겹치면 다른', mark: 'here' }, { text: ' 시간을 보여 줍니다.', mark: null }]);
});

test('the reader takes everything from our own files, of the version that is installed, and runs nothing', () => {
  expect(PDF_OPTIONS.isEvalSupported).toBe(false);
  expect(PDF_OPTIONS.enableXfa).toBe(false);
  for (const value of Object.values(PDF_OPTIONS)) if (typeof value === 'string') expect(value.startsWith(PDF_ASSETS)).toBe(true);
  const version = (JSON.parse(readFileSync(join(root, 'node_modules/pdfjs-dist/package.json'), 'utf8')) as { version: string }).version;
  const same = (ours: string, theirs: string) => expect(readFileSync(join(root, 'public/pdfjs', ours)).equals(readFileSync(join(root, 'node_modules/pdfjs-dist', theirs)))).toBe(true);
  expect(readFileSync(join(root, 'public/pdfjs/README.txt'), 'utf8')).toContain(version);
  same('pdf.worker.min.mjs', 'legacy/build/pdf.worker.min.mjs');
  same('cmaps/UniKS-UCS2-H.bcmap', 'cmaps/UniKS-UCS2-H.bcmap');
  same('LICENSE', 'LICENSE');
});

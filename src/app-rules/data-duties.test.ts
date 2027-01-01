import { expect, test } from 'bun:test';
import { dutyLang, personalDataDisclosure, personalDataLink, personalDataMissing, personalDataNotice, personalDataSeen, personalFieldDocumentation } from './data-duties.js';
import { planDocuments } from '../app-build-docs/write-set.js';

const table = '| Field | Purpose | Retention |\n| --- | --- | --- |\n| contact | Booking | Until deletion |\n| reference | Find a booking | One week |';
const document = (body: string) => `## context\nApp\n## dataModel\n${body}\n## api\nAPI`;
test('personal field inventory is extracted from the data section and preserved in 05-data', () => {
  const markdown = document(table);
  expect(personalFieldDocumentation(markdown)).toEqual([
    { field: 'contact', purpose: 'Booking', retention: 'Until deletion' },
    { field: 'reference', purpose: 'Find a booking', retention: 'One week' },
  ]);
  expect(planDocuments({ ask: 'booking', assumptions: [], markdown })['05-data.md']).toContain(table);
  const reduced = document(table.split('\n').slice(0, -1).join('\n'));
  expect(personalFieldDocumentation(reduced)).toEqual([{ field: 'contact', purpose: 'Booking', retention: 'Until deletion' }]);
});
test('missing, empty, duplicate, fenced, and ambiguous inventories fail closed', () => {
  for (const body of ['', table.replace('Until deletion', 'unknown'), table.replace('Booking', ''),
    table + '\n| contact | Another | One week |', '```\n' + table + '\n```', table + '\n\n' + table,
    'No database\n' + table, table.replace('| --- | --- | --- |', '| x | y | z |')]) {
    expect(personalFieldDocumentation(document(body))).toBeNull();
  }
});

test('personal field inventory rejects placeholders and misleading field labels', () => {
  for (const value of ['unknown period', 'TBD later', 'to be decided (undecided)', 'TODO later']) {
    expect(personalFieldDocumentation(document(table.replace('Until deletion', value)))).toBeNull();
  }
  for (const field of ['[contact](https://example.invalid)', '<script>', '`contact`']) {
    expect(personalFieldDocumentation(document(table.replace('contact', field)))).toBeNull();
  }
  expect(personalFieldDocumentation(document('```sql\n-- no database\n```\n' + table))).toHaveLength(2);
  expect(personalFieldDocumentation(document(table.replace('Field', 'FIELD')))).toHaveLength(2);
});

test('the page, its link and the plain line speak the language of the request', () => {
  expect(dutyLang('예약 앱 만들어 줘')).toBe('ko');
  expect(dutyLang('Build a booking app')).toBe('en');
  const fields = [{ field: '전화번호', purpose: '예약 알림', retention: '30일' }];
  expect(personalDataDisclosure(fields, 'ko')).toContain('<html lang="ko">');
  expect(personalDataDisclosure(fields, 'ko')).toContain('<h1>수집하는 정보</h1>');
  expect(personalDataDisclosure(fields)).toContain('<html lang="en">');
  expect(personalDataLink('ko')).toBe('<a href="/information-collected.html">수집하는 정보</a>');
  expect(personalDataLink()).toBe('<a href="/information-collected.html">Information collected</a>');
});

test('what a build can see of its own files, what a repair round can still make, and what it says to the person', () => {
  const markdown = document(table);
  const files = [
    { path: 'docs/05-data.md', content: table },
    { path: 'frontend/index.html', content: `<body>${personalDataLink('ko')}</body>` },
    { path: 'frontend/information-collected.html', content: 'page' },
  ];
  const whole = personalDataSeen(markdown, files, 'frontend', 'ko');
  expect(whole).toEqual({ table: true, document: true, frontend: true, page: true, linked: true });
  expect(personalDataMissing(whole)).toEqual([]);
  expect(personalDataNotice(whole, 'ko')).toContain('만들어졌고 확인했습니다');
  expect(personalDataNotice(whole, 'ko')).toContain('삭제가 실제로 되는지, 기록(로그)에 개인정보가 남지 않는지는 저희가 확인하지 못했습니다');
  expect(personalDataNotice(whole, 'en')).toContain('could not be checked here');
  // The page is there but the first page does not link it: a repair round can make that.
  const unlinked = personalDataSeen(markdown, [files[0]!, { path: 'frontend/index.html', content: '<body></body>' }, files[2]!], 'frontend', 'ko');
  expect(personalDataMissing(unlinked)).toEqual(['the link to information-collected.html on the first page']);
  // No table: nothing a repair round can make, and the line says so; it is not a refusal.
  const bare = personalDataSeen(document(''), [files[0]!], 'frontend', 'ko');
  expect(bare.table).toBe(false);
  expect(personalDataMissing(bare)).toEqual([]);
  expect(personalDataNotice(bare, 'ko')).toContain('표를 만들지 못해');
});

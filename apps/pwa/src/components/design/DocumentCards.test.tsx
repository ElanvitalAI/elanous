import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DesignCloudState } from '@/lib/design/design-boards-client';
import { CloudQuestion } from './CloudChoice';
import { CloudLines, roomText } from './CloudLines';
import { DocumentCards } from './DocumentCards';

const row = (id: string, more: object = {}) => ({ id, projectId: 'p', title: id, device: 'web' as const, stepCount: 0, frameCount: 2, updatedAt: '2026-12-28T00:00:00.000Z', ...more });
const draw = (boards: ReturnType<typeof row>[]) => renderToStaticMarkup(<DocumentCards boards={boards} day={(iso) => iso.slice(0, 10)} busy={false} onDocument={() => {}} />);

test('the home shows a picture of each document, hides what is put away and says how many', () => {
  const html = draw([row('shop', { previewSvg: '<svg xmlns="http://www.w3.org/2000/svg"/>', project: 'Bakery' }), row('old', { archivedAt: '2026-12-28T00:00:00.000Z' })]);
  expect(html).toContain('design.home.recent.shop');
  expect(html).not.toContain('design.home.recent.old');
  expect(html).toContain('data:image/svg+xml');
  expect(html).toContain('design.home.away');
  expect(html).toContain('Bakery');
});

test('no projects and nothing put away: no empty controls stand there', () => {
  const html = draw([row('one')]);
  expect(html).not.toContain('design.home.project"');
  expect(html).not.toContain('design.home.away');
});

test('one press on the name opens the document', () => {
  expect(draw([row('shop')])).toMatch(/<a [^>]*href="[^"]*shop[^"]*"[^>]*>shop<\/a>/);
});

test('a small sign says where each document lives; an older daemon says nothing', () => {
  const html = draw([row('a', { cloud: 'here' }), row('b', { cloud: 'cloud' }), row('c', { cloud: 'waiting' })]);
  expect([...html.matchAll(/data-place="(\w+)"/gu)].map((m) => m[1])).toEqual(['here', 'cloud', 'waiting']);
  expect(draw([row('a')])).not.toContain('design.home.place');
});

test('the lines of the storage: one number, what is missing when it is full, and which document was kept twice', () => {
  const lines = (cloud: DesignCloudState) => renderToStaticMarkup(<CloudLines cloud={cloud} />);
  const use = { usedBytes: 5 * 1024 * 1024, limitBytes: 1024 ** 3, designBytes: 1024 * 1024 }; // 출처: 내부 문서 `MEMBER-DATA-MODEL` §3
  expect(lines({ state: 'synced', use, kept: [] })).toMatch(/5 MB[^<]*1 GB[^<]*1 MB|1 GB[^<]*5 MB[^<]*1 MB/u);
  expect(lines({ state: 'full', use, needBytes: 7 * 1024 + 1, kept: [] })).toContain('7.1 KB');
  expect(lines({ state: 'synced', kept: [{ title: 'Shop', copy: 'Shop (2)', at: '2026-12-28T00:00:00.000Z' }] })).toContain('Shop (2)');
  expect(lines({ state: 'signed-out', use, kept: [] })).toBe('');
});

test('a size is rounded up, and never reads as 1024 of a unit', () => {
  expect([0, 900, 7 * 1024 + 1, 1_073_000_000, 1024 ** 3].map(roomText)).toEqual(['0 B', '900 B', '7.1 KB', '1 GB', '1 GB']);
});

test('a member can make a document the example of the next designs, and take that back; without a space nothing is offered', () => {
  const html = draw([row('a', { reference: false }), row('b', { reference: true })]);
  expect(html).toMatch(/design\.home\.reference\.a"[^>]*>Use as an example</u);
  expect(html).toMatch(/design\.home\.reference\.b"[^>]*>Stop using as an example</u);
  expect(html.match(/design\.home\.is-reference/gu)).toHaveLength(1);
  expect(draw([row('a')])).not.toContain('design.home.reference');
});

const GIB = 1024 ** 3;
test('the one question names whose cloud it is and how much is free, and has a yes and a no', () => {
  const own = renderToStaticMarkup(<CloudQuestion account={{ id: 'm1', company: false, limitBytes: GIB, choice: 'ask' }} onChoose={() => {}} />);
  expect(own).toContain('1 GB free');
  expect([own.match(/<button/g)?.length, own.includes('design.home.cloud-yes'), own.includes('design.home.cloud-no')]).toEqual([2, true, true]);
  const company = renderToStaticMarkup(<CloudQuestion account={{ id: 'm1@o1', company: true, limitBytes: GIB, choice: 'ask' }} onChoose={() => {}} />);
  expect([company.includes('company'), company.includes('free')]).toEqual([true, false]);
});

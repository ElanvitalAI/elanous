import { expect, test } from 'bun:test';
import { surfaceForwards } from './daemon-config';
import { HQ_OUTSIDE_META, HQ_OUTSIDE_PATHS_META, hqOutsideNow, opensOutside, outsideForwards, terminalAddress, type DocumentHead } from './hq-outside-rules';

const head = (lines: Record<string, string>): DocumentHead => ({ querySelector: (selector: string) => {
  const name = /name="([^"]+)"/.exec(selector)?.[1] ?? '';
  return name in lines ? { getAttribute: () => lines[name]! } : null;
} }) as unknown as DocumentHead;
const door = head({ [HQ_OUTSIDE_META]: 'design,chat', [HQ_OUTSIDE_PATHS_META]: '/v1/health, /v1/sessions/store,/v1/sessions/store/*,/v1/sessions/store/*/messages' });

test('behind the door only the written requests are sent', () => {
  for (const path of ['/v1/health', '/v1/sessions/store?limit=5', '/v1/sessions/store/abc', '/v1/sessions/store/abc/messages']) expect(outsideForwards(path, door)).toBe(true);
  for (const path of ['/v1/terminals', '/v1/sessions/store/', '/v1/sessions/store/a/b', '/v1/sessions', '/v1/healthz', '/', '']) expect(outsideForwards(path, door)).toBe(false);
  expect(surfaceForwards('/v1/logs', door)).toBe(false); expect(surfaceForwards('/v1/health', door)).toBe(true);
});
test('a door that writes no requests lets none through, and at the headquarters itself nothing changes', () => {
  expect(outsideForwards('/v1/health', head({ [HQ_OUTSIDE_META]: '' }))).toBe(false); expect(hqOutsideNow(head({ [HQ_OUTSIDE_META]: '' }))).toBe(true);
  expect(outsideForwards('/v1/terminals', head({}))).toBeNull(); expect(surfaceForwards('/v1/terminals', head({}))).toBe(true);
});
test('the terminals of this headquarters are opened by its name', () => {
  expect(terminalAddress('https://terminal.example.com', 'hq.example.app')).toBe('https://terminal.example.com/#h=hq');
});
test('a link to a page that is shut from outside is not followed', () => {
  const open = ['/chat', '/app/design/link/'];
  for (const yes of ['/chat', '/app/chat/?new=1', '/chat#x', '/app/design/link/', '/v1/attachments/a', '#top', 'https://example.com/settings', '//example.com/a', 'blob:x', 'mailto:a@example.com']) expect(opensOutside(yes, open)).toBe(true);
  for (const no of ['/settings', '/settings#ai', '/app/settings/', '/bots', '/chatter', '/', '/design']) expect(opensOutside(no, open)).toBe(false);
});

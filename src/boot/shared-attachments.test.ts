import { afterAll, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { conversationAttachment } from '../browser-shared/browser-file-authority.js';
import type { LLMMessage } from '../llm.js';
import { latestSketch, SHARED_PICTURE_NOTE, withSharedPictures } from './shared-attachments.js';

const base = mkdtempSync('/tmp/shared-pictures-');
afterAll(() => rmSync(base, { recursive: true, force: true }));
const file = (name: string, bytes: string, folder = 'att-abc-0001'): string => {
  mkdirSync(join(base, folder), { recursive: true });
  writeFileSync(join(base, folder, name), bytes);
  return join(base, folder, name);
};
const user = (content: string): LLMMessage => ({ role: 'user', content });
const pictures = (message: LLMMessage): string[] => Array.isArray(message.content)
  ? message.content.flatMap((block) => (block.type === 'image' ? [Buffer.from(block.base64, 'base64').toString()] : [])) : [];

test('a picture shared without words goes to the model with the question that follows, and the history keeps its words', async () => {
  const shared = user(`[attached] ${file('IMG 1.jpg', 'one')}`);
  const out = await withSharedPictures([shared, user('여기는 어디로 보이나요')], 'chat-a', base);
  expect(pictures(out[0]!)).toEqual(['one']);
  expect((out[0]!.content as { text?: string }[]).at(-1)!.text).toBe(SHARED_PICTURE_NOTE);
  expect(shared.content).toBeString();
  expect(out[1]!.content).toBe('여기는 어디로 보이나요');
  // asked again later
  const later = await withSharedPictures([shared, user('어디'), { role: 'assistant', content: '바닷가' }, user('그 사진 다시 봐')], 'chat-a', base);
  expect(pictures(later[0]!)).toEqual(['one']);
});

test('a PDF is noted as this conversation\'s so Read opens it, and is not put in as a picture', async () => {
  const path = file('plan.pdf', '%PDF', 'att-abc-0002');
  const out = await withSharedPictures([user(`[attached] ${path}`), user('요약해 줘')], 'chat-b', base);
  expect(pictures(out[0]!)).toEqual([]);
  expect(conversationAttachment('chat-b', path)).not.toBeNull();
});

test('the line of a picture sent with words and kept as text is read back', async () => {
  const path = file('a.png', 'png', 'att-abc-0003');
  await withSharedPictures([user(`[attached] ${path}`)], 'chat-c', base);
  const out = await withSharedPictures([user(`보세요\n[image]\n[attached image path: ${path}]`), { role: 'assistant', content: '네' }, user('다시')], 'chat-c', base);
  expect(pictures(out[0]!)).toEqual(['png']);
});

test('a line naming another file, an assistant line or an old line with no record stays words', async () => {
  const outside = join(base, 'secret.png'); writeFileSync(outside, 'no');
  const old = file('old.png', 'old', 'att-abc-0004');
  const messages = [user(`[attached] ${old}`), { role: 'assistant' as const, content: `[attached] ${file('b.png', 'b', 'att-abc-0005')}` },
    user(`[attached] ${outside}\n[attached] /etc/hosts\n[attached] ${base}/att-abc-0001/../secret.png`)];
  expect(await withSharedPictures(messages, 'chat-d', base)).toEqual(messages);
});

test('at most ten pictures, the newest ones', async () => {
  const lines = Array.from({ length: 12 }, (_, i) => user(`[attached] ${file(`p${i}.png`, String(i), `att-many-${String(i).padStart(4, '0')}`)}`));
  const out = await withSharedPictures(lines, 'chat-e', base);
  expect(out.flatMap(pictures)).toEqual(['2', '3', '4', '5', '6', '7', '8', '9', '10', '11']);
});

test('once answered about, a large picture goes along as a smaller copy; the first time it goes as it is', async () => {
  const { default: sharp } = await import('sharp');
  const big = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#3366cc' } }).jpeg().toBuffer();
  mkdirSync(join(base, 'att-big-0001'), { recursive: true });
  const path = join(base, 'att-big-0001', 'big.jpg'); writeFileSync(path, big);
  const width = async (message: LLMMessage) => (await sharp(Buffer.from((message.content as { type: string; base64?: string }[]).find((block) => block.type === 'image')!.base64!, 'base64')).metadata()).width;
  const line = user(`[attached] ${path}`);
  expect(await width((await withSharedPictures([line, user('뭐야')], 'chat-f', base))[0]!)).toBe(2000);
  const later: LLMMessage[] = [line, { role: 'assistant', content: '파랑' }, user('다시')];
  expect(await width((await withSharedPictures(later, 'chat-f', base))[0]!)).toBe(1600);
  const sent: LLMMessage = { role: 'user', content: [{ type: 'text', text: '이거' }, { type: 'image', mediaType: 'image/jpeg', base64: big.toString('base64') }] };
  expect(await width((await withSharedPictures([sent, ...later.slice(1)], 'chat-f', base))[0]!)).toBe(1600);
});

test.if(process.platform === 'darwin')('a HEIC photo goes to the model as JPEG', async () => {
  const { default: sharp } = await import('sharp');
  const folder = join(base, 'att-heic-0001'); mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'a.png'), await sharp({ create: { width: 64, height: 64, channels: 3, background: '#cc3333' } }).png().toBuffer());
  execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', join(folder, 'a.png'), '--out', join(folder, 'IMG.HEIC')], { stdio: 'ignore' });
  const out = await withSharedPictures([user(`[attached] ${join(folder, 'IMG.HEIC')}`)], 'chat-g', base);
  expect((out[0]!.content as { type: string; mediaType?: string }[]).find((block) => block.type === 'image')!.mediaType).toBe('image/jpeg');
});

test('a sheet drawn by hand is told as an idea and marks as pointing, in the order of the message; an answered one is not asked back', async () => {
  const text = (message: LLMMessage) => (message.content as { text?: string }[]).at(-1)!.text!;
  const second = file('hand-drawing-2.png', 'two', 'att-hand-0002'), first = file('hand-drawing.png', 'one', 'att-hand-0001'), photo = file('shop.jpg', 'photo', 'att-hand-0003'), marked = file('hand-marks.png', 'marks', 'att-hand-0004');
  const ask = user([second, photo, first, marked].map((path) => `[attached] ${path}`).concat('이런 앱 만들어 줘').join('\n'));
  const [out] = await withSharedPictures([ask], 'chat-hand', base);
  expect(pictures(out!)).toEqual(['two', 'photo', 'one', 'marks']);
  expect(text(out!)).toContain('a concept, not a screen that exists (picture 1, picture 3; 2 pages, to be read in this order');
  expect(text(out!)).toContain('on a picture (picture 4)');
  expect(text(out!)).toContain('one short line');
  const later = await withSharedPictures([ask, { role: 'assistant', content: '두 화면으로 이해했어요.' }, user('응')], 'chat-hand', base);
  expect(text(later[0]!)).toContain('a concept'); expect(text(later[0]!)).not.toContain('one short line');
  // Sent with words as picture blocks (the desktop's box), and what is no drawing of ours.
  const sent: LLMMessage = { role: 'user', content: [{ type: 'text', text: '봐 줘' }, { type: 'image', mediaType: 'image/png', base64: Buffer.from('m').toString('base64') }, { type: 'text', text: `[attached image path: ${marked}]` }] };
  expect(text((await withSharedPictures([sent], 'chat-hand', base))[0]!)).toContain('no part of the picture');
  expect(text((await withSharedPictures([user(`[attached] ${file('my-second-hand-drawing-shop.png', 'x', 'att-hand-0005')}`)], 'chat-hand', base))[0]!)).toBe(SHARED_PICTURE_NOTE);
  // The clean drawing is made from the newest sheets only, without the photo between them.
  const bytes = (await latestSketch([user(`[attached] ${marked}`), ask, user('깔끔하게 그려 줘')], 'chat-hand', base)).map((one) => Buffer.from(one.base64, 'base64').toString());
  expect(bytes).toEqual(['two', 'one']);
  expect(await latestSketch([user('안녕')], 'chat-hand', base)).toEqual([]);
});

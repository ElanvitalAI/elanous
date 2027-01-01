import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pictureLine } from '../../ux-sim/sim-world/desktop/PASTED-PICTURE-REACHES-ELS-OVER-SSH.js';
import { createPictureReceiver } from './receiver.js';
import { createRoadReader, frame, FRAME_BEGIN, ROAD_PART_BYTES, say, type RoadSaid } from './wire.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const root = () => { const dir = mkdtempSync(join(tmpdir(), 'picture-road-')); dirs.push(dir); return dir; };
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const png = (size: number) => { const bytes = new Uint8Array(size).fill(7); bytes.set(PNG); return new File([bytes], 'a.png', { type: 'image/png' }); };
const kept = (dir: string) => existsSync(join(dir, 'store', 'terminal')) ? readdirSync(join(dir, 'store', 'terminal')).length : 0;
const ID = '0123456789abcdef';

test('the offer counts only while it is the last thing written, however the output is cut', () => {
  for (const cut of [1, 2, 5, 100]) {
    const heard: RoadSaid[] = []; const reader = createRoadReader((said) => heard.push(said));
    const feed = (text: string) => { for (let i = 0; i < text.length; i += cut) reader.seen(text.slice(i, i + cut)); };
    feed(`frame${say(ID, 'got', 1, 500)}${say(ID, 'here', 1)}`);
    expect(reader.offer()).toBe(ID); expect(heard).toEqual([{ word: 'got', id: ID, rest: ['1', '500'] }]);
    feed('$ '); expect(reader.offer()).toBeNull();
    feed(say(ID, 'here', 1)); expect(reader.offer()).toBe(ID);
    feed('\x1b['); expect(reader.offer()).toBeNull();
    feed('0m'); feed(say(ID, 'here', 1)); expect(reader.offer()).toBe(ID);
  }
});

test('keys pass unchanged and at once, also Esc, Hangul, a paste, and a frame that is not of this view', () => {
  const els = createPictureReceiver({ id: ID, computer: 'hq', write() {}, save: async () => '', target: () => 'p', paste: () => 'pasted' });
  for (const text of ['\x1b', 'ㅎ', '한글', '\x1b[200~두 줄\n글\x1b[201~', '\x1b[<0;3;4M', '\x02', `${FRAME_BEGIN}x`, frame('f'.repeat(16), 'ask', 1, 10)]) expect(els.keys(text)).toBe(text);
  expect(els.busy()).toBe(false);
  // The terminal's own answer in the middle of a frame reaches els, and the frame stays whole.
  const ask = frame(ID, 'ask', 1, 5000);
  expect(els.keys(`a${ask.slice(0, 12)}`)).toBe('a'); expect(els.keys(`\x1b[0n${ask.slice(12)}b`)).toBe('\x1b[0nb');
  expect(els.busy()).toBe(true);
});

test('els closes in the middle of a picture: the app stops first and the shell behind gets nothing', async () => {
  const dir = root(); const at = pictureLine(dir, { delay: 5 }); const els = at.openEls(); await at.settled();
  const sending = at.intake.pictures([png(600_000)]);
  while (!els.busy() || !at.status.some((one) => Number(one.vars?.percent) > 5)) await Bun.sleep(2);
  await els.leave(2_000); at.closeEls(); await sending; await Bun.sleep(40);
  expect(at.typed.shell).toBe(''); expect(kept(dir)).toBe(0);
  expect(at.last()?.text).toBe('The picture did not arrive. Paste it again.');
});

test('the line dies in the middle: nothing half is kept, and the next picture goes', async () => {
  const dir = root(); const at = pictureLine(dir, { delay: 5 }); at.openEls(); await at.settled();
  const sending = at.intake.pictures([png(600_000)]);
  while (!at.status.some((one) => Number(one.vars?.percent) > 5)) await Bun.sleep(2);
  at.road.lost(); await sending;
  expect(at.last()?.text).toBe('The picture did not arrive. Paste it again.'); expect(kept(dir)).toBe(0);
});

test('another pane came to the front: the path is not pasted there, and the line says so', async () => {
  const dir = root(); const at = pictureLine(dir, { delay: 3 }); at.openEls(); await at.settled();
  const sending = at.intake.pictures([png(200_000)]);
  while (!at.status.some((one) => Number(one.vars?.percent) > 0)) await Bun.sleep(1);
  at.front('pane:p2'); await sending;
  expect(at.typed.pane).toBe(''); expect(at.last()?.text).toContain('another tab is in front');
  at.front(undefined); await at.intake.pictures([png(5_000)]);
  expect(at.last()?.text).toContain('Close the open question');
});

test('a full 10 MB arrives; never more than 16 parts are on their way, so a key does not wait behind the whole picture', async () => {
  const dir = root(); const at = pictureLine(dir, { delay: 1, cut: 4096 }); at.openEls(); await at.settled();
  let most = 0; const watch = setInterval(() => { most = Math.max(most, at.most()); }, 1);
  await at.intake.pictures([png(10 * 1024 * 1024)]); clearInterval(watch);
  expect(at.last()?.vars).toMatchObject({ computer: 'mshq', size: '10.0 MB' });
  expect(most).toBeGreaterThan(0); expect(most).toBeLessThan(17 * (ROAD_PART_BYTES * 4 / 3 + 64));
}, 30_000);

test('two pictures of one press go one after the other', async () => {
  const at = pictureLine(root()); at.openEls(); await at.settled();
  await at.intake.pictures([png(3_000), png(4_000)]);
  expect(at.typed.pane.match(/picture-\d+\.png/g)).toHaveLength(2);
  expect(at.last()).toEqual({ text: 'Sent {count} pictures to {computer} ({size})', vars: { count: 2, computer: 'mshq', size: '7 KB' } });
});

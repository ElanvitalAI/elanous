import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDeviceList } from './device-list.js';
import { guestHelper, helperTask } from './guest-helper.js';
import { whatItSees } from './what-it-sees.js';

test('only a person is asked for the six fixed tasks, not another wish', () => {
  for (const [text, expected] of [['조금 덥네요', 'heat'], ['외투 좀 맡아 주세요', 'coat'], ['의자 하나 더요', 'chair'], ['물 주세요', 'water'], ['택시 불러 주세요', 'taxi'], ['택시 예약해 주세요', 'taxi'], ['도와 주세요', 'help']] as const) expect([text, helperTask(text)]).toEqual([text, expected]);
  for (const text of ['', '커피 주세요', '물 주세요 영어로 번역해 주세요', '고래 그려 주세요']) expect([text, helperTask(text)]).toEqual([text, null]);
});

test('one device and task are one question for two minutes; replies stay on the asking screen', () => {
  const root = mkdtempSync(join(tmpdir(), 'helper-test-'));
  try {
    const devices = createDeviceList(root), one = devices.add('창가', 'ipad', { may: ['see', 'say'], shared: true, titles: true, answers: false })!, two = devices.add('문가', 'ipad', { may: ['see', 'say'], shared: true, titles: true, answers: true })!;
    const h = guestHelper(root), start = 1_000_000;
    const id = h.start('조금 덥네요 나쁜말', one.id, '창가', start)!;
    expect(h.start('조금 덥네요', one.id, '창가', start + 119_999)).toBe(id);
    expect(h.start('조금 덥네요', one.id, '창가', start + 120_000)).not.toBe(id);
    expect(h.start('조금 덥네요', two.id, '문가', start + 1)).not.toBe(id);
    const q = h.asks().find((a) => a.key === id)!;
    expect(q.title).toBe('창가 손님: 조금 덥다고 하세요. 가 볼까요?');
    expect(JSON.stringify(q)).not.toContain('나쁜말');
    const screen = (device: string, may: ('see' | 'say' | 'decide')[], own: boolean) => whatItSees(h.work(), h.asks(), { may, titles: true, answers: false, says: own ? [['say', id]] : [], shared: true }).filter((w) => w.i === id);
    expect(screen(one.id, ['see', 'say'], true)[0]?.result?.text).toBe('도우미에게 전했어요');
    expect(screen(two.id, ['see', 'say'], false)).toEqual([]);
    expect(screen(two.id, ['see', 'decide'], false)[0]?.ask).toBe('창가 손님: 조금 덥다고 하세요. 가 볼까요?');
    expect(h.answer(id, true)).toBe('done'); expect(h.answer(id, false)).toBe('gone');
    expect(screen(one.id, ['see', 'say'], true)[0]?.result?.text).toBe('금방 갈게요');
    const no = h.start('외투 좀 맡아 주세요', one.id, '창가', start)!; expect(h.answer(no, false)).toBe('done');
    expect(h.work().find((w) => w.id === no)?.helperLine).toBe('그건 아직 못 해 드려요. 짧은 글이나 그림, 방명록은 바로 해 드릴게요.');
    expect(guestHelper(root).work().find((w) => w.id === no)?.helperLine).toBe('그건 아직 못 해 드려요. 짧은 글이나 그림, 방명록은 바로 해 드릴게요.');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a drink goes to a person at once, in our own words, and nobody says a machine makes it', () => {
  const root = mkdtempSync(join(tmpdir(), 'helper-drink-'));
  try {
    const h = guestHelper(root), at = 1_000_000, asked = (id: string) => h.asks().find((a) => a.key === id)!.title, line = (id: string) => h.work().find((w) => w.id === id)?.helperLine;
    const id = h.start('커피 두 잔 주세요', 'pad', '창가', at)!; expect(asked(id)).toBe('창가 손님: 커피 두 잔을 원하세요. 가져다 드릴까요?'); expect(line(id)).toBe('도우미에게 전했어요. We told a helper.');
    expect(h.start('커피 두 잔 주세요', 'pad', '창가', at + 9_999)).toBe(id); // the same press again
    const next = h.start('커피 두 잔 주세요', 'pad', '창가', at + 10_000)!; expect(next).not.toBe(id); // the next guest at the same screen
    expect(h.answer(id, true)).toBe('done'); expect(line(id)).toBe('도우미가 가져다 드려요. A helper is bringing it.');
    expect(h.answer(next, false)).toBe('done'); expect(line(next)).toStartWith('지금은 가져다 드리기 어려워요.');
    for (const [text, order] of [['창가 커피 한 잔 주세요', '커피 한 잔'], ['two coffees please', '커피 두 잔'], ['따뜻한 물 하나랑 커피 하나 주세요', '따뜻한 물 한 잔, 커피 한 잔'], ['저기요, 커피 한 잔만 부탁드려요', '커피 한 잔'], ['커피 세 잔이요', '커피 세 잔']] as const)
      expect(asked(h.start(text, `for ${text}`, '창가', at)!)).toBe(`창가 손님: ${order}을 원하세요. 가져다 드릴까요?`);
    for (const text of ['커피 이야기 써 줘', '맥주 두 잔 주세요', '커피 한 잔 주세요 그리고 메일 보내 줘', '커피 그려 주세요']) expect([text, h.start(text, 'pad', '창가', at)]).toEqual([text, null]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('two processes and a restart keep one request', async () => {
  const root = mkdtempSync(join(tmpdir(), 'helper-race-'));
  try {
    const script = `import { guestHelper } from './src/device-door/guest-helper.ts'; console.log(guestHelper(process.argv[1]).start('조금 덥네요', 'same-device', '창가', 1000000));`;
    const run = () => Bun.spawn(['bun', '-e', script, root], { stdout: 'pipe', stderr: 'pipe' });
    const a = run(), b = run();
    const [outA, outB, errA, errB, exitA, exitB] = await Promise.all([new Response(a.stdout).text(), new Response(b.stdout).text(), new Response(a.stderr).text(), new Response(b.stderr).text(), a.exited, b.exited]);
    expect([exitA, errA, exitB, errB]).toEqual([0, '', 0, '']);
    expect(outA.trim()).toBe(outB.trim());
    expect(guestHelper(root).asks().map((q) => q.key)).toEqual([outA.trim()]);
    expect(guestHelper(root).start('조금 덥네요', 'same-device', '창가', 1000001)).toBe(outA.trim());
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a broken helper store is a failure, not an empty successful answer', () => {
  const root = mkdtempSync(join(tmpdir(), 'helper-broken-'));
  try { mkdirSync(join(root, 'device-door')); writeFileSync(join(root, 'device-door', 'guest-helper.sqlite'), 'broken'); expect(() => guestHelper(root).asks()).toThrow(); }
  finally { rmSync(root, { recursive: true, force: true }); }
});

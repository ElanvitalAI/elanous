import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import { canDoFile, HOME_GRAPHS } from './can-do.js';
import { installedGraphs } from '../exec-requests/planner.js';
import { checkGuestSettings, checkReady, GUEST_WISHES, type ReadyDeps } from './ready-check.js';

test('guest settings and each wish are reported independently, without changing the guest file', async () => {
  const root = mkdtempSync(`${tmpdir()}/guest-ready-`);
  try {
    const file = canDoFile(root); mkdirSync(dirname(file), { recursive: true });
    const content = JSON.stringify({ guests: true, graphs: HOME_GRAPHS }); writeFileSync(file, content, { mode: 0o600 });
    const read = await installedGraphs(undefined, `${root}/none`), all = async () => read; // read once: nine times took 17 s on a busy computer
    expect((await checkGuestSettings(root, all)).every((line) => line.ok)).toBe(true);
    for (const missing of GUEST_WISHES) {
      const lines = await checkGuestSettings(root, async () => (await all()).filter((g) => g.id !== missing));
      expect(lines.filter((line) => !line.ok).map((line) => line.id)).toEqual([missing]);
      expect(lines.find((line) => line.id === missing)?.text).toContain('고칠 것:');
    }
    expect(await Bun.file(file).text()).toBe(content);
    writeFileSync(file, '{}');
    expect((await checkGuestSettings(root, all)).filter((line) => !line.ok).map((line) => line.id)).toEqual(['guest-mode']);
    expect((await checkGuestSettings(root, async () => { throw new Error('unavailable'); })).filter((line) => !line.ok)).toHaveLength(GUEST_WISHES.length + 1); // each wish, and the guest day itself
    // Nothing offered, or something that is never started for a guest: red before the evening.
    const red = async (graphs: unknown) => { writeFileSync(file, JSON.stringify({ guests: true, graphs })); return (await checkGuestSettings(root, async () => [...await all(), { id: 'mail', title: 'Mail', path: `${root}/mail.yaml` }])).filter((line) => !line.ok).map((line) => line.id); };
    expect(await red([])).toEqual(['offer']); expect(await red(['mail'])).toEqual(['offer', 'offer:mail']); expect(await red(['guest-book', 'mail'])).toEqual(['offer:mail']); expect(await red(['guest-book'])).toEqual([]);
    writeFileSync(`${root}/occasion.txt`, 'Opening\nevening'); expect((await checkGuestSettings(root, all)).find((line) => line.id === 'occasion')?.text).toContain('«Opening evening»');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('offered wishes name missing and unknown graphs', async () => {
  const root = mkdtempSync(`${tmpdir()}/guest-offer-`);
  try {
    const file = canDoFile(root); mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ guests: true, graphs: HOME_GRAPHS, ko: ['커피', '가게 한 줄', '그림', '방명록'], en: ['coffee'] }), { mode: 0o600 });
    const lines = await checkGuestSettings(root, installedGraphs);
    expect(lines.filter((l) => !l.ok).map((l) => l.id)).toEqual(['wish:커피']);
    expect(lines.find((l) => l.id === 'wish:커피')?.text).toContain('coffee');
    writeFileSync(file, JSON.stringify({ guests: true, ko: ['알 수 없는 것'], en: ['unknown'] }));
    expect((await checkGuestSettings(root, async () => [])).find((l) => l.id === 'wish:알 수 없는 것')?.text).toContain('확인할 줄 모르는 부탁');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('both brains are named, with what is left of each; too little for the evening is red', async () => {
  const root = mkdtempSync(`${tmpdir()}/ready-room-`), week = (n: number, five?: number) => ({ windows: [...(five === undefined ? [] : [{ kind: 'session' as const, remainingPercent: five }]), { kind: 'weekly' as const, remainingPercent: n }] });
  const look = async (behind: string, room: ReadyDeps['room'], behindAnswer = behind && 'ready') => (await checkReady({ root, door: async () => ({ open: true, devices: [] }), graphs: async () => [], ai: async () => ({ answer: 'ready', brain: 'openai-codex', behind, behindAnswer }), room, internet: async () => true, power: async () => ({ ac: true, awake: true }), disk: async () => 2 * 1024 ** 3 })).lines.filter((l) => /^(?:room|second)/u.test(l.id));
  try {
    const good = await look('grok', async (name) => name === 'grok' ? week(18) : { account: 'evening', ...week(41, 62) });
    expect(good.map((l) => [l.id, l.ok])).toEqual([['second-brain', true], ['room:openai-codex', true], ['room:grok', true]]); expect(good[1]!.text).toBe('openai-codex (evening): 남은 양 5시간 62%, 이번 주 41%');
    const short = await look('grok', async (name) => name === 'grok' ? week(9) : week(41, 12)); expect(short.map((l) => l.ok)).toEqual([true, false, false]); expect(short[1]!.text).toContain('너무 적게 남음'); expect(short[2]!.text).toContain('이번 주 10% 넘게 필요');
    const shut = (await look('grok', async () => week(90, 90), ''))[0]!; expect([shut.ok, shut.text.includes('물어보니 답이 없음')]).toEqual([false, true]); // the meter is full and the login shut out
    const spent = (await look('', async () => ({ spent: true, ...week(90, 90) })))[1]!; expect([spent.ok, spent.text.includes('다 씀')]).toEqual([false, true]);
    const unknown = await look('', async () => { throw new Error('no'); }); expect(unknown.map((l) => [l.id, l.ok])).toEqual([['second-brain', false], ['room:openai-codex', false]]);
    expect((await look('grok', async () => undefined)).every((l) => l.ok)).toBe(true); // no meter is no shortage
  } finally { rmSync(root, { recursive: true, force: true }); }
});

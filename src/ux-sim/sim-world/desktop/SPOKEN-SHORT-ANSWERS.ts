// SPOKEN-SHORT-ANSWERS — a person speaks to the chat and hears one or two sentences; work it started says that it ended, by the real notice
// door and in its own words. The page's voice code, the door with its ledger and the words told to the AI are real; the loudspeaker is made up.
import assert from 'node:assert/strict';
import { composeDaemonSystemPrompt } from '../../../boot/daemon-runtime.js';
import { CHAT_SPOKEN_PROMPT } from '../../../acp/chat-shows.js';
import { noticePolicy } from '../../../notices/notice-policy.js';
import { withTrialDoor } from '../../../notices/trial-door.js';
import type { SimWorldScenario } from '../types.js';

interface Line { text: string; onstart?: () => void; onend?: () => void }

/** The page's own files are read at run time: the server's type check does not follow the page's paths. */
const pageFile = (file: string): Promise<any> => import(`../../../../apps/pwa/src/${file}`);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOKEN-SHORT-ANSWERS',
  title: 'A spoken question is answered aloud in one or two sentences, a typed one never; spoken work says when it ended, and is silent in the quiet hours',
  run: (ctx) => withTrialDoor(ctx.universeRoot, async (trial) => {
    const heard: Line[] = [], store = new Map<string, string>(), page = new EventTarget(), saved = ['window', 'document', 'navigator', 'SpeechSynthesisUtterance', 'Element'].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
    let front = true, cancelled = 0;
    const set = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    Object.assign(page, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } },
      speechSynthesis: { getVoices: () => [{ lang: 'ko-KR', localService: true }], speak: (line: Line) => { heard.push(line); line.onstart?.(); }, cancel: () => { cancelled++; } }, elanousNotice: { locked: async () => false } });
    set('window', page); set('Element', class {}); set('navigator', { language: 'ko-KR' });
    set('document', { get visibilityState() { return front ? 'visible' : 'hidden'; }, hasFocus: () => front, documentElement: { dataset: {} }, querySelector: () => null });
    set('SpeechSynthesisUtterance', class { constructor(readonly text: string) {} });
    try {
      const voice = await pageFile('voice/spoken-answers.ts'), { noticeLines } = await pageFile('lib/notices.ts');
      const CHAT = 'chat-1', say = (spoken: boolean) => { if (spoken) voice.rememberSpoken('매출 표 만들어 줘'); const was = voice.takeSpoken('매출 표 만들어 줘'); voice.chatWasSpokenTo(CHAT, was); return was; };
      const beat = async (change = {}) => { const told = trial.beat({ front, ...change }); voice.quietNow(told.quiet); for (const notice of told.show) await voice.noticeSpoken(notice, noticeLines(notice, true)); };
      const ended = async (key: string, name: string) => { trial.door.happened({ key, kind: 'task_done', place: `task:${key}`, url: `/app/chat/?session=${CHAT}`, name }); await trial.pass(); await beat(); };

      // Only the spoken message asks the AI for an opening made for the ear, and only its answer is heard.
      const told = (spoken: boolean) => composeDaemonSystemPrompt(undefined, { elanous: { chatWidgets: true, ...(spoken ? { spoken: true } : {}) } });
      assert.ok(told(true).includes(CHAT_SPOKEN_PROMPT)); assert.ok(!told(false).includes(CHAT_SPOKEN_PROMPT));
      await beat();
      assert.equal(say(true), true);
      await voice.answerSpoken(CHAT, { text: '표를 만들고 있어요. 끝나면 알려 드릴게요.\n\n| 지점 | 매출 |\n|---|---|\n| 부산 | 35000 |' }, Date.now());
      assert.deepEqual(heard.map((line) => line.text), ['표를 만들고 있어요. 끝나면 알려 드릴게요.']);

      // The person speaks or presses a key: silence at once.
      page.dispatchEvent(new Event('keydown'));
      assert.equal(cancelled, 1);

      // The work ends while they are in another program: its notice is heard, and a number that is nobody's business is not.
      front = false;
      await ended('task-1', '부산 매출 표');
      assert.equal(heard.at(-1)!.text, '맡긴 일이 끝났어요. 부산 매출 표'); heard.at(-1)!.onend!();
      await ended('task-2', '계좌 110-222-333444 정리');
      assert.ok(!/\d/.test(heard.at(-1)!.text)); heard.at(-1)!.onend!();
      ctx.recorder.event('spoken.heard', { lines: heard.length });

      // Quiet hours: the notice is shown and not heard. Afterwards a typed message ends the voice for this chat.
      const count = heard.length, rules = { computer: true, phone: true };
      trial.door.ledger.saveSettings({ ...rules, quiet: { on: true, from: '00:00', to: '23:59' } });
      await ended('task-3', '밤 정리');
      assert.equal(heard.length, count);
      // Who asks now is awake: the answer is heard.
      front = true;
      await voice.answerSpoken(CHAT, { text: '지금은 밤 11시예요.' }, Date.now());
      assert.equal(heard.at(-1)!.text, '지금은 밤 11시예요.'); heard.at(-1)!.onend!();
      front = false;
      trial.door.ledger.saveSettings({ ...rules, quiet: { ...noticePolicy().quiet, on: false } });
      assert.equal(say(false), false);
      await ended('task-4', '글로 맡긴 일');
      assert.equal(heard.length, count + 1);
      return { ok: true };
    } finally {
      const { stopSpeaking, quietNow } = await pageFile('voice/spoken-answers.ts');
      stopSpeaking('scene-over'); quietNow(undefined);
      for (const [name, was] of saved) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name);
    }
  }),
}];

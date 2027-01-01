// EAR-SAYS-WHEN-IT-HEARD-NOTHING — a tablet that heard nothing says so, through the real door.
// The device, its line and the door are the real ones. The microphone is one number in memory.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// The same three sentences as HearingFeedback.swift and Heard.speech. Loudness is one number, never a recording.
const SHORT = '조금 길게 누르고 말해 주세요';
const LOUD = '주변이 시끄러워요. 가까이 대고 말해 주세요';
const NONE = '잘 못 들었어요. 한 번만 더요';
const THREE = [SHORT, LOUD, NONE] as const;
const SHORT_HOLD = 0.4; // not-policy: the press boundary of the interaction contract
const NOISY = 0.15; // not-policy: provisional normalized loudness, the same line as HearingFeedback.noisyRMS
const LATE = 0.7; // not-policy: words that arrive within this of letting go still count

/** What the tablet shows. Found words are sent as they are; an empty hearing shows one of the three sentences. */
function hearing(words: string, held: number, loudness: number, lateMs: number): { say?: string; shown?: string } {
  if (held < SHORT_HOLD) return { shown: SHORT };
  if (words && lateMs <= LATE * 1000) return { say: words };
  if (!words && loudness >= NOISY) return { shown: LOUD };
  return { shown: NONE };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EAR-SAYS-WHEN-IT-HEARD-NOTHING',
  title: 'The tablet says it when it heard nothing, instead of staying silent',
  async run(ctx) {
    const root = join(ctx.universeRoot, `ear-says-${ctx.seed}`); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    const undo: (() => void)[] = [];
    try {
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => {
        for (let n = 0; n < 100; n += 1) { const got = find(); if (got) return got; await Bun.sleep(10); }
        throw new Error(`not within one second: ${what}`);
      };
      const graphs = await installedGraphs();
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => graphs, callLLM: async () => '{"answer":"ok"}' });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) });
      undo.push(() => door.close());
      const news: LineNews[] = [];
      const line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'lg', name: '태블릿', news: (m) => news.push(m) });
      undo.push(line.stop);
      const digits = await wait(() => news.find((m) => m.k === 'digits'), 'the pairing digits');
      assert.ok(door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true }).ok, 'the real door did not accept the tablet');
      await wait(() => news.some((m) => m.k === 'welcome'), 'welcome');

      const sent: string[] = [];
      const screen: string[] = [];
      const release = (words: string, held: number, loudness: number, lateMs: number): void => {
        const before = Date.now();
        const got = hearing(words, held, loudness, lateMs);
        if (got.say) { line.say(got.say); sent.push(got.say); }
        if (got.shown) screen.push(got.shown);
        assert.ok(Date.now() - before <= 1_000, `the sentence took more than a second: ${Date.now() - before}ms`);
      };

      // C1: letting go with no words shows one of the three sentences, and sends nothing.
      release('', 1.2, 0, 0);
      assert.ok(THREE.includes(screen.at(-1) as typeof THREE[number]), `expected one of the three sentences, observed ${screen.at(-1)}`);
      assert.equal(sent.length, 0, `an empty hearing sent ${sent.join(',')}`);
      ctx.recorder.step('C1-empty-hearing-shows-one-sentence');

      // C2: found words go through the real door exactly as they are.
      const words = '예약 둘 부탁합니다';
      const before = news.length;
      release(words, 1.2, 0, 0);
      const taken = await wait(() => news.slice(before).find((m) => m.k === 'ok'), 'the found words are taken');
      assert.equal(sent.at(-1), words, `expected the words unchanged, observed ${sent.at(-1)}`);
      assert.equal(taken.k, 'ok', 'the real door did not take the found words');
      ctx.recorder.step('C2-found-words-sent-exactly');

      // E1: a press shorter than 0.4 s shows the longer-press sentence and sends nothing.
      const sentBefore = sent.length;
      release('안녕하세요', 0.39, 0.9, 0);
      assert.equal(screen.at(-1), SHORT, `expected the longer-press sentence, observed ${screen.at(-1)}`);
      assert.equal(sent.length, sentBefore, 'a short press sent words');
      ctx.recorder.step('E1-short-press-sends-nothing');

      // E2: words that arrive 690 ms after letting go still count, and are sent exactly.
      const late = '조금 늦게 도착한 말';
      const lateBefore = news.length;
      release(late, 1.2, 0, 690);
      const lateTaken = await wait(() => news.slice(lateBefore).find((m) => m.k === 'ok'), 'the late words are taken');
      assert.equal(sent.at(-1), late, `expected the late words unchanged, observed ${sent.at(-1)}`);
      assert.equal(lateTaken.k, 'ok', 'the real door did not take the late words');
      ctx.recorder.step('E2-late-words-within-seven-hundred-ms');

      // A loud empty hearing names the noise, and never one of the other two.
      release('', 1.2, NOISY, 0);
      assert.equal(screen.at(-1), LOUD, `expected the loud-room sentence, observed ${screen.at(-1)}`);

      ctx.recorder.event('ear-says-when-it-heard-nothing', { seed: ctx.seed, shown: screen.length, sent: sent.length });
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return simWorldFailure(message, message);
    } finally {
      for (const stop of undo.reverse()) stop();
      if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir();
      _setPushSubsPathForTest(null);
    }
  },
}];

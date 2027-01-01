import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SURE_SENTENCE = '오늘의 날씨를 알려 주세요';
const CONFIRMED_SENTENCE = '내일 일정을 정리해 주세요';
const RETRY_SENTENCE = '다시 말한 문장을 보내 주세요';
const DISCARDED_SENTENCE = '버려져야 하는 불확실한 문장';

const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => {
  for (let n = 0; n < 600; n += 1) {
    const found = find();
    if (found) return found;
    await Bun.sleep(10);
  }
  throw new Error(`expected ${what}; observed timeout`);
}; // not-policy: local simulated device delivery ceiling; wait-reason: real websocket delivery is asynchronous

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PAD-ASKS-AGAIN-WHEN-UNSURE',
  title: 'Below the set certainty the words stay with two buttons; a sure sentence is sent at once',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'pad-asks-again-when-unsure');
    mkdirSync(root, { recursive: true });
    const undo: (() => void)[] = [];
    try {
      const sure = ctx.readProduct('apps/stage-devices/apple/Sources/StageLight/Sure.swift');
      const card = ctx.readProduct('apps/stage-devices/apple/Pad/SureCard.swift');
      const ear = ctx.readProduct('apps/stage-devices/apple/Pad/Ear.swift');
      const tests = readFileSync(join(process.cwd(), 'apps/stage-devices/apple/Tests/StageLightTests/SureTests.swift'), 'utf8');

      // One number, with its reason: a low word is not hidden by an average.
      assert.ok(sure.includes('public static let threshold: Float = 0.5'), 'expected threshold 0.5; observed a different number');
      assert.ok(sure.includes('not-policy: conservative provisional threshold'), 'expected the threshold reason next to the number');
      assert.ok(sure.includes('public static let timeout: TimeInterval = 15'), 'expected a 15 second confirmation; observed a different wait');
      assert.ok(sure.includes('public static func shouldAsk'), 'expected Sure.shouldAsk to be the one rule');
      assert.ok(sure.includes('case send(String)') && sure.includes('case ask(Pending)'), 'expected a sure sentence to send and an unsure one to ask');

      // Below the number the words stay, with the two large buttons.
      assert.ok(card.includes('Button("네, 이대로")') && card.includes('Button("다시 말하기")'), 'expected «네, 이대로» and «다시 말하기»; observed different buttons');
      assert.ok(card.includes('func accept') && card.includes('callback?(words)'), 'expected «네, 이대로» to send the held words');
      assert.ok(card.includes('func discard') && card.includes('if card.discard(item) { retry() }'), 'expected «다시 말하기» to throw the words away and open the ear again');
      assert.ok(card.includes('rule.expire(item.token') && card.includes('.seconds(Sure.timeout)'), 'expected nobody answering for fifteen seconds to drop the words');
      assert.ok(!card.slice(card.indexOf('func discard')).includes('callback?'), 'expected «다시 말하기» not to send the discarded words');

      // The ear calls that one rule and nothing else of the door changes.
      assert.ok(ear.includes('sureCard.heard(w, send: callback)'), 'expected Ear to hand a finished sentence to SureCard');
      assert.ok(ear.includes('SureCardView(card: ear.sureCard)'), 'expected the two buttons to stand on the tablet');
      assert.ok(tests.includes('Sure.shouldAsk([0.9, 0.1, 0.8])') && tests.includes('!Sure.shouldAsk([0.9, 0.5, 0.8])'), 'expected the test to fail a low word and pass a sure sentence');

      const store = new ExecRequestStore(root);
      const runner = new ExecRequestRunner({
        root,
        store,
        graphs: async () => [],
        callLLM: async () => JSON.stringify({ text: '받았습니다' }),
      });
      const door = createDeviceDoor({
        keys: await doorKeys(root),
        devices: createDeviceList(root),
        lookMs: 15, // not-policy: local simulated device polling cadence
        sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }),
      });
      undo.push(() => door.close());
      const news: LineNews[] = [];
      const pad = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'ipad', name: '패드', news: (m) => news.push(m) });
      undo.push(pad.stop);
      const digits = await wait(() => news.find((m) => m.k === 'digits'), 'Pad pairing digits');
      assert.ok(door.accept(digits.digits, { may: ['see', 'say'], titles: true, answers: true }).ok, 'expected Pad pairing accepted; observed a refusal');
      await wait(() => news.find((m) => m.k === 'welcome'), 'Pad welcome');

      const sendAndVerify = async (sentence: string) => {
        const reqId = pad.say(sentence);
        const reply = await wait(() => news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === reqId), `reply for ${sentence}`);
        assert.equal(reply.k, 'ok', `expected ok for ${sentence}; observed ${JSON.stringify(reply)}`);
        if (reply.k !== 'ok') throw new Error(`unexpected reply ${JSON.stringify(reply)}`);
        const job = await wait(() => store.list().find((w) => w.id === reply.i), `job for ${sentence}`);
        assert.equal(job.text, sentence, `expected delivered text ${sentence}; observed ${job.text}`);
      };

      await sendAndVerify(SURE_SENTENCE);
      await sendAndVerify(CONFIRMED_SENTENCE);
      await sendAndVerify(RETRY_SENTENCE);

      const deliveredTexts = store.list().map((w) => w.text);
      assert.equal(deliveredTexts.length, 3, `expected 3 delivered sentences; observed ${deliveredTexts.length}`);
      assert.ok(!deliveredTexts.includes(DISCARDED_SENTENCE), `expected the discarded sentence never delivered; observed ${deliveredTexts.join(' | ')}`);

      ctx.recorder.event('pad-asks-again-when-unsure', {
        threshold: 0.5,
        acceptLabel: '네, 이대로',
        retryLabel: '다시 말하기',
        timeoutSeconds: 15,
        deliveredCount: deliveredTexts.length,
      });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    } finally {
      for (const stop of undo.reverse()) stop();
    }
  },
}];

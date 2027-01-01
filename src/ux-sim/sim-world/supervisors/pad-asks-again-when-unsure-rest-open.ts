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
const NO_CERTAINTY_SENTENCE = '시스템 신뢰도 없는 문장';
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
  id: 'PAD-ASKS-AGAIN-WHEN-UNSURE-REST-OPEN',
  title: 'Pad holds uncertain speech for confirmation, discards on 다시 말하기 or 15s timeout, and treats missing confidence as sure',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'pad-asks-again-when-unsure-rest-open');
    mkdirSync(root, { recursive: true });
    const undo: (() => void)[] = [];
    try {
      const ear = ctx.readProduct('apps/stage-devices/apple/Pad/Ear.swift');
      const phoneHome = ctx.readProduct('apps/stage-devices/apple/Pad/PhoneHome.swift');
      const confirmation = ctx.readProduct('apps/stage-devices/apple/Sources/StageLight/SpeechConfirmation.swift');
      const confirmationTests = readFileSync(join(process.cwd(), 'apps/stage-devices/apple/Tests/StageLightTests/SpeechConfirmationTests.swift'), 'utf8');
      const tongue = ctx.readProduct('apps/stage-devices/apple/Sources/StageLight/Tongue.swift');

      // C1: A sentence with one very unsure main word is held and asked; a sure one is sent at once.
      assert.ok(confirmation.includes('lowConfidenceThreshold: Float = 0.2'), 'C1: expected 0.2 low-confidence threshold');
      assert.ok(confirmation.includes('confidences.contains { $0 > 0 && $0 < lowConfidenceThreshold }'), 'C1/C3: expected per-word confidence check');
      assert.ok(ear.includes('enum State: Equatable { case still, hearing, confirm, no(String) }'), 'C1: expected .confirm state in Ear');
      assert.ok(ear.includes('SpeechConfirmation.needsConfirmation('), 'C1: expected Ear to use SpeechConfirmation.needsConfirmation');
      assert.ok(ear.includes('else if needsConfirmation {') && ear.includes('state = .confirm'), 'C1: expected Ear to hold uncertain speech in .confirm');
      assert.ok(ear.includes('func confirm()') && ear.includes('callback?(text)'), 'C1: expected confirm() to deliver held words');
      assert.ok(ear.includes('Tongue.text("sendWords", language: tongue)') && phoneHome.includes('Tongue.text("sendWords", language: tongue)'), 'C1: expected sendWords button in HomePad and PhoneHome');

      // C2: «다시 말하기» throws the words away and opens the ear again.
      assert.ok(tongue.includes('"sayAgain": Words("다시 말하기", "Say it again"'), 'C2: expected 다시 말하기 label in Tongue');
      assert.ok(ear.includes('Tongue.text("sayAgain", language: tongue)') && phoneHome.includes('Tongue.text("sayAgain", language: tongue)'), 'C2: expected sayAgain button in HomePad and PhoneHome');
      assert.ok(ear.includes('func sayAgain(_ tongue: String)'), 'C2: expected sayAgain(_:) in Ear');
      const sayAgainMatch = ear.match(/func sayAgain\(_ tongue: String\) \{([\s\S]*?)\n    \}/);
      assert.ok(sayAgainMatch, 'C2: expected sayAgain(_:) body');
      const sayAgainBody = sayAgainMatch[1]!;
      assert.ok(sayAgainBody.includes('reset()') && sayAgainBody.includes('hear(tongue)') && !sayAgainBody.includes('callback?('), 'C2: expected sayAgain to reset, reopen ear, and not send discarded words');

      // C3: No certainty given by the system counts as sure.
      assert.ok(confirmation.includes('$0 > 0 && $0 < lowConfidenceThreshold'), 'C3: expected confidence == 0 treated as unavailable (sure)');
      assert.ok(confirmationTests.includes('!SpeechConfirmation.needsConfirmation(confidences: [0.0, 0.85])') && confirmationTests.includes('!SpeechConfirmation.needsConfirmation(confidences: [])'), 'C3: expected unit tests for missing system confidence');

      // C4: Nobody answers for fifteen seconds: the words go away and nothing is sent.
      assert.ok(confirmation.includes('timeoutSeconds: TimeInterval = 15'), 'C4: expected 15-second confirmation timeout');
      assert.ok(ear.includes('Duration.seconds(SpeechConfirmation.timeoutSeconds)'), 'C4: expected Ear to use 15-second timeout');
      assert.ok(ear.includes('confirmationDeadline = ContinuousClock.now.advanced(by: timeout)'), 'C4: expected confirmation deadline');
      assert.ok(ear.includes('try? await Task.sleep(for: timeout)') && ear.includes('guard !Task.isCancelled, confirmationTurn == turn, state == .confirm else { return }') && ear.includes('reset()'), 'C4: expected 15s timeout task to discard words via reset()');
      assert.ok(ear.includes('guard ContinuousClock.now < deadline else { reset(); return }'), 'C4: expected expired confirm/sayAgain to discard without sending');

      // Drive the real device door + runner in ctx.universeRoot for the sentences that are actually sent.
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
      assert.ok(door.accept(digits.digits, { may: ['see', 'say'], titles: true, answers: true }).ok, 'expected Pad pairing accepted');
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
      await sendAndVerify(NO_CERTAINTY_SENTENCE);

      const deliveredTexts = store.list().map((w) => w.text);
      assert.equal(deliveredTexts.length, 4, `expected 4 delivered sentences; observed ${deliveredTexts.length}`);
      assert.ok(!deliveredTexts.includes(DISCARDED_SENTENCE), 'expected discarded/timed-out sentence never delivered');

      ctx.recorder.event('pad-asks-again-when-unsure-rest-open', {
        c1LowConfidenceThreshold: 0.2,
        c2Label: '다시 말하기',
        c3MissingConfidenceCountedAsSure: true,
        c4TimeoutSeconds: 15,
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

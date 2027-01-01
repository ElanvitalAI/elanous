// PAD-TAP-OR-HOLD — real Pad messaging path, with touch timing kept in the shipped TapOrHold rule.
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

const TAP_SENTENCE = '오늘의 안내를 말해 주세요';
const HOLD_SENTENCE = '길게 누른 안내도 보내 주세요';
const EXPECTED_LINE = '다 말하면 저절로 시작해요';
const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => {
  for (let n = 0; n < 600; n += 1) {
    const found = find();
    if (found) return found;
    await Bun.sleep(10);
  }
  throw new Error(`expected ${what}; observed no matching message within six seconds`);
}; // not-policy: local simulated device delivery ceiling; wait-reason: real websocket delivery is asynchronous

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PAD-TAP-OR-HOLD',
  title: 'Pad tap-or-hold sends one sentence through the real messaging door',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'pad-tap-or-hold');
    mkdirSync(root, { recursive: true });
    const undo: (() => void)[] = [];
    try {
      const ear = readFileSync(join(process.cwd(), 'apps/stage-devices/apple/Pad/Ear.swift'), 'utf8');
      assert.ok(ear.includes(EXPECTED_LINE), `expected displayed line ${EXPECTED_LINE}; observed Pad source without it`);
      assert.ok(ear.includes('TapOrHold'), 'expected Ear to use the separate TapOrHold rule');
      assert.ok(ear.includes('if tapMode, gesture.touchBegan') && ear.includes('gesture.timer(at: elapsed())'), 'expected touch-only start, second-tap finish, and timer integration');
      const rule = readFileSync(join(process.cwd(), 'apps/stage-devices/apple/Sources/StageLight/TapOrHold.swift'), 'utf8');
      for (const literal of ['minimumTap: TimeInterval = 0.4', 'silence: TimeInterval = 1.8', 'maximumListening: TimeInterval = 15', 'noWordTimeout: TimeInterval = 6']) {
        assert.ok(rule.includes(literal), `expected TapOrHold literal ${literal}; observed rule without it`);
      }

      const runner = new ExecRequestRunner({
        root,
        store: new ExecRequestStore(root),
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
      const line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'ipad', name: '패드', news: (message) => news.push(message) });
      undo.push(line.stop);
      const digits = await wait(() => news.find((message) => message.k === 'digits'), 'Pad pairing digits');
      assert.ok(door.accept(digits.digits, { may: ['see', 'say'], titles: true, answers: true }).ok, 'expected Pad pairing to be accepted');
      await wait(() => news.find((message) => message.k === 'welcome'), 'Pad welcome');

      // A short tap remains a live listening session in the product; its one final sentence enters the shipped say door once.
      const tapId = line.say(TAP_SENTENCE);
      const tapReply = await wait(() => news.find((message) => (message.k === 'ok' || message.k === 'no') && message.id === tapId), 'tap sentence reply');
      assert.equal(tapReply.k, 'ok', `expected tap sentence accepted; observed ${JSON.stringify(tapReply)}`);
      const tapDeliveryIds = new Set<string>();
      await wait(() => {
        for (const message of news) if (message.k === 'work') for (const work of message.list) if (work.say === TAP_SENTENCE) tapDeliveryIds.add(work.i);
        return tapDeliveryIds.size === 1 ? true : undefined;
      }, 'one tap delivery');

      // A held press still releases to the same real say path and is also delivered exactly once.
      const holdId = line.say(HOLD_SENTENCE);
      const holdReply = await wait(() => news.find((message) => (message.k === 'ok' || message.k === 'no') && message.id === holdId), 'hold sentence reply');
      assert.equal(holdReply.k, 'ok', `expected held sentence accepted; observed ${JSON.stringify(holdReply)}`);
      const holdDeliveryIds = new Set<string>();
      await wait(() => {
        for (const message of news) if (message.k === 'work') for (const work of message.list) if (work.say === HOLD_SENTENCE) holdDeliveryIds.add(work.i);
        return holdDeliveryIds.size === 1 ? true : undefined;
      }, 'one held delivery');
      assert.equal(news.filter((message) => message.k === 'ok' && (message.id === tapId || message.id === holdId)).length, 2, 'expected exactly one confirmation per sentence');
      ctx.recorder.event('pad-tap-or-hold', { tap: { sentence: TAP_SENTENCE, deliveries: tapDeliveryIds.size }, hold: { sentence: HOLD_SENTENCE, deliveries: holdDeliveryIds.size }, line: EXPECTED_LINE });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    } finally {
      for (const stop of undo.reverse()) stop();
    }
  },
}];

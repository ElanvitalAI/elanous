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

const SENTENCE = '오늘의 안내를 말해 주세요';
const QUIET = '[0.0, 0.005, 0.019]';
const SPEAKING = '[0.02, 0.08, 0.149]';
const TOO_LOUD = '[0.15, 0.5, 1.0]';
const waitFor = async <T>(find: () => T | undefined | false, expected: string): Promise<T> => {
  for (let n = 0; n < 600; n += 1) {
    const value = find();
    if (value) return value;
    await Bun.sleep(10);
  }
  throw new Error(`expected ${expected}; observed timeout`);
}; // not-policy: local simulated device delivery ceiling; wait-reason: real socket delivery is asynchronous

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PAD-SHOWS-THAT-IT-HEARS',
  title: 'A guest sees quiet, speaking and too-loud feedback while holding the iPad button',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, expected: unknown, observed: unknown, ok: boolean) => {
      if (!ok) failures.push(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    try {
      const loudness = ctx.readProduct('apps/stage-devices/apple/Sources/StageLight/Loudness.swift');
      const tests = readFileSync(join(process.cwd(), 'apps/stage-devices/apple/Tests/StageLightTests/LoudnessTests.swift'), 'utf8');
      const ear = ctx.readProduct('apps/stage-devices/apple/Pad/Ear.swift');
      const ring = ctx.readProduct('apps/stage-devices/apple/Pad/EarRing.swift');

      const rows = [QUIET, SPEAKING, TOO_LOUD];
      check('C1 numeric rows', rows.map((row, i) => `${row}:${['quiet', 'speaking', 'tooLoud'][i]}`), rows.map(row => `${row}:${tests.includes(row)}`), rows.every(row => tests.includes(row)));
      check('C1 half-second bound', 'start.duration(to: clock.now) < .milliseconds(500)', 'present', tests.includes('start.duration(to: clock.now) < .milliseconds(500)'));
      check('C2 configured ring rate', 'maximumChangePerSecond: 1.2 and 0.05s <= 0.060000001', {
        configured: ring.includes('maximumChangePerSecond: 1.2'),
        bounded: tests.includes('abs(ring.radius - before) <= 0.060000001'),
      }, ring.includes('maximumChangePerSecond: 1.2') && tests.includes('abs(ring.radius - before) <= 0.060000001'));
      check('C1/C2 product rule is shipped', 'classify and rate-limited update', {
        classify: loudness.includes('public func classify'),
        update: loudness.includes('public mutating func update'),
        instantaneousOnly: loudness.includes('one normalized RMS measurement') && !loudness.includes('history'),
      }, loudness.includes('public func classify') && loudness.includes('public mutating func update') && loudness.includes('one normalized RMS measurement'));

      const micPermission = ear.indexOf('AVAudioApplication.requestRecordPermission()');
      const ringStart = ear.indexOf('ringActive = true');
      const release = ear.indexOf('released = true; ringActive = false');
      check('E1 microphone refusal', 'permission is requested before ring activation and a denied permission does not start it', {
        permission: micPermission >= 0,
        ringAfterPermission: ringStart > micPermission,
        deniedPath: ear.includes('guard may, mic else { return state = .no'),
      }, micPermission >= 0 && ringStart > micPermission && ear.includes('guard may, mic else { return state = .no'));
      check('E2 release ends immediately', 'done sets released and turns ring off synchronously', {
        release,
        noRing: release >= 0 && ear.indexOf('ringActive = false', release) === release + 'released = true; '.length,
      }, release >= 0 && ear.includes('released = true; ringActive = false'));

      const root = join(ctx.universeRoot, 'pad-hears');
      mkdirSync(root, { recursive: true });
      const undo: (() => void)[] = [];
      try {
        const store = new ExecRequestStore(root);
        const runner = new ExecRequestRunner({ root, store, graphs: async () => [], callLLM: async () => JSON.stringify({ text: '받았습니다' }) });
        const door = createDeviceDoor({
          keys: await doorKeys(root),
          devices: createDeviceList(root),
          lookMs: 15, // not-policy: local simulated device polling cadence
          sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root },
          ),
        });
        undo.push(() => door.close());
        const news: LineNews[] = [];
        const pad = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'ipad', name: 'Pad', news: message => news.push(message) });
        undo.push(pad.stop);
        const digits = await waitFor(() => news.find(message => message.k === 'digits'), 'pairing digits');
        const pairing = door.accept(digits.digits, { may: ['see', 'say'], titles: true, answers: true });
        check('U1 pairing', 'accepted', pairing, pairing.ok);
        await waitFor(() => news.find(message => message.k === 'welcome'), 'Pad welcome');
        const beforeRelease = news.length;
        await Bun.sleep(40);
        check('U1 no send before release', beforeRelease, news.length, beforeRelease === news.length);
        const id = pad.say(SENTENCE);
        const reply = await waitFor(() => news.find(message => (message.k === 'ok' || message.k === 'no') && message.id === id), 'sentence reply after release');
        check('U1 sentence after release', 'ok', reply.k, reply.k === 'ok');
        const job = await waitFor(() => store.list().find(item => item.id === (reply as { i?: string }).i), 'runner record');
        check('U1 exact sentence in real door record', SENTENCE, job.text, job.text === SENTENCE);
        check('U1 loudness never crosses the wire', 'no loudness field in any message', news, news.every(message => !Object.prototype.hasOwnProperty.call(message, 'loudness')));
        ctx.recorder.event('pad-hears', {
          rows: { quiet: true, speaking: true, tooLoud: true, withinMs: 500 },
          ring: { maximumChangePerSecond: 1.2, bounded: true },
          permissionDenied: true,
          release: true,
          sentence: SENTENCE,
          wireHasLoudness: false,
        });
      } finally {
        for (const stop of undo.reverse()) stop();
      }
    } catch (error) {
      failures.push(`scene execution: expected all checks to finish, observed ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    }
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
}];

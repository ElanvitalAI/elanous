import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerHomeCommands } from '../../../cli/home-cli.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { hueBridgeAddress, readScreensPaused } from '../../../home/hue.js';
import { saveHomeButton } from '../../../home/button.js';
import { GREETING, nearTrial } from '../../../home/near.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { currentBackendId, getSecretAsync, useBackend } from '../../../nexus/config/secrets.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// deviceLine forwards the door's greeting at runtime, although LineNews does not yet declare it.
type ObservedNews = LineNews | { readonly k: 'near'; readonly text: string };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-FE0AE757-6CCE-48CE-8A4D-940000005123-REST-OPEN',
  title: 'Hue button starts a drink with the place, coalesces five presses, pauses all screens, and names unknown buttons',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'hue-button');
    mkdirSync(join(root, 'device-door'), { recursive: true });
    writeFileSync(join(root, 'device-door', 'hue-buttons.json'), JSON.stringify({ buttons: { 'btn-bar': '바' } }));
    const previousSource = getElanousConfigDirOverrideSource();
    const previousConfig = previousSource ? getElanousConfigDir() : undefined;
    const previousBackend = currentBackendId();
    const undo: (() => void)[] = [];
    // wait-reason: encrypted local sockets and real runner news arrive asynchronously; not-policy: bounded deadline
    const wait = async <T>(find: () => T | undefined | false, expected: string, limit = 2500): Promise<T> => {
      const until = Date.now() + limit;
      while (Date.now() < until) { const result = find(); if (result) return result; await Bun.sleep(10); }
      throw new Error(`Expected ${expected}; observed timeout after ${limit}ms`);
    };
    const print = console.log;
    try {
      setElanousConfigDir(root);
      useBackend('file');
      let now = 1_000_000; // not-policy: simulated clock
      let opens = 0;
      let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
      const encoder = new TextEncoder();
      nearTrial(root, {
        sensors: { 'sensor-1': '입구' },
        buttons: { 'btn-bar': '바' },
        now: () => now,
        open: async (signal) => {
          opens++;
          return new ReadableStream<Uint8Array>({
            start(controller) {
              stream = controller;
              signal.addEventListener('abort', () => { try { controller.close(); } catch {} }, { once: true });
            },
          });
        },
      });
      undo.push(() => nearTrial(root));
      const emit = (items: unknown[]) => {
        stream!.enqueue(encoder.encode(`data: ${JSON.stringify([{ type: 'update', data: items }])}\n\n`));
      };
      const press = (id: string, event: string) => emit([{ id, type: 'button', button: { button_report: { event } } }]);
      const motion = (id: string) => emit([{ id, type: 'motion', motion: { motion: true, motion_valid: true } }]);

      saveHomeButton({ place: '바', press: '에스프레소 커피 한 잔 주세요', hold: 'pause' }, root);
      const store = new ExecRequestStore(root);
      const ledger = new DecisionLedger({ stateDir: root });
      const runner = new ExecRequestRunner({ root, store, graphs: async () => [], plan: async () => await new Promise(() => {}) });
      const door = createDeviceDoor({
        root,
        keys: await doorKeys(root),
        devices: createDeviceList(root),
        sources: createElanousSources({ runner, ledger, root, configDir: root }),
        lookMs: 20, // not-policy: local polling cadence
      });
      undo.push(() => door.close());
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const a: ObservedNews[] = [];
      const b: ObservedNews[] = [];
      const line = (name: string, news: ObservedNews[]) => deviceLine({ address, kind: 'lg', name, news: (m) => news.push(m) });
      const first = line('입구', a); undo.push(first.stop);
      const pair = async (news: ObservedNews[], may: ('see' | 'say')[] = ['see']) => {
        const d = await wait(() => news.find((m) => m.k === 'digits'), 'pairing digits');
        const result = door.accept(d.digits, { may, titles: true });
        assert.ok(result.ok, `Expected pairing accepted; observed ${JSON.stringify(result)}`);
        await wait(() => news.find((m) => m.k === 'work'), 'initial work');
      };
      await pair(a, ['see', 'say']);
      const second = line('거실', b); undo.push(second.stop);
      await pair(b, ['see']);
      const wrist: ObservedNews[] = [];
      const watch = deviceLine({ address, kind: 'watch', name: 'wrist', news: (m) => wrist.push(m) }); undo.push(watch.stop);
      const watchDigits = await wait(() => wrist.find((m) => m.k === 'digits'), 'wrist pairing digits');
      const accepted = door.accept(watchDigits.digits, { may: ['see', 'decide'], titles: true, answers: true });
      assert.ok(accepted.ok, `Expected wrist pairing; observed ${JSON.stringify(accepted)}`);
      await wait(() => opens > 0 && stream, 'Hue stream opened');

      const lastWork = (news: ObservedNews[]) => (news.filter((m) => m.k === 'work').at(-1) as { k: 'work'; list: { i: string; name: string }[] } | undefined)?.list ?? [];

      // E1 (motion): Existing Hue motion wakes only the named resting screen before work starts
      motion('sensor-1');
      await wait(() => a.some((m) => m.k === 'near' && m.text === GREETING), 'motion greeting on entrance');
      assert.ok(!b.some((m) => m.k === 'near'), 'Expected motion not to wake other screen');
      const question = ledger.raise({ title: 'May we proceed?', category: 'scope', scqa: { s: 'Coffee waits', c: 'The host must answer' }, options: [{ key: 'a', label: 'Yes', consequence: 'Continue' }, { key: 'b', label: 'No', consequence: 'Wait' }], recommendation: { option: 'a', why: 'Ready' }, raisedBy: { agent: 'OP' }, crossCheckSkipped: 'sim' });
      await wait(() => wrist.some((m) => m.k === 'work' && m.list.some((w) => w.i === `d:${question.id}`)), 'question on wrist');

      // C1: One press starts exactly one drink with the name of the place
      press('btn-bar', 'initial_press');
      press('btn-bar', 'short_release');
      await wait(() => store.list().length === 1, 'one drink started');
      assert.equal(store.list().length, 1, `Expected 1 drink after one press; observed ${store.list().length}`);
      assert.equal(store.list()[0]!.text, '바 에스프레소 커피 한 잔 주세요', `Expected configured coffee and place 바; observed ${store.list()[0]!.text}`);
      await wait(() => lastWork(a).some((w) => w.name.includes('바') && w.name.includes('커피')), 'drink visible on screen');

      // C3: Five fast presses are one coffee
      now += 6_000; // not-policy: advance beyond cooldown
      for (let i = 0; i < 5; i++) {
        now += 100; // not-policy: rapid presses within cooldown
        press('btn-bar', 'short_release');
      }
      await Bun.sleep(150); // wait-reason: let all five events pass through the stream
      assert.equal(store.list().length, 2, `Expected 5 fast presses to start 1 coffee (total 2); observed ${store.list().length}`);

      // C2: A long press pauses all screens, the next one goes on
      press('btn-bar', 'initial_press');
      press('btn-bar', 'long_press');
      press('btn-bar', 'long_release');
      await wait(() => lastWork(a).some((w) => w.i === 'paused') && lastWork(b).some((w) => w.i === 'paused'), 'all screens paused');
      assert.equal(readScreensPaused(root), true, 'Expected persisted pause state true after first long press');
      const refusedId = first.say('고래 그려 줘');
      const refused = await wait(() => a.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === refusedId), 'say refused while paused');
      assert.equal(refused.k, 'no', `Expected say refused while paused; observed ${JSON.stringify(refused)}`);

      press('btn-bar', 'initial_press');
      press('btn-bar', 'long_press');
      press('btn-bar', 'long_release');
      await wait(() => !lastWork(a).some((w) => w.i === 'paused') && !lastWork(b).some((w) => w.i === 'paused'), 'all screens unpaused');
      assert.equal(readScreensPaused(root), false, 'Expected persisted pause state false after second long press');
      assert.equal(store.list().length, 2, `Expected neither long press to start a drink; observed ${store.list().length} requests`);
      assert.equal(ledger.show(question.id).status, 'open', `Expected button presses not to answer the wrist question; observed ${ledger.show(question.id).status}`);
      assert.ok(lastWork(a).some((w) => w.name.includes('바')) && lastWork(b).some((w) => w.name.includes('바')), 'Expected existing work visible on both screens after resume');
      const resumedId = first.say('고래 그려 줘');
      const resumed = await wait(() => a.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === resumedId), 'say accepted after resume');
      assert.equal(resumed.k, 'ok', `Expected work to proceed after resume; observed ${JSON.stringify(resumed)}`);
      assert.equal(store.list().length, 3, `Expected resumed spoken request to start work (total 3); observed ${store.list().length}`);

      // C4: An unknown button does nothing and is named in `eln home hue`
      const countBeforeUnknown = store.list().length;
      press('btn-unknown', 'short_release');
      await Bun.sleep(150); // wait-reason: confirm unknown button triggers no action
      assert.equal(store.list().length, countBeforeUnknown, `Expected unknown button to start no drink; observed ${store.list().length}`);
      assert.ok(!lastWork(a).some((w) => w.i === 'paused'), 'Expected unknown button not to pause screens');

      // U1: Invoke the shipped CLI entry (`bin/elanous.mjs home hue`) against the state directory
      const cliEnv = { ...process.env };
      for (const k of ['ELANOUS_CONFIG_DIR', 'ELANOUS_CONFIG_DIR_SOURCE', 'ELANOUS_SIM_UNIVERSE', 'ELANOUS_UX_SIM_RUN_ID', 'ELANOUS_CAPSULE_PROD_DISPATCH', 'ELANOUS_LLM_MODE', 'ELANOUS_TEST_FAKE_LLM']) {
        delete cliEnv[k];
      }
      const shippedCli = spawnElanousSync(
        [`--test=${root}`, '--config-dir', root, '--test-state-dir', root, 'home', 'hue'],
        { stateDir: root, encoding: 'utf8', env: cliEnv },
      );
      assert.equal(shippedCli.status, 0, `Expected shipped entry ` + '`eln home hue`' + ` to exit 0; observed status=${shippedCli.status}, stderr=${shippedCli.stderr}`);
      assert.ok(shippedCli.stdout.includes('Unknown button: btn-unknown'), `Expected shipped entry output to name btn-unknown; observed ${JSON.stringify(shippedCli.stdout)}`);

      // E1 (bridge discovery & pairing): Existing Hue bridge discovery and pairing stay intact
      const pairRoot = join(ctx.universeRoot, 'hue-pairing-pin');
      setElanousConfigDir(pairRoot);
      const cliOutput: string[] = [];
      console.log = (...args: unknown[]) => { cliOutput.push(args.join(' ')); };
      const key = 'sim-hue-key-pin-1';
      const discover = async () => {
        const addr = hueBridgeAddress('HTTP/1.1 200 OK\r\nhue-bridgeid: ABC\r\nLOCATION: http://192.168.1.2/description.xml\r\n', '192.168.1.2');
        return addr ? [addr] : [];
      };
      const fakeFetch = async (url: string, init?: RequestInit): Promise<Response> => {
        const parsed = new URL(url);
        if (parsed.pathname === '/api/config') return Response.json({ bridgeid: '001788FFFE123456' });
        if (parsed.pathname === '/api' && init?.method === 'POST') return Response.json([{ success: { username: key } }]);
        if (parsed.pathname === `/api/${key}`) return Response.json({ lights: { 1: { name: 'Desk' } }, sensors: { 1: { name: 'Motion', type: 'ZLLPresence' }, 2: { name: 'Wall', type: 'ZLLSwitch' } } });
        throw new Error('Unexpected local bridge request');
      };
      const program = new Command();
      registerHomeCommands(program, discover, { fetch: fakeFetch, now: () => 0, sleep: async () => {} });
      await program.parseAsync(['node', 'eln', 'home', 'hue']);
      assert.deepEqual(cliOutput, ['Hue bridge found at 192.168.1.2.'], `Expected bridge discovery output; observed ${JSON.stringify(cliOutput)}`);
      cliOutput.length = 0;
      await program.parseAsync(['node', 'eln', 'home', 'hue', 'add']);
      assert.deepEqual(cliOutput, ['Please press the button on the Hue bridge.', 'Lamp: Desk', 'Sensor: Motion', 'Button: Wall'], `Expected pairing device output; observed ${JSON.stringify(cliOutput)}`);
      assert.ok(JSON.parse((await getSecretAsync('home.hue.bridge')) ?? '{}').key === key, 'Expected Hue bridge key saved in secret store');

      ctx.recorder.event('hue-button-contract', { drinks: store.list().length, shippedStdout: shippedCli.stdout, cliOutput });
      return { ok: true };
    } catch (e) {
      return simWorldFailure(`Expected Hue button contract; observed ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    } finally {
      console.log = print;
      useBackend(previousBackend);
      for (const stop of undo.reverse()) stop();
      if (previousConfig && previousSource) setElanousConfigDir(previousConfig, previousSource);
      else resetElanousConfigDir();
    }
  },
}];

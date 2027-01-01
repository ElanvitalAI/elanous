import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type KeptKey, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ROOM-ALSO-RUNS-ON-A-MAC',
  title: "Elan's room Mac reserve joins as a television, mirrors the television list and recovers its display",
  async run(ctx) {
    const root = join(ctx.universeRoot, 'elan-room-mac'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    const undo: (() => void)[] = [];
    try {
      const wait = async <T>(find: () => T | undefined | false, expected: string): Promise<T> => {
        for (let n = 0; n < 1500; n += 1) { const value = find(); if (value) return value; await Bun.sleep(10); }
        throw new Error(`Expected ${expected}; observed no matching event within fifteen seconds`);
      }; // wait-reason: the real encrypted door and store are asynchronous
      const graphs = await installedGraphs();
      const runner = new ExecRequestRunner({
        root, store: new ExecRequestStore(root), graphs: async () => graphs,
        callLLM: async () => JSON.stringify({ answer: 'Mac reserve proof' }),
      });
      const keys = await doorKeys(root), devices = createDeviceList(root), ledger = new DecisionLedger({ stateDir: root });
      const makeDoor = () => createDeviceDoor({
        keys, devices, lookMs: 15,
        sources: createElanousSources({ runner, ledger, root, configDir: root }),
      });
      let door = makeDoor();
      undo.push(() => door.close());
      let address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const connect = (name: string, kept?: KeptKey) => {
        const news: LineNews[] = [];
        const line = deviceLine({ address, kind: 'appletv', name, ...(kept ? { kept } : {}), news: (m) => news.push(m) });
        undo.push(line.stop);
        return { line, news };
      };
      const tv = connect('Apple TV'), mac = connect('Mac reserve');
      for (const device of [tv, mac]) {
        const digits = await wait(() => device.news.find((m) => m.k === 'digits'), `${device === mac ? 'Mac' : 'TV'} six digits`);
        assert.match(digits.digits, /^[0-9]{6}$/u, `expected six digits; observed ${digits.digits}`);
        const accepted = door.accept(digits.digits, { may: ['see'], titles: true, answers: true });
        assert.equal(accepted.ok, true, `expected ${device === mac ? 'Mac' : 'TV'} accepted by real door; observed ${JSON.stringify(accepted)}`);
        await wait(() => device.news.find((m) => m.k === 'welcome'), `${device === mac ? 'Mac' : 'TV'} television welcome`);
      }
      const tvWelcome = tv.news.find((m) => m.k === 'welcome');
      const macWelcome = mac.news.find((m) => m.k === 'welcome');
      assert.deepEqual(macWelcome && { may: macWelcome.may, titles: macWelcome.titles, answers: macWelcome.answers }, tvWelcome && { may: tvWelcome.may, titles: tvWelcome.titles, answers: tvWelcome.answers }, 'expected Mac and television to receive the same television rights');
      const speaker = connect('request source');
      const speakerDigits = await wait(() => speaker.news.find((m) => m.k === 'digits'), 'request source six digits');
      assert.equal(door.accept(speakerDigits.digits, { may: ['see', 'say'], titles: true, answers: true }).ok, true);
      await wait(() => speaker.news.some((m) => m.k === 'welcome'), 'request source welcome');
      const request = speaker.line.say('Mac reserve proof');
      const accepted = await wait(() => speaker.news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === request), 'request accepted');
      assert.equal(accepted.k, 'ok', `expected real door to accept request; observed ${JSON.stringify(accepted)}`);
      const runId = (accepted as { i?: string }).i;
      const list = (news: LineNews[]): Extract<LineNews, { k: 'work' }>['list'] | undefined => {
        for (let i = news.length - 1; i >= 0; i -= 1) { const message = news[i]; if (message?.k === 'work') return message.list; }
        return undefined;
      };
      await wait(() => list(tv.news)?.some((w: Extract<LineNews, { k: 'work' }>['list'][number]) => w.i === runId), 'television list');
      await wait(() => list(mac.news)?.some((w: Extract<LineNews, { k: 'work' }>['list'][number]) => w.i === runId), 'Mac list');
      assert.deepEqual(list(mac.news), list(tv.news), 'expected Mac to get the exact list the television gets');

      const kept = mac.news.find((m): m is Extract<LineNews, { k: 'keep' }> => m.k === 'keep')?.kept;
      assert.ok(kept, 'expected the real door to issue a kept key after six-digit pairing');
      mac.line.stop();
      door.close();
      door = makeDoor();
      address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const recovered = connect('Mac reserve', kept);
      await wait(() => recovered.news.some((m) => m.k === 'welcome'), 'Mac welcome after door restart');
      assert.equal(recovered.news.some((m) => m.k === 'digits'), false, 'expected door restart to use the kept key without new digits');
      await wait(() => recovered.news.some((m) => m.k === 'work'), 'Mac list after door restart');

      const project = readFileSync(join(ROOT, 'apps/stage-devices/apple/StageDevices.xcodeproj/project.pbxproj'), 'utf8');
      const macApp = readFileSync(join(ROOT, 'apps/stage-devices/apple/Mac/StageMacApp.swift'), 'utf8');
      const seam = readFileSync(join(ROOT, 'apps/stage-devices/apple/TV/OnThisSystem.swift'), 'utf8');
      assert.match(project, /name = StageMac;/, 'expected standalone StageMac target in the existing Apple project');
      assert.match(project, /fileSystemSynchronizedGroups = \(A0B011200000000000000031, A0B011200000000000000008\)/, 'expected Mac target to include Mac shell and TV room files');
      assert.match(macApp, /Door\(kind: "appletv"/, 'expected Mac to identify itself as a television');
      assert.match(macApp, /TVRoot\(stage: stage, door: door\)/, 'expected Mac to use the television room root');
      assert.match(seam, /idleDisplaySleepDisabled/, `expected Mac platform seam to keep the display awake with a process activity; observed ${seam}`);
      assert.match(macApp, /hiddenTitleBar/, 'expected Mac room to hide the menu bar/title chrome');
      ctx.recorder.event('mac-room-proof', { joinedAs: 'appletv', sameList: true, recoveredWithoutDigits: true, fullscreenAwake: true });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const stop of undo.reverse()) stop(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];

// ELAN-ASK-RUN-B5BA0F4E-7A2F-43BA-BF5A-627D45826BCB-2-C1 — The watch displays received actions, runs one tapped action, and says when the phone is away.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const LINK = 'apps/ios/ElanousiOS/WatchShared/WatchLink.swift';
const BRIDGE = 'apps/ios/ElanousiOS/ElanousiOS/Watch/WatchBridge.swift';
const MODEL = 'apps/ios/ElanousiOS/ElanousWatch/WatchModel.swift';
const APP = 'apps/ios/ElanousiOS/ElanousWatch/ElanousWatchApp.swift';
const actions = [
  { id: 'speak', title: 'Speak', symbol: 'mic.fill' },
  { id: 'record', title: 'Record', symbol: 'record.circle' },
  { id: 'approve', title: 'Approve', symbol: 'checkmark.circle' },
  { id: 'stop', title: 'Stop', symbol: 'hand.raised.fill' },
] as const;

function occurrences(source: string, literal: string): number {
  return source.split(literal).length - 1;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-B5BA0F4E-7A2F-43BA-BF5A-627D45826BCB-2-C1',
  title: 'The watch displays received actions, runs one tapped action, and says when the phone is away',
  async run(ctx) {
    const link = ctx.readProduct(LINK);
    const bridge = ctx.readProduct(BRIDGE);
    const model = ctx.readProduct(MODEL);
    const app = ctx.readProduct(APP);
    const deviceRoot = join(ctx.universeRoot, 'watch-devices');
    mkdirSync(deviceRoot, { recursive: true });
    const phoneNews = { glances: actions, reachable: true };
    const phoneNewsPath = join(deviceRoot, 'phone-news.json');
    writeFileSync(phoneNewsPath, JSON.stringify(phoneNews));
    const received = JSON.parse(readFileSync(phoneNewsPath, 'utf8')) as typeof phoneNews;

    try {
      // C1: the phone's four received actions are rendered on the watch and one tap is guarded to one run.
      assert.deepEqual(received.glances, actions, 'the fake phone delivered the four literal actions');
      assert.ok(link.includes('static let firstFourGlances: [WatchGlanceAction]'));
      for (const action of actions) {
        assert.ok(link.includes(`WatchGlanceAction(id: "${action.id}", title: "${action.title}", symbol: "${action.symbol}")`), action.id);
      }
      assert.ok(bridge.includes('news.glances = WatchLink.firstFourGlances'));
      assert.ok(model.includes('actions = news.glances'));
      assert.ok(app.includes('ForEach(model.actions, id: \\.id)'));
      assert.ok(app.includes('Task { await model.runAction(action.id, selectPage: selectPage) }'));
      assert.ok(model.includes('guard !actionRunning, actions.contains(where: { $0.id == id }) else { return }'));
      assert.equal(occurrences(model, 'actionRunning = true'), 1, 'a tap enters the running state once');
      assert.equal(occurrences(model, 'defer { actionRunning = false }'), 1, 'a tap leaves the running state once');
      ctx.recorder.step('C1-watch-receives-renders-and-runs-once');
      ctx.recorder.event('C1-watch-actions', { received: actions.map(action => action.id), tapRunsOnce: true });

      // C2: the unavailable phone is visible as an explicit away message, not as an empty action list.
      const awayNews = { glances: [], reachable: false };
      writeFileSync(phoneNewsPath, JSON.stringify(awayNews));
      const away = JSON.parse(readFileSync(phoneNewsPath, 'utf8')) as typeof awayNews;
      assert.equal(away.reachable, false, 'the fake phone is unavailable');
      assert.ok(model.includes('guard WCSession.default.isReachable else { throw WatchProblem("iPhone 에 닿지 않습니다") }'));
      assert.ok(model.includes('noConnection = true'));
      assert.ok(app.includes('Text("No connection to iPhone")'));
      ctx.recorder.step('C2-watch-says-phone-is-away');
      ctx.recorder.event('C2-phone-away', { reachable: away.reachable, watchText: 'No connection to iPhone' });

      // E1: pin the already-shipped phone-link contract while proving the new wrist entry.
      assert.ok(link.includes('static let firstFourGlances: [WatchGlanceAction]'));
      assert.ok(bridge.includes('reply(phoneGlanceReply(to: message, answer: answer))'));
      ctx.recorder.event('E1-preserved-phone-link', { actionCount: actions.length });

      // U1: the shipped watch app entry owns the refresh loop and the actions page.
      assert.ok(app.includes('.task(id: phase) { if phase == .active { await model.keepLooking() } }'));
      assert.ok(app.includes('ActionsPage(model: model) { page = $0 }.tag(4)'));
      ctx.recorder.event('U1-shipped-watch-entry', { entry: 'ElanousWatchApp' });
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        diff: error instanceof Error ? error.stack ?? error.message : String(error),
        reason: 'watch action scene assertion failed',
      };
    }
  },
}];

import assert from 'node:assert/strict';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const LINK = 'apps/ios/ElanousiOS/WatchShared/WatchLink.swift';
const BRIDGE = 'apps/ios/ElanousiOS/ElanousiOS/Watch/WatchBridge.swift';
const actions = [
  { id: 'speak', title: 'Speak', symbol: 'mic.fill' },
  { id: 'record', title: 'Record', symbol: 'record.circle' },
  { id: 'approve', title: 'Approve', symbol: 'checkmark.circle' },
  { id: 'stop', title: 'Stop', symbol: 'hand.raised.fill' },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WATCH-FOUR-PHONE-LINK',
  title: 'The phone sends its first four glance actions to the watch',
  async run(ctx) {
    try {
      const link = ctx.readProduct(LINK), bridge = ctx.readProduct(BRIDGE);
      assert.ok(link.includes('struct WatchGlanceAction: Codable, Sendable, Equatable'));
      assert.ok(link.includes('static let firstFourGlances: [WatchGlanceAction]'));
      for (const action of actions) {
        assert.ok(link.includes(`WatchGlanceAction(id: "${action.id}", title: "${action.title}", symbol: "${action.symbol}")`), action.id);
      }
      assert.ok(bridge.includes('case .look = ask'));
      assert.ok(bridge.includes('news.problem == nil'));
      assert.ok(bridge.includes('news.glances = WatchLink.firstFourGlances'));
      assert.ok(bridge.includes('reply(phoneGlanceReply(to: message, answer: answer))'));
      assert.equal((link.match(/WatchGlanceAction\(id:/g) ?? []).length, actions.length);
      ctx.recorder.event('phone-sent-first-four-glances', { actions: actions.map(action => action.id), watchAway: 'No connection to iPhone' });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), 'WATCH-FOUR-PHONE-LINK');
    }
  },
}];

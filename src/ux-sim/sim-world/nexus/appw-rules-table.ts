import { deepStrictEqual, strictEqual, ok } from 'node:assert';
import { loadAppRules } from '../../../app-rules/load.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import type { AppDecision } from '../../../app-rules/decide.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-RULES-TABLE',
  title: 'App decisions are local and cite validated reasons',
  async run() {
    try {
      const rules = loadAppRules();
      const bookingRule = rules.find(rule => rule.id === 'form-records');
      deepStrictEqual([bookingRule?.id, bookingRule?.card, bookingRule?.why], [
        'form-records', 'system-design-baseline-01',
        { ko: '네이티브 서비스 하나가 파일에 기록을 저장합니다.', en: 'A native service with one file stores the records.' },
      ]);
      const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
      const opts = { state, registry: new TabRegistry(state), eventBus: new NexusEventBus(), metaApi: { noAuth: true } };
      const send = async (answers: object): Promise<AppDecision> => {
        const response = await routeRequest(new Request('http://localhost/v1/app-build/decision', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(answers) }), opts, {} as never, null, createDevProxyRuntimeRef());
        strictEqual(response?.status, 200, `expected decision HTTP 200, observed ${response?.status}`);
        return await response!.json() as AppDecision;
      };
      const booking = { audience: 'link', storage: 'records', money: 'no', availability: 'while-on' };
      const result = await send(booking);
      deepStrictEqual(result, await send(booking));
      deepStrictEqual([result.form, result.sign_in, result.database, result.step, result.queue, result.cache], ['service-file', 'link', 'file', 'a', false, false]);
      deepStrictEqual(result.rule_ids, ['signin-link', 'database-file', 'form-records', 'step-native']);
      ok(result.leave_when.includes('More than one computer must write, or the app must be open while the computer is off.'), `expected booking departure condition; observed ${JSON.stringify(result.leave_when)}`);
      deepStrictEqual([result.place, result.always_on], ['own-computer', false]);
      deepStrictEqual(result.rules, rules.filter(rule => result.rule_ids.includes(rule.id)).map(({ id, why, card }) => ({ id, why, card })));
      const large = await send({ audience: 'public', storage: 'personal', money: 'yes', availability: 'always', crowd: 'burst' });
      deepStrictEqual([large.form, large.sign_in, large.database, large.step], ['service-worker', 'members', 'file', 'c']);
      deepStrictEqual(large.rule_ids, ['signin-public-private', 'database-file', 'form-payment', 'step-always']);
      deepStrictEqual([large.place, large.always_on], ['joined-computer', true]);
      const unknown = await send({});
      deepStrictEqual([unknown.form, unknown.step, unknown.notice], ['one-page', 'a', 'No rule decided this.']);
      for (const rule of rules) {
        strictEqual(typeof rule.why.ko, 'string', `${rule.id}: expected Korean reason string, observed ${typeof rule.why.ko}`);
        strictEqual(typeof rule.why.en, 'string', `${rule.id}: expected English reason string, observed ${typeof rule.why.en}`);
        ok(rule.card.length > 0, `${rule.id}: expected card id, observed ${JSON.stringify(rule.card)}`);
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    }
  },
}];

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import type { GraphRunState } from '../../../graph-runner/runner.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as landedScenarios } from './WATCH-ELANOUS-VOICE-COMMAND.js';

const graphId = 'watch-voice-routing';
const stepId = 'watch-voice-result';
const productFailure = 'PRODUCT: watchOS complication KPI is absent';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-WATCH-ELANOUS-VOICE-COMMAND',
  title: 'The shipped watch handoff is measured without hiding its missing complication',
  async run(ctx) {
    const landed = await landedScenarios[0]!.run(ctx);
    if (!landed.ok) return landed;

    const root = join(ctx.universeRoot, 'watch-promise');
    mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource();
    const oldConfig = oldSource ? getElanousConfigDir() : undefined;
    const oldVoice = process.env.ELANOUS_WATCH_MADE_VOICE;
    setElanousConfigDir(root);
    _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    try {
      const voicePath = join(root, 'watch-voice.txt');
      writeFileSync(voicePath, '현재 상태를 COO로 보내고 결과를 알려줘', 'utf8');
      process.env.ELANOUS_WATCH_MADE_VOICE = voicePath;
      const voice = readFileSync(process.env.ELANOUS_WATCH_MADE_VOICE, 'utf8');
      assert.ok(voice.length > 0, 'ELANOUS_WATCH_MADE_VOICE must supply the spoken command');

      const modelAnswer = `COO 결과: ${voice}`;
      const store = new ExecRequestStore(root);
      const runner = new ExecRequestRunner({
        store,
        root,
        graphs: async () => [{ id: graphId, title: 'Watch voice routing', description: '', path: join(root, 'watch-voice.yaml') }],
        plan: async () => [{ seat: 'COO', title: 'Watch voice routing', graphId, inputs: { voice } }],
        run: (async (_path: string, opts: { runId: string; deps: { root: string; callLLM?: (prompt: string) => Promise<string> } }) => {
          assert.equal(typeof opts.deps.callLLM, 'function', 'the shipped graph runner must receive the model seam');
          const output = await opts.deps.callLLM!(`route this watch command through COO: ${voice}`);
          const dir = join(opts.deps.root, 'graph-runs', graphId);
          mkdirSync(dir, { recursive: true });
          const state: GraphRunState = {
            graphId,
            runId: opts.runId,
            status: 'done',
            path: [stepId],
            executed: 1,
            dryRun: false,
            statePath: join(dir, `${opts.runId}.json`),
            nodes: [{ nodeId: stepId, ok: true, exit: 0, executed: true, output: JSON.stringify({ summary: output, title: 'COO result' }) }],
          };
          writeFileSync(state.statePath, JSON.stringify(state));
          return state;
        }) as typeof import('../../../graph-runner/runner.js').runGraph,
        callLLM: async prompt => `${modelAnswer} · ${prompt.includes(voice) ? 'voice-routed' : 'voice-missing'}`,
      });

      const ledger = new DecisionLedger({ stateDir: root });
      const bus = new NexusEventBus();
      const state = createNexusState({ nexusVersion: 'sim', phase: 'test' });
      state.bus = bus;
      const options = { state, registry: new TabRegistry(state), eventBus: bus, metaApi: { bearerToken: 'watch-token', noAuth: false }, execRequests: runner, decisions: { ledger } };
      const call = async (path: string, method = 'GET', body?: unknown, token = 'watch-token') => {
        const response = await routeRequest(new Request(`http://localhost${path}`, {
          method,
          headers: { 'sec-fetch-site': 'cross-site', ...(token ? { authorization: `Bearer ${token}` } : {}) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }), options, { requestIP: () => ({ address: '203.0.113.2' }) } as never, null, createDevProxyRuntimeRef());
        assert.ok(response);
        return response;
      };

      for (const token of ['', 'wrong-token']) {
        assert.equal((await call('/v1/exec-requests', 'POST', { text: voice }, token)).status, 401, `unauthorized watch POST for ${JSON.stringify(token)}`);
        assert.equal((await call('/v1/exec-requests', 'GET', undefined, token)).status, 401, `unauthorized watch GET for ${JSON.stringify(token)}`);
      }
      assert.equal(store.list().length, 0, 'unauthorized watch input must not create work');
      const accepted = await call('/v1/exec-requests', 'POST', { text: voice });
      assert.equal(accepted.status, 202, 'watch voice must be accepted by Nexus');
      const { id } = await accepted.json() as { id: string };
      for (let i = 0; i < 200 && store.get(id)?.status !== 'done'; i++) await Bun.sleep(5);
      const items = await (await call('/v1/exec-requests')).json() as { items: Array<{ id: string; text: string; status: string; seats: Array<{ status: string }> }> };
      assert.equal(items.items[0]?.id, id, 'Nexus list must return the accepted watch request');
      assert.equal(items.items[0]?.text, voice, 'Nexus must preserve the ELANOUS_WATCH_MADE_VOICE text');
      assert.equal(items.items[0]?.status, 'done', 'Nexus must complete the routed watch request');
      assert.deepEqual(items.items[0]?.seats.map(seat => seat.status), ['done']);
      const detail = await call(`/v1/exec-requests/${id}`);
      const result = await detail.json() as { summary: string; results: Array<{ title: string }> };
      assert.equal(result.summary, `${modelAnswer} · voice-routed`, 'result must come from the model seam after routeRequest');
      assert.equal(result.results[0]?.title, 'Watch voice routing', 'result must be returned by the COO graph seat');

      const yes = ledger.raise({ title: 'Watch YES card', category: 'scope', scqa: { s: 'The watch routed a result.', c: 'The owner must accept or hold it.' }, options: [{ key: 'y', label: 'YES', consequence: 'accept the routed result' }, { key: 'n', label: 'NO', consequence: 'hold the routed result' }], recommendation: { option: 'y', why: 'watch simulator input' }, raisedBy: { agent: 'watch-simulator', track: 'UX' } });
      const no = ledger.raise({ title: 'Watch NO card', category: 'scope', scqa: { s: 'The watch routed a result.', c: 'The owner must reject or keep it.' }, options: [{ key: 'y', label: 'YES', consequence: 'reject the routed result' }, { key: 'n', label: 'NO', consequence: 'keep the routed result' }], recommendation: { option: 'n', why: 'watch simulator input' }, raisedBy: { agent: 'watch-simulator', track: 'UX' } });
      for (const [card, choice, label] of [[yes, 'y', 'YES'], [no, 'n', 'NO']] as const) {
        const answered = await call(`/v1/decisions/${card.id}/decide`, 'POST', { choice });
        assert.equal(answered.status, 200, `${label} card answer must use the Nexus decision route`);
        assert.equal((await answered.json() as { choice: string }).choice, choice, `${label} card response must preserve its choice`);
        assert.equal(ledger.show(card.id).status, 'decided', `${label} card must be recorded in the ledger`);
        assert.equal(ledger.show(card.id).choice, choice, `${label} card ledger choice must be recorded`);
      }

      const repo = resolve(import.meta.dir, '../../../..');
      const watchModel = ctx.readProduct('apps/ios/ElanousiOS/ElanousWatch/WatchModel.swift');
      const watchLink = ctx.readProduct('apps/ios/ElanousiOS/WatchShared/WatchLink.swift');
      const watchDesk = ctx.readProduct('apps/ios/ElanousiOS/ElanousiOS/Watch/WatchDesk.swift');
      assert.match(watchModel, /phone\.ask\(\.answer/);
      assert.match(watchModel, /play\(answer == \.yes \? \.success : \.click\)/);
      assert.match(watchModel, /noConnection = true/);
      assert.match(watchLink, /case say/);
      assert.match(watchDesk, /hq\.say/);
      assert.match(watchDesk, /hq\.answer/);
      assert.ok(existsSync(join(repo, 'apps/ios/ElanousiOS/ElanousWatch/ElanousWatchApp.swift')));
      const app = ctx.readProduct('apps/ios/ElanousiOS/ElanousWatch/ElanousWatchApp.swift');
      assert.doesNotMatch(app, /CLKComplication|WidgetBundle|Complication/);
      ctx.recorder.event('watch-promise', {
        voice: 'ELANOUS_WATCH_MADE_VOICE',
        routed: result.summary,
        yes: ledger.show(yes.id).choice,
        no: ledger.show(no.id).choice,
        haptics: 'WatchModel.play(YES success / NO click)',
        hitl: 'WatchModel.noConnection',
        complication: 'missing',
      });
      return simWorldFailure(
        `${productFailure}; expected: 착지/h, GREEN, 열린 PR, 국면; observed: no CLKComplication/Widget implementation in ElanousWatch`,
        productFailure,
      );
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), productFailure);
    } finally {
      if (oldVoice === undefined) delete process.env.ELANOUS_WATCH_MADE_VOICE;
      else process.env.ELANOUS_WATCH_MADE_VOICE = oldVoice;
      _setPushSubsPathForTest(null);
      if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir();
    }
  },
}];

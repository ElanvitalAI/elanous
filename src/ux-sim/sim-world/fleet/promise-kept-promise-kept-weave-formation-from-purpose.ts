import assert from 'node:assert/strict';
import { parse, stringify } from 'yaml';
import { authorGraph } from '../../../graph-v2/author/author.js';
import { previewWeaveLive } from '../../../graph-v2/author/live-preview.js';
import { handleGraphsV2 } from '../../../nexus/api/graphs-v2-api.js';
import { handleWeavePlay } from '../../../nexus/api/weave-play-api.js';
import type { SimWorldScenario } from '../types.js';

const doc = (id: string, purpose: string, nodesYaml: string, edgesYaml: string): string => `apiVersion: elanous.dev/graph/v2
graph:
  id: ${id}
  version: 1.0.0
  layer: flow
  purpose: '${purpose}'
loop:
  root: workflow
  stage: live
  trigger:
    events: [chat.message.link]
entry: start
nodes:
${nodesYaml}
  - { id: done, type: gate }
  - { id: failed, type: gate }
edges:
${edgesYaml}
terminal: [done, failed]
`;

const SIX_PURPOSES = [
  {
    name: 'solo-summarize',
    request: 'Summarize a document',
    formation: 'solo',
    elans: 1,
    yaml: doc(
      'pk-solo-summarize',
      'solo because one Elan can summarize a document',
      `  - { id: start, type: agent, account: llm-main, costUsd: 0.01, why: 'summary failed' }`,
      `  - { from: start, on: outcome, map: { ok: done, fail: failed } }`,
    ),
  },
  {
    name: 'solo-classify',
    request: 'Classify an incoming support ticket',
    formation: 'solo',
    elans: 1,
    yaml: doc(
      'pk-solo-classify',
      'solo since a single Elan handles ticket classification',
      `  - { id: start, type: agent, account: llm-main, costUsd: 0.01, why: 'classify failed' }`,
      `  - { from: start, on: outcome, map: { ok: done, fail: failed } }`,
    ),
  },
  {
    name: 'relay-handoff',
    request: 'Draft, review, and polish a release note in sequential handoffs',
    formation: 'relay',
    elans: 2,
    yaml: doc(
      'pk-relay',
      'relay for sequential handoffs from drafter to polisher',
      `  - { id: start, type: agent, account: llm-main, costUsd: 0.01, why: 'draft failed' }\n  - { id: polish, type: agent, account: codex-credits, costUsd: 0.01, why: 'polish failed' }`,
      `  - { from: start, on: outcome, map: { ok: polish, fail: failed } }\n  - { from: polish, on: outcome, map: { ok: done, fail: failed } }`,
    ),
  },
  {
    name: 'coalition-collab',
    request: 'Researcher and writer collaborate as complementary specialists on a brief',
    formation: 'coalition',
    elans: 2,
    yaml: doc(
      'pk-coalition',
      'coalition for complementary collaborators researching and writing',
      `  - { id: start, type: agent, account: llm-main, costUsd: 0.02, why: 'research failed' }\n  - { id: writer, type: agent, account: codex-credits, costUsd: 0.02, why: 'writing failed' }`,
      `  - { from: start, on: outcome, map: { ok: writer, fail: failed } }\n  - { from: writer, on: outcome, map: { ok: done, fail: failed } }`,
    ),
  },
  {
    name: 'voting-review',
    request: 'Three independent reviewers vote on a release decision',
    formation: 'voting',
    elans: 3,
    yaml: doc(
      'pk-voting',
      'voting for independent decisions across three reviewers',
      `  - { id: start, type: agent, account: llm-main, costUsd: 0.01, why: 'r1 failed' }\n  - { id: rev-b, type: agent, account: codex-credits, costUsd: 0.01, why: 'r2 failed' }\n  - { id: rev-c, type: agent, account: llm-main, costUsd: 0.01, why: 'r3 failed' }\n  - { id: tally, type: judge, why: 'quorum not reached' }`,
      `  - { from: start, on: outcome, map: { ok: rev-b, fail: failed } }\n  - { from: rev-b, on: outcome, map: { ok: rev-c, fail: failed } }\n  - { from: rev-c, on: outcome, map: { ok: tally, fail: failed } }\n  - { from: tally, on: outcome, map: { ok: done, fail: failed } }`,
    ),
  },
  {
    name: 'captain-led-fleet',
    request: 'Captain-led fleet with coordinated delegation across workers',
    formation: 'captain-led',
    elans: 3,
    yaml: doc(
      'pk-captain-fleet',
      'captain-led fleet for coordinated delegation across workers',
      `  - { id: start, type: agent, title: captain, account: llm-main, costUsd: 0.02, why: 'captain failed' }\n  - { id: worker-a, type: agent, account: codex-credits, costUsd: 0.01, why: 'wa failed' }\n  - { id: worker-b, type: agent, account: codex-credits, costUsd: 0.01, why: 'wb failed' }`,
      `  - { from: start, on: outcome, map: { ok: worker-a, fail: failed } }\n  - { from: worker-a, on: outcome, map: { ok: worker-b, fail: failed } }\n  - { from: worker-b, on: outcome, map: { ok: done, fail: failed } }`,
    ),
  },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-PROMISE-KEPT-WEAVE-FORMATION-FROM-PURPOSE',
    title: 'Weave author checks lightest formation and purpose explanation; user edits follow',
    async run(ctx) {
      const root = ctx.universeRoot;
      const deps = (yaml: string) => ({
        callLLM: async () => `\`\`\`yaml\n${yaml}\n\`\`\``,
        existingIds: () => new Set<string>(),
        maxAttempts: 1,
      });

      // C1: Six purposes pick the lightest formation that fits and explain why in graph.purpose.
      for (const item of SIX_PURPOSES) {
        const res = await authorGraph({ request: item.request }, deps(item.yaml));
        assert.equal(res.applicable, true, `${item.name} must pass: ${res.reasons.join('; ')}`);
        const parsed = parse(res.draftYaml) as { graph?: { purpose?: string } };
        assert.ok(String(parsed.graph?.purpose ?? '').toLowerCase().includes(item.formation));
        assert.equal(previewWeaveLive(res.draftYaml).elans, item.elans);
      }

      // Every purpose must reject every other formation, through the same author entry.
      for (const item of SIX_PURPOSES) {
        for (const wrong of SIX_PURPOSES) {
          if (wrong.formation === item.formation) continue;
          const result = await authorGraph({ request: item.request }, deps(wrong.yaml));
          assert.equal(result.applicable, false,
            `${item.name}: expected ${item.formation}, observed accepted ${wrong.formation}`);
          assert.equal(result.checks.lint.pass, false,
            `${item.name}: expected formation lint rejection, observed ${JSON.stringify(result.checks)}`);
        }
      }
      // Naming relay is not sufficient: a real agent-to-agent handoff is required.
      const fakeRelay = SIX_PURPOSES[0].yaml.replace(
        'solo because one Elan can summarize a document', 'relay for sequential handoffs');
      const fakeRelayResult = await authorGraph({ request: SIX_PURPOSES[2].request }, deps(fakeRelay));
      assert.equal(fakeRelayResult.applicable, false,
        `relay: expected multiple Elans with a handoff, observed accepted solo: ${fakeRelayResult.reasons.join('; ')}`);
      const disconnectedRelay = SIX_PURPOSES[2].yaml.replace('ok: polish', 'ok: done');
      const disconnectedResult = await authorGraph({ request: SIX_PURPOSES[2].request }, deps(disconnectedRelay));
      assert.equal(disconnectedResult.checks.lint.pass, false,
        `relay: expected handoff lint rejection, observed ${JSON.stringify(disconnectedResult.checks.lint)}`);

      // E1: A purpose one Elan can do is never given a fleet.
      const fleetForSolo = doc(
        `pk-fleet-for-solo-${ctx.seed}`,
        'captain-led fleet for coordinated delegation to summarize a document',
        `  - { id: start, type: agent, title: captain, account: llm-main, costUsd: 0.02, why: 'captain failed' }\n  - { id: worker-a, type: agent, account: codex-credits, costUsd: 0.01, why: 'wa failed' }\n  - { id: worker-b, type: agent, account: codex-credits, costUsd: 0.01, why: 'wb failed' }`,
        `  - { from: start, on: outcome, map: { ok: worker-a, fail: failed } }\n  - { from: worker-a, on: outcome, map: { ok: worker-b, fail: failed } }\n  - { from: worker-b, on: outcome, map: { ok: done, fail: failed } }`,
      );
      const rejectedFleet = await authorGraph({ request: 'Summarize a document' }, deps(fleetForSolo));
      assert.equal(rejectedFleet.applicable, false, 'fleet for one-Elan purpose must be rejected');
      assert.equal(rejectedFleet.checks.lint.pass, false);

      // Missing explanation in graph.purpose is also rejected.
      const noWhySolo = doc(
        `pk-no-why-${ctx.seed}`,
        'Summarize a document',
        `  - { id: start, type: agent, account: llm-main, costUsd: 0.01, why: 'summary failed' }`,
        `  - { from: start, on: outcome, map: { ok: done, fail: failed } }`,
      );
      const rejectedNoWhy = await authorGraph({ request: 'Summarize a document' }, deps(noWhySolo));
      assert.equal(rejectedNoWhy.applicable, false, 'missing formation explanation must be rejected');

      // Retry repairs a fleet-for-solo into solo with explanation.
      let attempt = 0;
      const repaired = await authorGraph({ request: 'Summarize a document' }, {
        callLLM: async () => `\`\`\`yaml\n${++attempt === 1 ? fleetForSolo : SIX_PURPOSES[0].yaml}\n\`\`\``,
        existingIds: () => new Set<string>(),
        maxAttempts: 1,
      });
      assert.equal(repaired.applicable, true, 'retry should repair fleet into solo');
      assert.equal(attempt, 2);

      // C2: User changes formation, Elan count, roles, brains (account), and canvas positions; guards preserved.
      const graphId = `pk-user-edit-${ctx.seed}`;
      const baseSolo = doc(
        graphId,
        'solo because one Elan can summarize a document',
        `  - { id: start, type: agent, title: summarizer, account: llm-main, costUsd: 0.01, why: 'summary failed' }`,
        `  - { from: start, on: outcome, map: { ok: done, fail: failed } }`,
      );
      const userEdited = doc(
        graphId,
        'coalition edited by person: researcher and reviewer',
        `  - { id: start, type: agent, title: researcher, account: codex-credits, costUsd: 0.02, why: 'research failed' }\n  - { id: reviewer, type: agent, title: reviewer, account: openai-main, costUsd: 0.02, why: 'review failed' }`,
        `  - { from: start, on: outcome, map: { ok: reviewer, fail: failed } }\n  - { from: reviewer, on: outcome, map: { ok: done, fail: failed } }`,
      );
      const editedRes = await authorGraph({ request: 'Change to 2 Elans with new roles and brains', currentYaml: baseSolo }, deps(userEdited));
      assert.equal(editedRes.applicable, true, `user edit should be accepted: ${editedRes.reasons.join('; ')}`);
      const live = previewWeaveLive(editedRes.draftYaml);
      assert.equal(live.elans, 2);
      assert.deepEqual(live.accounts, ['codex-credits', 'openai-main']);

      // Apply edited graph and save canvas positions via shipped APIs, then run in Play.
      const applyRes = await handleGraphsV2(
        'POST',
        `/v1/graphs/${graphId}/v2/apply`,
        new Request(`file:///v1/graphs/${graphId}/v2/apply`, {
          method: 'POST',
          body: JSON.stringify({ baseYaml: baseSolo, nextYaml: editedRes.draftYaml, why: 'user edited formation' }),
        }),
        { root },
      );
      assert.equal(applyRes.status, 200);
      const applyJson = await applyRes.json() as { ok: boolean };
      assert.equal(applyJson.ok, true);
      const pinnedRes = await handleGraphsV2('GET', `/v1/graphs/${graphId}/v2`, new Request(`file:///v1/graphs/${graphId}/v2`), { root });
      const pinnedJson = await pinnedRes.json() as { hash?: string };
      const layoutYaml = stringify({
        apiVersion: 'elanous.dev/graph-layout/v1',
        nodes: { start: { x: 120, y: 80 }, reviewer: { x: 360, y: 80 }, done: { x: 600, y: 80 } },
      });
      const layoutRes = await handleGraphsV2(
        'POST',
        `/v1/graphs/${graphId}/v2/layout`,
        new Request(`file:///v1/graphs/${graphId}/v2/layout`, {
          method: 'POST',
          body: JSON.stringify({ layout: layoutYaml, hash: pinnedJson.hash }),
        }),
        { root },
      );
      assert.equal(layoutRes.status, 200);
      const getRes = await handleGraphsV2('GET', `/v1/graphs/${graphId}/v2`, new Request(`file:///v1/graphs/${graphId}/v2`), { root });
      const getJson = await getRes.json() as { layout?: string };
      assert.ok(getJson.layout?.includes('x: 360'), 'saved canvas position must be returned');
      const playRes = await handleWeavePlay(
        'POST',
        `/v1/graphs/${graphId}/play`,
        new Request(`file:///v1/graphs/${graphId}/play`, {
          method: 'POST',
          body: JSON.stringify({
            yaml: editedRes.draftYaml,
            universe: 'sim',
            assumptions: {
              apiVersion: 'elanous.dev/simkit-assumptions/v1',
              graph: graphId,
              default: 'base',
              sets: [{ name: 'base', seed: ctx.seed, trigger: {}, llm: 'stub', stubs: {} }],
            },
          }),
        }),
        { root },
      );
      const playJson = await playRes.json() as { ok: boolean; play?: { status?: string } };
      assert.equal(playJson.ok, true);
      assert.equal(playJson.play?.status, 'done');

      // Existing guard preserved: external notify without hitl door is still refused on user edit.
      const unguardedSend = doc(
        graphId,
        'coalition edited by person: post to team channel',
        `  - { id: start, type: agent, title: researcher, account: codex-credits, costUsd: 0.02, why: 'research failed' }\n  - { id: notify, type: notify, requires: notify.channel@1, with: { to: team, channel: team, text: 'hi' } }`,
        `  - { from: start, on: outcome, map: { ok: notify, fail: failed } }\n  - { from: notify, on: outcome, map: { ok: done, fail: failed } }`,
      );
      const refusedGuard = await authorGraph({ request: 'Send to team channel', currentYaml: baseSolo }, deps(unguardedSend));
      assert.equal(refusedGuard.applicable, false, 'existing human-door guard must stay preserved');

      ctx.recorder.event('promise-kept.formation', { seed: ctx.seed, sixPurposes: SIX_PURPOSES.length, editedElans: live.elans });
      return { ok: true };
    },
  },
];

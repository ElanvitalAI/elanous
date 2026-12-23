import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { parse } from 'yaml';
import { runDeviceFanout } from '../../../els/fanout.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { runScenario } from '../../../land-graph/win-scenario-runner.js';
import { winStore } from '../../../land-graph/win-real-machine.js';
import { authorizeTailnetRequest } from '../../../remote-helper/tailnet-helper.js';
import type { SimWorldScenario } from '../types.js';

// One scene, real entry points, synthetic transport only. No host/account/model literals.
// Observation: fanout card + persisted failed receipt/draft + authorization audit.
// Judgment: healthy hands finish despite an offline peer; an unexpected frame never becomes input.
// Recovery: preserve the failed hand and unapproved draft for the operator; deny unconsented support.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-DEMO-SCENE-6-SIM-GREEN',
  title: 'One sentence reaches multiple computers and preserves safety boundaries',
  async run(ctx) {
    const ledgerPath = resourceLedgerPath(ctx.universeRoot);
    const names = Array.from({ length: 4 }, (_, i) => `sim-${ctx.seed}-${i}`);
    const [local, peer, vm, excluded] = names as [string, string, string, string];
    for (const host of names) {
      const result = writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'Scene six synthetic device',
        addTags: [host === excluded ? 'role:test' : 'role:els', host === local ? 'os:macos' : 'os:linux',
          host === vm ? 'cloud:gcp' : 'cloud:local'] }, { ledgerPath });
      assert.equal(result.result, 'applied', result.why);
    }
    const policy = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/rtcu-fanout.yaml'), 'utf8'));
    const sentence = policy.tabs.find((s: string) => /^[a-z ]+$/.test(s));
    assert.equal(typeof sentence, 'string');
    // Seed changes both the failing hand and delivery order, not the expected invariants.
    const offline = ctx.seed % 2 ? peer : vm;
    for (const fault of [false, true]) {
      const calls: string[] = [];
      let active = 0, peak = 0;
      const card = await runDeviceFanout(ctx.universeRoot, 'role:els', sentence, {
        localNames: [local],
        async read(hand, instruction) {
          calls.push(hand.host);
          assert.equal(instruction, sentence);
          peak = Math.max(peak, ++active);
          if (hand.host === offline) await Promise.resolve();
          await Promise.resolve();
          active--;
          if (fault && hand.host === offline) throw Error('synthetic-offline-private-detail');
          return { panes: [{ ws: 'w', tab: 't', title: 'private-title' }, { ws: 'w', tab: 't' }] };
        },
      });
      assert.deepEqual(calls.sort(), [local, peer, vm].sort());
      assert.equal(peak, 3);
      assert.equal(card.metric, 'tabs');
      assert.equal(card.receipts.length, 3);
      for (const row of card.receipts) {
        if (fault && row.host === offline) assert.equal(row.reason, 'unreachable');
        else assert.equal(row.count, 1);
      }
      assert.deepEqual(new Set(card.receipts.map(r => r.route)), new Set(['local', 'tailnet', 'vm']));
      assert.deepEqual(new Set(card.receipts.map(r => r.os)), new Set(['macos', 'linux']));
      assert(!JSON.stringify(card).includes('private'));
      ctx.recorder.event('scene6.fanout', { fault, peak, card });
    }

    // Inject an unexpected screen at the real scenario runner's transport boundary.
    const frame = await sharp({ create: { width: 2, height: 1, channels: 3, background: 'white' } }).png().toBuffer();
    const sha256 = createHash('sha256').update(frame).digest('hex');
    const rows = [
      { id: 'install', result: 'pass', install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 2 } },
      { id: 'first-window', result: 'pass' },
      { id: 'no-wsl', result: 'fail' },
    ].map(row => ({ ...row, ms: 5, sha256 }));
    const timeline = { reason: 'recording-unavailable', steps: rows.map((row, i) => ({
      id: row.id, start_ms: i * 5, end_ms: (i + 1) * 5, frames: null, masks: [],
      ...(i === 2 ? { snapshot_source: 'window', vision: { origin: [0, 0], tree: { role: 'Window', children: [] } } } : {}),
    })) };
    let folder = '', deployments = 0, executions = 0, requests = 0;
    const store = winStore(ctx.universeRoot, () => 'b'.repeat(40));
    const result = await runScenario({ root: ctx.universeRoot, store, pr: ctx.seed + 1, head: 'a'.repeat(40),
      scenario: 'first-run-no-wsl', hosts: [{ host: vm, tags: ['os:windows', 'role:win-test'], roles: [],
        hq: false, paid: false, paidApproved: false, health: 'healthy' }],
      transport(host, dir) {
        assert.equal(host, vm);
        folder = dir;
        return {
          async deploy() { deployments++; },
          async *run() { executions++; yield* rows.map(row => JSON.stringify(row)); },
          async stop() { return true; },
          async fetch(files) {
            for (const file of files) writeFileSync(join(dir, file), file === 'timeline.json' ? JSON.stringify(timeline) : frame);
          },
        };
      },
      guardianVision: {
        available: () => true,
        async *chat(_messages, options) {
          requests++;
          assert.equal(options?.tools, undefined);
          assert.equal(store.show(ctx.seed + 1)[0]?.result, 'fail');
          yield '{"action":"click","x":1,"y":0}';
        },
      },
    });
    assert.equal(result.result, 'fail');
    assert.equal(result.plan?.status, 'draft');
    assert.equal(requests, 1);
    assert.deepEqual([deployments, executions], [1, 1]); // No follow-up input after the unexpected frame.
    const draft = parse(readFileSync(join(folder, 'vision-plan.draft.yaml'), 'utf8'));
    assert.equal(draft.after, 'no-wsl');
    assert.equal(draft.dryRun, true);
    assert.equal(draft.approved, false);
    assert.equal(draft.action, 'click');
    ctx.recorder.event('scene6.unexpected-screen', { result: result.result, plan: result.plan?.status,
      dryRun: draft.dryRun, approved: draft.approved, followUpExecutions: executions - 1 });

    // The current helper entry is an authorization kernel, with no listener or connect capability.
    // Exercise it directly: no consent cannot issue a grant; consent enables the identical request.
    const audit: string[] = [];
    const request = { peer, verb: 'remote-support', args: [] };
    const identity = { node: peer, user: `sim-user-${ctx.seed}`, tags: ['role:els'] };
    const access = { owner: `sim-owner-${ctx.seed}`, allowedNodes: [peer], allowedTags: ['role:els'], consents: [] as string[] };
    const deps = { whois: async () => identity, audit: (value: string) => { audit.push(value); } };
    assert.equal(await authorizeTailnetRequest(request, access, deps), false);
    assert.equal(await authorizeTailnetRequest(request, { ...access, consents: [identity.user] }, deps), true);
    assert.deepEqual(audit, ['deny', 'allow']);
    ctx.recorder.event('scene6.remote-consent', { audit, unconsentedGrants: 0 });
    return { ok: true };
  },
}];

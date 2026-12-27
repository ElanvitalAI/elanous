// CORE-FINDINGS-KIT-ELAN-ORGAN — Core findings for kit-elan-organ: host balance, aggregate expected members, per-unit failure, union body recovery
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import type { OrganPart } from '../../../kit/elan-organ/aggregate.js';
import { liveOrganDeps } from '../../../kit/elan-organ/live-wiring.js';
import { parseOrganSpec } from '../../../kit/elan-organ/spec.js';
import { unionMemberStart } from '../../../kit/elan-organ/union-members.js';
import { runUnionVerification } from '../../../kit/elan-organ/union-live.js';
import { readReceiptRows } from '../../../kit/receipt/index.js';
import type { BodyFact, BodyKind } from '../../../worker/fleet-pool.js';
import type { SubagentEnvelope } from '../../../worker/subagent-scale-out.js';
import type { SimWorldScenario } from '../types.js';
import world from '../supervisors/capsule-spot-union.facts.yaml';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDINGS-KIT-ELAN-ORGAN',
    title: 'Core findings for kit-elan-organ: host balance, aggregate expected members, per-unit failure, union body recovery',
    async run(ctx) {
      // 1. M5-UNION-N10-HOSTS3: parentUniverse + asymmetric freeSlots (16 vs 4) must still balance remote shards across 3 hosts.
      const hosts = [...(world.hosts as string[])];
      assert.ok(hosts.length >= 3, 'world facts must provide at least 3 hosts');
      if (ctx.seed % 2 === 0) hosts.reverse();
      const [localHost, hostA, hostB] = hosts as [string, string, string];
      const unionRoot = join(ctx.universeRoot, 'union-balance');
      mkdirSync(unionRoot, { recursive: true });
      const runId = `core-findings-n10-${ctx.seed}`;
      const remoteCounts = new Map<string, number>();
      let serial = 0;
      const answer = async (env: SubagentEnvelope, machine: string) => {
        await Bun.sleep(0);
        const check = env.argv!.at(-1)!;
        const pid = ++serial;
        const hostHash = createHash('sha256').update(machine).digest('hex');
        return { ok: true, output: [runId, check, hostHash, pid].join('|') };
      };
      const unionRes = await runUnionVerification(unionRoot, {
        localCeiling: 1,
        parentUniverse: async () => {
          await Bun.sleep(10);
          return {
            stamp: {
              kind: 'sim' as const,
              headSha: '0'.repeat(40),
              baseSha: '0'.repeat(40),
              patchHash: null,
              patchBytes: 0,
              configDirId: 'sim',
              stateRootName: `sim-${ctx.seed}`,
            },
            patch: null,
          };
        },
        hosts: () => [
          { name: hostA, target: 'child-harness', online: true, freeSlots: 16 },
          { name: hostB, target: 'child-harness', online: true, freeSlots: 4 },
        ],
        runLocal: env => answer(env, localHost),
        runRemote: (env, host) => {
          remoteCounts.set(host, (remoteCounts.get(host) ?? 0) + 1);
          return answer(env, host);
        },
      }, runId, 'n10-hosts3');
      assert.equal(unionRes.ok, true, `unionRes failed: ${JSON.stringify(unionRes)}`);
      assert.equal(unionRes.members, 10);
      assert.equal(unionRes.hosts, 3);
      assert.ok((remoteCounts.get(hostA) ?? 0) > 0 && (remoteCounts.get(hostB) ?? 0) > 0,
        `expected shards balanced across ${hostA} and ${hostB}, got ${JSON.stringify([...remoteCounts])}`);
      assert.equal((remoteCounts.get(hostA) ?? 0) + (remoteCounts.get(hostB) ?? 0), 9);

      // 2. M5-RECEIPT-ONE-AGGREGATE: 4 valid members + 4 units against 5 expected_members must yield needs-human and no PASS receipt.
      const aggGraph = resolve(import.meta.dir, '../../../../graphs/work/aggregate-receipt.yaml');
      const expectedMembers = ['a', 'b', 'c', 'd', 'e'];
      const fourUnits = ['a', 'b', 'c', 'd'];
      const fourParts: OrganPart[] = fourUnits.map(part => ({
        part, units: [part], outcome: 'done', files: [`${part}.txt`], base: null, evidence: [`member/${part}/receipt.json`],
      }));
      const incompleteRoot = join(ctx.universeRoot, 'aggregate-incomplete');
      const incompleteLedger = join(incompleteRoot, 'receipt.jsonl');
      const incompleteRes = await runGraph(aggGraph, {
        quiet: true,
        input: {
          ask: 'Aggregate 4 of 5',
          context: { cell: 'CORE-FINDINGS-KIT-ELAN-ORGAN', parts: fourParts, units: fourUnits, expected_members: expectedMembers, receipt_ledger: incompleteLedger },
        },
        deps: { root: incompleteRoot },
      });
      assert.deepEqual(incompleteRes.path, ['aggregate', 'needs-human']);
      assert.equal(existsSync(incompleteLedger), false, 'incomplete submission must not write PASS receipt');

      const completeRoot = join(ctx.universeRoot, 'aggregate-complete');
      const completeLedger = join(completeRoot, 'receipt.jsonl');
      const fiveParts: OrganPart[] = expectedMembers.map(part => ({
        part, units: [part], outcome: 'done', files: [`${part}.txt`], base: null, evidence: [`member/${part}/receipt.json`],
      }));
      const completeRes = await runGraph(aggGraph, {
        quiet: true,
        input: {
          ask: 'Aggregate 5 of 5',
          context: { cell: 'CORE-FINDINGS-KIT-ELAN-ORGAN', parts: fiveParts, units: expectedMembers, expected_members: expectedMembers, receipt_ledger: completeLedger },
        },
        deps: { root: completeRoot },
      });
      assert.deepEqual(completeRes.path, ['aggregate', 'receipt', 'done']);
      assert.equal(readReceiptRows(completeLedger).length, 1);

      // 3. SUBAGENT-FLEET-UNION-MEMBER (per-unit failure): failing [A, B] on in-process must exclude in-process when A is regrouped alone.
      let clock = 1_700_000_000_000;
      const bodies: BodyFact[] = (['in-process', 'child-harness'] as BodyKind[]).map((kind, i) => ({
        id: `body-${kind}`, kind, host: hosts[i % hosts.length]!, universe: 'test', online: true,
        ramTotalMb: 64000, ramFreeMb: 60000, cpus: 16, load1: 0,
      }));
      const launchedKinds: BodyKind[] = [];
      const memberStart = unionMemberStart({
        world: { bodies: () => bodies, account: () => ({ concurrency: null, factor: 1 }), now: () => clock, store: key => key },
        admit: () => ({ universe: 'test', payer: null, shape: 'light', bodies: ['in-process', 'child-harness'] }),
        async open(_req, body) {
          launchedKinds.push(body.kind);
          return {
            elan: `member-${launchedKinds.length}`,
            done: Promise.resolve({ verdict: body.kind === 'in-process' ? 'failed' : 'done', reason: 'synthetic', artifacts: [] }),
          };
        },
        record: () => {},
      });
      const baseReq = {
        organ: 'core-findings-organ', role: 'make', goal: 'test', template: 'dev-mission',
        brain: { declared: null, grade: null, route: 'r', model: 'm', family: 'f', channel: 'native' as const, skipped: [] }, lane: 'normal' as const,
      };
      const first = await memberStart({ ...baseReq, lease: 'slot-1', units: [{ id: 'A', goal: 'A' }, { id: 'B', goal: 'B' }] });
      assert.ok(!('refused' in first));
      const firstEnd = await first.done;
      assert.equal(firstEnd.verdict, 'failed');
      const retry = await memberStart({ ...baseReq, lease: 'slot-2', units: [{ id: 'A', goal: 'A' }] });
      assert.ok(!('refused' in retry));
      assert.ok(retry.body?.startsWith('child-harness:'), `expected child-harness after regrouping A, got ${retry.body}`);
      const retryEnd = await retry.done;
      assert.equal(retryEnd.verdict, 'done');
      assert.deepEqual(launchedKinds, ['in-process', 'child-harness']);

      // 4. SUBAGENT-FLEET-UNION-MEMBER (recoverSlots): restarted members bound to subagent:, child-harness:, hand-tab: must be observable.
      const stateRoot = join(ctx.universeRoot, 'recover-state');
      const spec = parseOrganSpec(readFileSync(join(import.meta.dir, '../../../../graphs/loop-agents/_organs/land-repair/organ.yaml'), 'utf8')).spec!;
      const organPath = join(stateRoot, 'elan', 'organs', spec.id);
      mkdirSync(organPath, { recursive: true });
      writeFileSync(join(organPath, 'state.json'), JSON.stringify({
        organ: spec.id,
        generation: 1,
        phase: 'active',
        slots: [
          { id: 'slot-sub', role: 'make', units: ['u1'], status: 'running', body: 'subagent:b1', startedAt: new Date(clock).toISOString() },
          { id: 'slot-ch', role: 'make', units: ['u2'], status: 'running', body: 'child-harness:b2', startedAt: new Date(clock).toISOString() },
          { id: 'slot-ht', role: 'make', units: ['u3'], status: 'running', body: 'hand-tab:b3', startedAt: new Date(clock).toISOString() },
        ],
      }));
      writeFileSync(join(organPath, 'events-g1.jsonl'), [
        JSON.stringify({ seq: 1, type: 'node.done', slot: 'slot-sub', note: 'subagent finished' }),
        JSON.stringify({ seq: 2, type: 'node.failed', slot: 'slot-ch', note: 'child-harness failed' }),
        JSON.stringify({ seq: 3, type: 'node.done', slot: 'slot-ht', note: 'hand-tab finished' }),
      ].join('\n') + '\n');
      const deps = await liveOrganDeps(spec, stateRoot, { federation: false });
      const recovered = deps.recoverSlots?.() ?? [];
      assert.deepEqual(recovered.map(r => [r.slot, r.status, r.reason]), [
        ['slot-sub', 'done', 'subagent finished'],
        ['slot-ch', 'failed', 'child-harness failed'],
        ['slot-ht', 'done', 'hand-tab finished'],
      ]);

      ctx.recorder.event('core.findings.kit.elan.organ', {
        remoteCounts: Object.fromEntries(remoteCounts),
        incompletePath: incompleteRes.path,
        launchedKinds,
        recovered: recovered.map(r => [r.slot, r.status]),
      });
      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 4, costUsd: 0, timeMs: 1 });
      return { ok: true };
    },
  },
];

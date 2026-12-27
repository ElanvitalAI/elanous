// M5-HETERO-M3-PR-LAND — Heterogeneous integration run lands at least one PR into its target branch
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { acceptUnion } from '../../../kit/elan-organ/union-accept.js';
import { runUnionImplementation } from '../../../kit/elan-organ/union-impl.js';
import type { SimWorldScenario } from '../types.js';

type Mode = 'landed' | 'opened-only' | 'non-owner' | 'quota-resume';

async function runMode(root: string, mode: Mode, prNumber: number) {
  const baseSha = 'a'.repeat(40);
  const hostsList = ['spot-alpha', 'spot-beta', 'spot-gamma'];
  const bodyKinds = ['codex', 'claude-acp'];
  let nowMs = Date.parse('2026-12-22T05:00:00.000Z');
  const resetAtMs = nowMs + 10_000;
  let head = baseSha;
  let serial = 0;
  let prsOpened = 0;
  let landedCount = 0;
  let quotaFaulted = false;
  let quotaWaits = 0;
  const deliveries = new Map<string, string>();
  const leases = new Set<string>();
  const seenLeases = new Set<string>();

  const git = (args: readonly string[]) => {
    if (args[0] === 'rev-parse') return head;
    if (args[0] === 'ls-remote') return `${deliveries.get(args.at(-1)!)}\t${args.at(-1)}`;
    if (args[0] === 'rev-list') return '1';
    if (args[0] === 'diff') return 'change.ts\0';
    if (args[0] === 'merge') head = args.at(-1)!;
    return '';
  };

  const start = captainCodeStart(async () => { throw Error('Local fallback forbidden'); }, {
    code: () => true,
    source: () => ({ branch: 'OP/union-m3', base: baseSha }),
    localHost: 'captain-hq',
    git,
    room: () => ({ slots: Object.fromEntries(hostsList.map(h => [h, 1])), skipped: [] }),
    sleep: async () => {},
    remote: {
      leaseMs: 1,
      ready: async () => true,
      async run(_host, unit) {
        const isReview = unit.goal.includes(': review.');
        if (mode === 'quota-resume' && isReview && !quotaFaulted) {
          quotaFaulted = true;
          return {
            state: 'finished',
            envelope: {
              state: 'failed',
              summary: `Subscription quota exhausted; resets at ${new Date(resetAtMs).toISOString()}`,
              id: 'quota',
              goal: unit.goal,
              lane: '',
              workerId: '',
              left: [],
            },
          };
        }
        const sha = (++serial).toString(16).padStart(40, '0');
        deliveries.set(`refs/heads/${unit.branch}`, sha);
        return {
          state: 'finished',
          envelope: {
            id: String(serial),
            goal: unit.goal,
            lane: '',
            workerId: String(serial),
            left: [],
            state: 'done',
            summary: 'done',
            pid: serial,
            measurement: { driver: 'child-harness', rss_mb: 1024, minutes: 30, source: 'synthetic' },
            answeredBy: [{ provider: bodyKinds[isReview ? 1 : 0]!, model: unit.brain! }],
            selectedBrain: {
              name: unit.brain!,
              model: unit.brain!,
              provider: bodyKinds[isReview ? 1 : 0]!,
              billing: 'subscription',
            },
            code: {
              kind: 'CODE',
              branch: unit.branch!,
              base: unit.base!,
              head: sha,
              files: ['change.ts'],
              tests: { head: sha, command: 'bun test change.test.ts', exitCode: 0, receipt: 'PASS' },
            },
          },
        };
      },
    },
  });

  const result = await runUnionImplementation(root, 'M5-HETERO-M3-PR-LAND', 'Land at least one heterogeneous integration PR', {
    git,
    start,
    clock: {
      now: () => nowMs,
      async wait(ms) {
        assert.equal(leases.size, 0, 'No lease may be held while waiting for quota reset');
        quotaWaits++;
        nowMs += ms;
      },
    },
    decompose: async () => ['research', 'make', 'make', 'verify', 'review'].map((role, i) => ({ id: `u${i}`, role, goal: role })),
    brain: (_role, _i, level = 0) => ({ family: bodyKinds[level], model: `synthetic-${level}`, route: 'synthetic' } as ElanBrain),
    door: {
      async open(need, _brain, launch) {
        assert.ok(!seenLeases.has(need.lease), 'Resumed unit must use a fresh lease');
        seenLeases.add(need.lease);
        leases.add(need.lease);
        const handle = await launch();
        return 'refused' in handle ? handle : { body: handle.elan, host: handle.host, handle };
      },
      release(_organ, lease) { leases.delete(lease); },
    },
    pr: async () => { prsOpened++; return prNumber; },
    autopsy: async () => 'retry',
    accept: (pr, pin) => acceptUnion(pr, pin, {
      owns: () => mode !== 'non-owner',
      now: () => 0,
      wait: async () => {},
      view: async () => ({
        number: pr,
        headRefOid: pin,
        url: `https://example.invalid/repo/pull/${pr}`,
        state: landedCount > 0 ? 'MERGED' : 'OPEN',
        mergeCommit: landedCount > 0 ? { oid: head } : null,
      }),
      cheap: async () => ({ verdict: 'green', detail: 'synthetic cheap checks green' }),
      land: async () => {
        if (mode === 'opened-only') return { landed: [] };
        landedCount++;
        return { landed: [{ pr, head: pin, mergeSha: head }] };
      },
    }, 10),
  }, `m3-${mode}`);

  const expectedHead = (5).toString(16).padStart(40, '0');
  const receipts = readFileSync(join(root, 'union-receipts.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));

  return { result, prsOpened, landedCount, quotaWaits, expectedHead, receipts };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'M5-HETERO-M3-PR-LAND',
    title: 'Heterogeneous integration run lands at least one PR into its target branch',
    async run(ctx) {
      const landed = await runMode(join(ctx.universeRoot, 'landed'), 'landed', 50401);
      assert.equal(landed.result.ok, true);
      assert.equal(landed.result.status, 'PASS');
      assert.equal(landed.prsOpened, 1);
      assert.equal(landed.landedCount, 1);
      assert.equal(landed.result.pr, 50401);
      assert.equal(landed.result.acceptance?.pr, 50401);
      assert.equal(landed.result.acceptance?.head, landed.expectedHead);
      assert.equal(landed.result.acceptance?.mergeSha, landed.expectedHead);
      assert.equal(landed.result.hosts, 2);
      assert.equal(landed.result.members.length, 5);
      const landedRow = landed.receipts.find(r => r.kind === 'union-impl');
      assert.equal(landedRow?.status, 'PASS');
      assert.equal(landedRow?.pr, 50401);
      assert.equal(landedRow?.acceptance?.mergeSha, landed.expectedHead);

      const openedOnly = await runMode(join(ctx.universeRoot, 'opened-only'), 'opened-only', 50402);
      assert.equal(openedOnly.result.ok, false);
      assert.equal(openedOnly.result.status, 'FAIL');
      assert.equal(openedOnly.prsOpened, 1);
      assert.equal(openedOnly.landedCount, 0);
      assert.equal(openedOnly.result.pr, 50402);
      assert.equal(openedOnly.result.acceptance, undefined);
      assert.match(openedOnly.result.failure ?? '', /Union landing not accepted/);

      const nonOwner = await runMode(join(ctx.universeRoot, 'non-owner'), 'non-owner', 50404);
      assert.equal(nonOwner.result.ok, false);
      assert.equal(nonOwner.result.status, 'FAIL');
      assert.equal(nonOwner.prsOpened, 1);
      assert.equal(nonOwner.landedCount, 0);
      assert.equal(nonOwner.result.pr, 50404);
      assert.equal(nonOwner.result.acceptance?.landed, false);
      assert.match(nonOwner.result.failure ?? '', /Union PR opened without landing/);
      const nonOwnerRow = nonOwner.receipts.find(r => r.kind === 'union-impl');
      assert.equal(nonOwnerRow?.status, 'FAIL');

      const resumed = await runMode(join(ctx.universeRoot, 'quota-resume'), 'quota-resume', 50403);
      assert.equal(resumed.result.ok, true);
      assert.equal(resumed.result.status, 'PASS');
      assert.equal(resumed.prsOpened, 1);
      assert.equal(resumed.landedCount, 1);
      assert.equal(resumed.result.pr, 50403);
      assert.equal(resumed.result.acceptance?.mergeSha, resumed.expectedHead);
      assert.ok(resumed.quotaWaits >= 1);
      assert.deepEqual(
        resumed.receipts.filter(r => r.kind === 'union-quota').map(r => r.state),
        ['waiting', 'resumed'],
      );

      ctx.recorder.event('hetero.m3.pr-land', {
        landedPr: landed.result.pr,
        mergeSha: landed.result.acceptance?.mergeSha,
        openedOnlyStatus: openedOnly.result.status,
        nonOwnerStatus: nonOwner.result.status,
        resumedPr: resumed.result.pr,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 1,
        completed: 1,
        hints: 0,
        calls: 5,
        costUsd: 0,
        timeMs: 100,
      });
      return { ok: true };
    },
  },
];

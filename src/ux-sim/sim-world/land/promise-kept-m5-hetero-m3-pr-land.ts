// PROMISE-KEPT-M5-HETERO-M3-PR-LAND — M3 completion requires a verified landed PR even with land_pr:false or non-owner acceptance
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { unionImplPolicy } from '../../../kit/elan-organ/union-impl.js';
import { liveUnionImplementation } from '../../../kit/elan-organ/union-impl-live.js';
import type { SimWorldScenario } from '../types.js';

interface CaseInput {
  readonly name: string;
  readonly pr: number;
  readonly land?: boolean;
  readonly share: number;
  readonly expectLanded: boolean;
}

async function runLiveCase(root: string, c: CaseInput) {
  const baseSha = 'a'.repeat(40);
  const hostsList = ['spot-alpha', 'spot-beta', 'spot-gamma'];
  const bodyKinds = ['codex', 'claude-acp'];
  let nowMs = Date.parse('2026-12-25T05:00:00.000Z');
  let head = baseSha;
  let serial = 0;
  let prsOpened = 0;
  let landedCount = 0;
  const deliveries = new Map<string, string>();
  const leases = new Set<string>();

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
    source: () => ({ branch: 'OP/union-m3-promise', base: baseSha }),
    localHost: 'captain-hq',
    git,
    room: () => ({ slots: Object.fromEntries(hostsList.map(h => [h, 1])), skipped: [] }),
    sleep: async () => {},
    remote: {
      leaseMs: 1,
      ready: async () => true,
      async run(_host, unit) {
        const isReview = unit.goal.includes(': review.');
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

  const units = ['research', 'make', 'make', 'verify', 'review'].map((role, i) => ({
    id: `u${i}`, role, goal: `${role} ${i}`,
  }));

  const result = await liveUnionImplementation(
    root,
    'PROMISE-KEPT-M5-HETERO-M3-PR-LAND',
    'M3 completion requires a verified landed PR',
    '',
    { units, ...(c.land !== undefined ? { land: c.land } : {}) },
    () => ({ policy: { ...unionImplPolicy(), live_enabled: true }, hosts: hostsList }),
    {
      share: () => c.share,
      branch: `promise-${c.name}`,
      ports: {
        now: () => 0,
        wait: async () => {},
        view: async () => ({
          number: c.pr,
          headRefOid: head,
          url: `https://example.invalid/repo/pull/${c.pr}`,
          state: landedCount > 0 ? 'MERGED' : 'OPEN',
          mergeCommit: landedCount > 0 ? { oid: head } : null,
        }),
        cheap: async () => ({ verdict: 'green', detail: 'synthetic cheap checks green' }),
        land: async () => {
          landedCount++;
          return { landed: [{ pr: c.pr, head, mergeSha: head }] };
        },
      },
      runnerPorts: {
        git,
        start,
        hosts: () => hostsList,
        clock: { now: () => nowMs, wait: async ms => { nowMs += ms; } },
        decompose: async () => units,
        brain: (_role, _i, level = 0) => ({ family: bodyKinds[level], model: `synthetic-${level}`, route: 'synthetic' } as ElanBrain),
        door: {
          async open(need, _brain, launch) {
            leases.add(need.lease);
            const handle = await launch();
            return 'refused' in handle ? handle : { body: handle.elan, host: handle.host, handle };
          },
          release(_organ, lease) { leases.delete(lease); },
        },
        pr: async () => { prsOpened++; return c.pr; },
        autopsy: async () => 'retry',
      },
    },
  );

  assert.ok('verbs' in result, 'Expected liveUnionImplementation receipt');
  const expectedHead = (5).toString(16).padStart(40, '0');
  const receipts = readFileSync(join(root, 'union-receipts.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));
  return { result, prsOpened, landedCount, expectedHead, receipts };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-M5-HETERO-M3-PR-LAND',
    title: 'M3 completion requires a verified landed PR even with land_pr:false or non-owner acceptance',
    async run(ctx) {
      // C1/E1: default land_pr: false opens a PR but never lands; must fail and never report PASS or ok:true.
      const defaultLandFalse = await runLiveCase(join(ctx.universeRoot, 'default-land-false'), {
        name: 'default-land-false',
        pr: 50411,
        share: 0,
        expectLanded: false,
      });
      assert.equal(defaultLandFalse.result.ok, false);
      assert.equal(defaultLandFalse.result.status, 'FAIL');
      assert.equal(defaultLandFalse.prsOpened, 1);
      assert.equal(defaultLandFalse.landedCount, 0);
      assert.equal(defaultLandFalse.result.pr, 50411);
      assert.equal(defaultLandFalse.result.acceptance?.landed, false);
      assert.match(defaultLandFalse.result.failure ?? '', /Union PR opened without landing/);
      const defaultRow = defaultLandFalse.receipts.find(r => r.kind === 'union-impl');
      assert.equal(defaultRow?.status, 'FAIL');

      // E1/U1: land: true with non-owner share (pr 50442 not owned at share 42) opens a PR without landing; must fail.
      const nonOwner = await runLiveCase(join(ctx.universeRoot, 'non-owner'), {
        name: 'non-owner',
        pr: 50442,
        land: true,
        share: 42,
        expectLanded: false,
      });
      assert.equal(nonOwner.result.ok, false);
      assert.equal(nonOwner.result.status, 'FAIL');
      assert.equal(nonOwner.prsOpened, 1);
      assert.equal(nonOwner.landedCount, 0);
      assert.equal(nonOwner.result.pr, 50442);
      assert.equal(nonOwner.result.acceptance?.landed, false);
      assert.match(nonOwner.result.failure ?? '', /Union PR opened without landing/);
      const nonOwnerRow = nonOwner.receipts.find(r => r.kind === 'union-impl');
      assert.equal(nonOwnerRow?.status, 'FAIL');

      // C1/U1: land: true with owner share (100) lands 1 PR and attributes it to the heterogeneous run.
      const landed = await runLiveCase(join(ctx.universeRoot, 'landed'), {
        name: 'landed',
        pr: 50413,
        land: true,
        share: 100,
        expectLanded: true,
      });
      assert.equal(landed.result.ok, true);
      assert.equal(landed.result.status, 'PASS');
      assert.equal(landed.prsOpened, 1);
      assert.equal(landed.landedCount, 1);
      assert.equal(landed.result.pr, 50413);
      assert.equal(landed.result.acceptance?.landed, true);
      assert.equal(landed.result.acceptance?.pr, 50413);
      assert.equal(landed.result.acceptance?.head, landed.expectedHead);
      assert.equal(landed.result.acceptance?.mergeSha, landed.expectedHead);
      assert.equal(landed.result.hosts, 2);
      assert.equal(landed.result.members.length, 5);
      // Two different kinds of body took part in this one landed change: four members of one kind and the reviewer of another.
      assert.deepEqual(landed.result.members.map(m => m.body).sort(), ['claude-acp', 'codex', 'codex', 'codex', 'codex']);
      const landedRow = landed.receipts.find(r => r.kind === 'union-impl');
      assert.equal(landedRow?.status, 'PASS');
      assert.equal(landedRow?.pr, 50413);
      assert.equal(landedRow?.acceptance?.mergeSha, landed.expectedHead);

      ctx.recorder.event('promise-kept.m5-hetero-m3-pr-land', {
        defaultStatus: defaultLandFalse.result.status,
        nonOwnerStatus: nonOwner.result.status,
        landedPr: landed.result.pr,
        mergeSha: landed.result.acceptance?.mergeSha,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 3,
        completed: 3,
        hints: 0,
        calls: 3,
        costUsd: 0,
        timeMs: 100,
      });
      return { ok: true };
    },
  },
];

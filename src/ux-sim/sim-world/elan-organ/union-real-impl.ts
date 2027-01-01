import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { runUnionImplementation } from '../../../kit/elan-organ/union-live.js';
import { parseGoalsText } from '../../../cli/fleet-cli.js';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-UNION-REAL-IMPL-RUN-V3-PROOF', title: 'Union remote CODE handoff and single publication',
  async run(ctx) {
    for (const fault of ['none', 'lost', 'missing', 'unmeasured', 'review', 'one-host', 'same-body', 'push-race', 'wrong-branch',
      ...['kind', 'branch', 'base', 'head', 'files', 'tests', 'tests.head', 'tests.command', 'tests.exitCode', 'tests.receipt'].map(field => `drop:${field}`)]) {
      const root = join(ctx.universeRoot, fault);
      const base = 'a'.repeat(40); let head = base; let serial = 0; let prs = 0; let autopsies = 0; let lost = false; let rejected = false;
      const delivered = new Map<string, { head: string; base: string; files: string[] }>();
      const leases = new Set<string>(); const heads = new Set([base]); const calls: string[][] = [];
      const git = (args: readonly string[]) => {
        calls.push([...args]);
        if (args[0] === 'push' && fault === 'push-race' && !rejected) { rejected = true; throw Error('non-fast-forward'); }
        if (args[0] === 'rev-parse') return head;
        if (args[0] === 'ls-remote') return `${delivered.get(args.at(-1)!)!.head}\t${args.at(-1)}`;
        if (args[0] === 'rev-list') return '1';
        if (args[0] === 'diff') return 'change.ts\0';
        if (args[0] === 'merge') heads.add(head = args.at(-1)!);
        return '';
      };
      const start = captainCodeStart(async () => { throw Error('unexpected local body'); }, {
        code: () => true, source: () => ({ branch: 'OP/union-sim', base }), localHost: 'captain', git, sleep: async () => {},
        room: () => ({ slots: { alpha: 1, beta: 1, gamma: 1 }, skipped: [] }),
        remote: { leaseMs: 1, ready: async () => true, async run(host, raw) {
          const unit = parseGoalsText(JSON.stringify([raw]))[0]!;
          assert.ok(unit.verb); assert.equal(unit.deliverable, unit.verb === 'make' ? 'code' : 'document');
          assert.ok(heads.has(unit.base!)); // members of one wave start before a neighbour's commit is merged
          if (fault === 'lost' && unit.verb === 'make' && !lost) { lost = true; return { state: 'lost', detail: 'host lost' }; }
          const sha = (++serial).toString(16).padStart(40, '0');
          const code = { kind: 'CODE' as const, branch: unit.branch!, base: unit.base!, head: sha, files: ['change.ts'],
            tests: { head: sha, command: 'bun test change.test.ts', exitCode: 0, receipt: 'PASS' } };
          if (fault === 'wrong-branch') code.branch = 'OP/unassigned-member';
          delivered.set(`refs/heads/${code.branch}`, code);
          const payload = JSON.parse(JSON.stringify(code));
          if (fault.startsWith('drop:tests.')) delete payload.tests[fault.slice('drop:tests.'.length)];
          else if (fault.startsWith('drop:')) delete payload[fault.slice('drop:'.length)];
          const reviewFail = fault === 'review' && raw.goal.includes(': review.');
          return { state: 'finished', envelope: { id: unit.id!, goal: unit.goal, lane: '', workerId: `body-${serial}`, left: [],
            ...(fault === 'unmeasured' ? {} : { measurement: { driver: 'child-harness', rss_mb: 1024, minutes: 60, source: 'synthetic' } }),
            state: reviewFail ? 'failed' : 'done', summary: reviewFail ? 'Review failed' : 'done', pid: serial, answeredBy: [{ provider: fault !== 'same-body' && raw.goal.includes(': review.') ? 'review-body' : 'make-body', model: 'synthetic' }], selectedBrain: { name: 'fixture', model: 'synthetic', provider: fault !== 'same-body' && raw.goal.includes(': review.') ? 'review-body' : 'make-body', billing: 'subscription' },
            ...(unit.deliverable === 'document' ? { reply: 'Completed the requested review or investigation.' } : fault === 'missing' ? {} : { code: payload }) } };
        } },
      });
      const result = await runUnionImplementation(root, 'fixture-cell', 'A small change', {
        git, start, decompose: async () => ['research', 'make', 'make', 'verify', 'review'].map((role, i) => ({ id: `u${i}`, role, goal: role })),
        brain: role => ({ family: role === 'review' ? 'review-body' : 'make-body', route: 'synthetic', model: 'synthetic' } as ElanBrain),
        door: { async open(need, _brain, launch) { leases.add(need.lease); const handle = await launch();
          return 'refused' in handle ? handle : { body: handle.elan, host: fault === 'one-host' ? 'alpha' : handle.host, handle }; },
          release(_organ, lease) { leases.delete(lease); } },
        accept: async (pr, head) => ({ pr, head, url: `https://example.invalid/repo/pull/${pr}`, mergeSha: head, checks: 'synthetic acceptance', landed: true }),
        pr: async () => { prs++; return 42; }, autopsy: async () => { autopsies++; return 'recover'; },
      }, `sim-${fault.replace(/[:.]/g, '-')}`);
      const success = ['none', 'lost', 'push-race'].includes(fault);
      assert.equal(result.ok, success, JSON.stringify(result)); 
      // Work that passed the union's own check is kept as an ordinary PR even when its review or its spread falls short.
      const partial = ['review', 'same-body'].includes(fault);
      assert.equal(result.status, success ? 'PASS' : partial ? 'PARTIAL' : 'FAIL', fault); assert.equal(prs, success || partial ? 1 : 0, fault); assert.equal(leases.size, 0);
      const receipts = readFileSync(join(root, 'union-receipts.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
      assert.equal(receipts.length, 1); assert.equal(receipts[0].kind, 'union-impl');
      if (success) { assert.equal(result.verbs.filter(v => v.ok).length, 5); assert.ok(result.hosts >= 2);
        assert.deepEqual(receipts[0].memberBodies, { 'child-harness': 5 });
        assert.equal(receipts[0].members.filter((m: { member?: string }) => m.member === 'child-harness').length, 5); }
      if (!success || fault === 'lost') assert.ok(autopsies > 0);
      if (fault === 'missing' || fault === 'wrong-branch' || fault.startsWith('drop:')) assert.equal(result.next, 'needs-human');
      if (fault === 'push-race') assert.ok(calls.some(c => c[0] === 'rebase'));
      assert.ok(!calls.flat().includes('--force'));
      ctx.recorder.event('union.implementation', { fault, status: result.status, prs, autopsies });
    }
    return { ok: true };
  },
}];

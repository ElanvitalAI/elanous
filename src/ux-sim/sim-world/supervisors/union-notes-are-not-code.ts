import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';

// UNION-NOTES-ARE-NOT-CODE — report-only union members finish without entering a PR.
import { join } from 'node:path';
import { runUnionImplementation, type UnionImplPorts } from '../../../kit/elan-organ/union-impl.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const base = '1111111111111111111111111111111111111111';
const head = '2222222222222222222222222222222222222222';
const report = (role: string) => ({
  apiVersion: 'elanous/elan-artifact@1' as const, id: `report.${role}`, kind: 'doc' as const,
  title: `${role} report`, path: `reports/${role}.artifact.json`,
  producedBy: { elan: 'sim-child', template: 'union-report', role }, version: 1,
  facts: { result: 'validated', head, base },
});

function port(overrides: { report: boolean; makeCode: boolean }) {
  const calls: string[][] = [];
  const receipts: unknown[] = [];
  let currentHead = base;
  const hostFor = (id: string) => id.includes('research-0') ? 'sim-host-a' : id.includes('research-1') ? 'sim-host-b' : id.includes('make') ? 'sim-host-c' : id.includes('verify') ? 'sim-host-d' : 'sim-host-e';
  const roles = ['research', 'research', 'make', 'verify', 'review'];
  const units = roles.map((role, i) => ({ id: `member-${role}-${i}`, role, verb: role === 'make' ? 'make' : role, body: 'child', files: [] as string[], goal: 'union goal', index: i }));
  const git = (args: readonly string[]) => {
    calls.push([...args]);
    if (args[0] === 'rev-parse') return currentHead;
    if (args[0] === 'merge') { currentHead = head; return ''; }
    if (args[0] === 'rev-list') return '1';
    if (args[0] === 'diff') return args.includes(head) ? 'src/change.ts\0' : '';
    if (args[0] === 'remote') return 'origin';
    if (args[0] === 'ls-remote') return `${head}\trefs/heads/member-make`;
    return '';
  };
  const p: any = {
    decompose: async () => units,
    git,
    hosts: () => ['sim-host-a', 'sim-host-b', 'sim-host-c', 'sim-host-d', 'sim-host-e'],
    payer: (value: string) => value,
    brain: (_role: string, index: number) => ({ model: 'sim-model', provider: 'sim', tier: 'test', route: `sim-route-${index}`, family: 'sim' }),
    door: { open: async (need: any, _brain: any, start: any) => {
      const handle = await start();
      if ('refused' in handle) return handle;
      return { body: 'child', host: hostFor(need.units[0]), handle };
    }, release: () => undefined },
    start: async (request: any) => {
      const unit = request.units[0];
      const isMake = unit.role === 'make';
      const artifacts = !isMake && overrides.report ? [report(unit.role)] : [];
      const end: any = {
        verdict: 'done', reason: 'done', pid: 100, selectedBrain: 'sim-model', selectedBrainMeasured: true,
        brainMeasured: true, gbHours: 0, bodyKind: isMake ? 'codex' : 'claude', host: 'sim-host-a', artifacts,
      };
      if (isMake && overrides.makeCode) end.code = {
        kind: 'CODE', branch: 'member-make', base, head, files: ['src/change.ts'],
        tests: { head, command: 'bun test src/change.test.ts', exitCode: 0, receipt: 'green' },
      };
      return { done: Promise.resolve(end), stop() {}, made: () => undefined };
    },
    accept: async (value: any) => { receipts.push(value); return { pr: value, head, url: `https://sim.example/pull/${value}`, checks: 'green', landed: true, mergeSha: head }; },
    pr: async () => { calls.push(['pr']); return 42; },
    autopsy: async (reason: string) => reason,
    now: () => 1700000000000,
    stage: async () => undefined,
  };
  return { p, calls, receipts };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNION-NOTES-ARE-NOT-CODE',
  title: 'Report receipts finish non-making union members without entering PRs',
  async run(ctx) {
    const accepted = port({ report: true, makeCode: true });
    const result = await runUnionImplementation(ctx.universeRoot, ctx.scenarioId, 'union goal', accepted.p, 'sim-report-run');
    const receiptText = await Bun.file(join(ctx.universeRoot, 'union-receipts.jsonl')).text();
    const reportDone = result.ok === true && receiptText.includes('report.research') && receiptText.includes('report.verify') && receiptText.includes('report.review');
    const reportStayedOutOfPr = !accepted.calls.some(args => args[0] === 'pr' && args.some(arg => arg.includes('report.')));

    const noReport = port({ report: false, makeCode: true });
    const noReportResult = await runUnionImplementation(ctx.universeRoot, ctx.scenarioId, 'union goal', noReport.p, 'sim-no-report-run');
    const noReportRejected = noReportResult.ok === false && noReportResult.failure?.includes('Missing report receipt') === true;

    const noCode = port({ report: true, makeCode: false });
    const noCodeResult = await runUnionImplementation(ctx.universeRoot, ctx.scenarioId, 'union goal', noCode.p, 'sim-no-code-run');
    const makeRejected = noCodeResult.ok === false && noCodeResult.failure?.includes('Invalid CODE range') === true;

    ctx.recorder.event('union-report-receipt', { reportDone, reportStayedOutOfPr, noReportRejected, makeRejected });
    if (!reportDone) return simWorldFailure(`report-only member was not done with a preserved union receipt: ${JSON.stringify({ result, receiptText })}`, 'reportDone === true');
    if (!reportStayedOutOfPr) return simWorldFailure('report receipt entered the PR path', 'reportStayedOutOfPr === true');
    if (!noReportRejected) return simWorldFailure('validation without a report was accepted', 'noReportRejected === true');
    if (!makeRejected) return simWorldFailure('make without a code commit was accepted', 'makeRejected === true');
    {
    const base = 'a'.repeat(40), made = 'b'.repeat(40), report = 'Verification found no issues.';
    const units = ['research', 'make', 'make', 'verify', 'review'].map((role, i) => ({ id: `u${i}`, role, goal: role }));
    for (const mode of ['success', 'missing-report', 'missing-commit'] as const) {
      let head = base, serial = 0, merges = 0, prHead = '';
      const root = join(ctx.universeRoot, mode);
      const git: UnionImplPorts['git'] = args => {
        if (args[0] === 'rev-parse') return head;
        if (args[0] === 'ls-remote') return `${made}\t${args.at(-1)}`;
        if (args[0] === 'rev-list') return '1';
        if (args[0] === 'diff') return 'change.ts\0';
        if (args[0] === 'merge') { merges++; head = made; }
        return '';
      };
      const ports: UnionImplPorts = {
        git, decompose: async () => units,
        brain: role => ({ family: role === 'review' ? 'reviewer' : 'maker', model: 'model', route: `${role}-route` } as ElanBrain),
        start: async request => {
          const unit = request.units[0]!, role = request.role, pid = ++serial;
          const avoid = new Set(unit.avoidHosts ?? []);
          const host = ['host-a', 'host-b', 'host-c', 'host-d', 'host-e'].find(h => !avoid.has(h))!;
          const code = { kind: 'CODE' as const, branch: 'member', base: unit.base!, head: mode === 'missing-commit' ? unit.base! : made,
            files: ['change.ts'], tests: { head: mode === 'missing-commit' ? unit.base! : made, command: 'test', exitCode: 0, receipt: 'pass' } };
          return { elan: 'fake-worker', host, done: Promise.resolve({ verdict: 'done' as const, reason: '', artifacts: [], pid,
            bodyKind: role === 'review' ? 'reviewer' : 'maker', selectedBrain: 'model', gbHours: 1,
            ...(role === 'make' ? { code } : { report: mode === 'missing-report' && role === 'verify' ? undefined : { kind: 'REPORT' as const, text: report } }) }) };
        },
        door: { open: async (_need, _brain, launch) => { const handle = await launch(); return 'refused' in handle ? handle : { body: handle.elan, host: handle.host, handle }; }, release() {} },
        stage: async () => {}, autopsy: async () => 'needs-human',
        pr: async () => { prHead = head; return 42; },
        accept: async (pr, acceptedHead) => ({ pr, head: acceptedHead, url: 'https://example.test/pull/42', checks: 'green', landed: true, mergeSha: acceptedHead }),
      };
      const result = await runUnionImplementation(root, 'UNION-NOTES-ARE-NOT-CODE', 'Synthetic', ports, `scene-${mode}`);
      const saved = JSON.parse(readFileSync(join(root, 'union-receipts.jsonl'), 'utf8').trim().split('\n').at(-1)!);
      if (mode === 'success') {
        assert.equal(result.status, 'PASS');
        assert.equal(result.verbs.find(v => v.role === 'verify')?.ok, true);
        assert.equal(saved.verbs.find((v: { role: string }) => v.role === 'research').report.text, 'Verification found no issues.');
        assert.equal(saved.verbs.find((v: { role: string }) => v.role === 'verify').report.text, 'Verification found no issues.');
        assert.equal(saved.verbs.find((v: { role: string }) => v.role === 'review').report.text, 'Verification found no issues.');
        assert.equal(saved.verbs.filter((v: { role: string }) => v.role !== 'make').every((v: { commit?: string }) => v.commit === undefined), true);
        assert.equal(merges, 2);
        assert.equal(prHead, made);
      } else if (mode === 'missing-report') {
        assert.equal(result.ok, false);
        assert.equal(result.verbs.some(v => v.role === 'verify' && v.ok), false);
        assert.match(result.failure!, /Missing member report/);
      } else {
        assert.equal(result.ok, false);
        assert.equal(result.verbs.some(v => v.role === 'make' && v.ok), false);
        assert.equal(merges, 0);
      }
    }
    ctx.recorder.event('union.notes', { ok: true });
    }
    return { ok: true };
  },
}];

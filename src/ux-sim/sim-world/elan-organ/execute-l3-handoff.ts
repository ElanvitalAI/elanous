import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unionMemberStart } from '../../../kit/elan-organ/union-members.js';
import type { LiveElanRequest } from '../../../kit/elan-organ/live.js';
import { loadHeteroBodyContract, verifyHandoffManifest, writeHandoffManifest } from '../../../kit/hetero-body/contract.js';
import type { BodyFact } from '../../../worker/fleet-pool.js';
import type { SimWorldScenario } from '../types.js';

const cases = [
  ['GOAL-SUBAGENT-VERB-EXECUTE-L3-HANDOFF-PROOF', 'happy'],
  ['SUBAGENT-EXECUTE-L3-UNAVAILABLE', 'unavailable'],
  ['SUBAGENT-EXECUTE-L1-REPAIR', 'repair'],
  ['SUBAGENT-EXECUTE-REPAIR-EXHAUSTED', 'exhausted'],
  ['SUBAGENT-EXECUTE-ADMISSION-REPAIR', 'admission'],
  ['SUBAGENT-EXECUTE-MISSING-RECEIPT-REPAIR', 'missing'],
  ['SUBAGENT-EXECUTE-CORRUPT-RECEIPT-REPAIR', 'corrupt'],
] as const;

const individualScenarios: readonly SimWorldScenario[] = cases.map(([id, mode]) => ({
  id, title: `${mode === 'happy' ? 'L1' : 'L2 edge'}: execute handoff ${mode}`,
  async run(ctx) {
    try {
    const root = join(ctx.universeRoot, id); mkdirSync(root, { recursive: true });
    const contract = loadHeteroBodyContract();
    const publish = (node: string, body: string, text: string) => {
      const source = join(root, node); mkdirSync(source);
      writeFileSync(join(source, 'receipt.txt'), text);
      writeFileSync(join(source, 'receipt.artifact.json'), JSON.stringify({ apiVersion: 'elanous/elan-artifact@1',
        id: 'fixture.receipt', kind: 'doc', title: 'Synthetic execution receipt', path: 'receipt.txt',
        producedBy: { elan: 'fixture', template: 'fixture', role: body }, version: 1, facts: {} }));
      const result = writeHandoffManifest(contract, { node, body, sourceDir: source, artifactsDir: root, files: ['receipt.txt'] });
      assert.ok(result.ok, JSON.stringify(result));
      return { artifactsDir: root, manifestPath: result.manifestPath, manifestSha256: result.manifestSha256 };
    };
    const plan = publish('plan', 'subagent', 'Apply the synthetic action; inspect before repair.');
    const rows: Record<string, unknown>[] = [], opened: string[] = [];
    const bodies: BodyFact[] = [
      { id: 'fixture-subagent', host: 'fixture-host', kind: 'in-process', universe: 'test', online: true,
        ramFreeMb: 60000, ramTotalMb: 64000, cpus: 16 },
      { id: 'fixture-l3', host: 'fixture-host', kind: 'child-harness', universe: 'test', online: mode !== 'unavailable' && mode !== 'admission',
        ramFreeMb: 60000, ramTotalMb: 64000, cpus: 16 },
      ...(mode === 'admission' ? [{ id: 'fixture-pod', host: 'fixture-host', kind: 'pod' as const, universe: 'test', online: true,
        ramFreeMb: 60000, ramTotalMb: 64000, cpus: 16 }] : []),
    ];
    let clock = 1000, reads = 0;
    let queued!: () => void;
    const waiting = new Promise<void>(resolve => { queued = resolve; });
    const start = unionMemberStart({
      world: { bodies: () => bodies, account: () => ({ concurrency: null, factor: 1 }), now: () => clock, store: key => key },
      // Even a planner requesting an in-process light body must be promoted for execute.
      admit: () => ({ universe: 'test', payer: null, shape: 'light', bodies: mode === 'admission' ? ['child-harness'] : ['in-process', 'child-harness'] }),
      execute: { plan: async () => plan, async verify(snapshot) {
        assert.equal(snapshot.level, 'L1');
        assert.deepEqual(Object.keys(snapshot).sort(), ['files', 'level', 'read']);
        assert.equal(snapshot.read('../outside'), undefined);
        reads++;
        return { ok: snapshot.read('receipt.txt') === 'applied', reason: 'Synthetic action postcondition' };
      } },
      async open(req, body) {
        opened.push(body.kind);
        if (mode === 'admission') return { elan: 'forbidden-pod', done: Promise.resolve({ verdict: 'failed', reason: 'unexpected pod', artifacts: [] }) };
        assert.equal(body.kind, 'child-harness');
        assert.ok(req.executeHandoff);
        const received = req.executeHandoff;
        const checked = verifyHandoffManifest(contract, received.plan.artifactsDir, received.plan.manifestPath, received.plan.manifestSha256);
        assert.ok(checked.ok && checked.outcome === 'ready');
        assert.equal(received.attempt, opened.length - 1);
        if (received.attempt && mode !== 'missing' && mode !== 'corrupt') {
          assert.equal(received.repair, 'Synthetic action postcondition');
          assert.ok(received.prior);
        }
        const bad = mode === 'exhausted' || mode === 'repair' && received.attempt === 0;
        const handoff = publish(`result-${received.attempt}`, 'child-harness', bad ? 'not-applied' : 'applied');
        const resultHandoff = mode === 'missing' ? undefined : mode === 'corrupt' ? { ...handoff, manifestSha256: '0'.repeat(64) } : handoff;
        return { elan: `fixture-${opened.length}`, done: Promise.resolve({ verdict: 'done', reason: 'L3 receipt', artifacts: [], handoff: resultHandoff }) };
      },
      record(row) {
        rows.push(row); ctx.recorder.event(String(row.kind), row);
        if (row.kind === 'union.member.wait') queued();
      },
    });
    const request = { organ: 'fixture-organ', lease: 'execute', role: 'execute', template: 'fixture',
      units: [{ id: 'action', verb: 'execute', goal: 'Synthetic action' }], goal: 'Synthetic execute goal', lane: null,
      brain: { route: 'fixture', family: 'fixture', channel: 'fixture', model: 'fixture', why: 'sim', skipped: [] } } as unknown as LiveElanRequest;
    const opening = start(request);
    if (mode === 'admission') {
      await Promise.race([waiting, opening]);
      const observed = opened.length;
      clock = Number.MAX_SAFE_INTEGER;
      await opening;
      assert.equal(observed, 0, `Only child-harness was admitted: expected 0 opens, observed ${observed} opens`);
      assert.ok(rows.some(row => row.kind === 'union.member.wait' && typeof row.reason === 'string' && row.reason.length));
      return { ok: true };
    }
    if (mode === 'unavailable') {
      await waiting;
      assert.equal(opened.length, 0);
      assert.ok(rows.some(row => row.kind === 'union.member.wait' && typeof row.reason === 'string' && row.reason.length));
      // Advance the synthetic world beyond the queue deadline. No L2 fallback and no leaked timer.
      clock = Number.MAX_SAFE_INTEGER;
      const refused = await opening;
      assert.ok('refused' in refused);
      assert.equal(opened.length, 0);
      return { ok: true };
    }
    const handle = await opening; assert.ok(!('refused' in handle));
    const end = await handle.done;
    if (mode === 'missing' || mode === 'corrupt') {
      assert.equal(opened.length, 1, `${mode} result receipt must not reopen L3: expected 1 open, observed ${opened.length} opens`);
      assert.equal(end.verdict, 'failed');
      assert.equal(reads, 0);
      assert.equal(rows.filter(r => r.kind === 'execute.repair').length, 0);
      return { ok: true };
    }
    assert.equal(end.verdict, mode === 'exhausted' ? 'failed' : 'done');
    const attempts = mode === 'happy' ? 1 : 2;
    assert.equal(opened.length, attempts);
    assert.equal(reads, attempts);
    assert.equal(rows.filter(r => r.kind === 'execute.handoff').length, attempts);
    assert.equal(rows.filter(r => r.kind === 'execute.receipt').length, attempts);
    assert.equal(rows.filter(r => r.kind === 'execute.verify' && r.level === 'L1').length, attempts);
    assert.equal(rows.filter(r => r.kind === 'execute.repair').length, attempts - 1);
    return { ok: true };
    } catch (error) {
      if (error instanceof assert.AssertionError) return { ok: false, diff: error.message };
      throw error;
    }
  },
}));

// Contract scene combines the actual union-path cases; each child asserts its own named outcome.
export const simWorldScenarios: readonly SimWorldScenario[] = [...individualScenarios, {
  id: 'SUBAGENT-VERB-EXECUTE-L3-HANDOFF-REPAIR',
  title: 'L1: execute admission and receipt repair',
  async run(ctx) {
    for (const scene of individualScenarios) {
      const result = await scene.run(ctx);
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];

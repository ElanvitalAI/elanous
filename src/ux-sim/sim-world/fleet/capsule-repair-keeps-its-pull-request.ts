import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { liveShipToHq, nodePregate } from '../../../kit/fleet-conductor/graph-nodes.js';
import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { world } from './repair-goals-go-to-subagents.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPSULE-REPAIR-KEEPS-ITS-PULL-REQUEST',
  title: 'A no-slot capsule sends a repair to the same pull request',
  async run(ctx) {
    const previous = getTestStateRoot();
    setTestStateRoot(join(ctx.universeRoot, 'state-root'));
    try {
      const w = await world(join(ctx.universeRoot, 'repair'), { 42: { branch: 'fleet/part-42' } });
      w.policy.yield.subagentCodeMax = 0;
      w.deps().ports.typecheckSlot = () => false;
      const before = w.tip('fleet/part-42');
      const [launch] = w.placed();
      if (!launch) return simWorldFailure('repair not placed', w.log());
      const body = await w.capsuleBody(launch);
      const repairLedger = join(w.state, 'loop-agents/fleet-conductor/ledger.json');
      const beforeGate = JSON.parse(readFileSync(repairLedger, 'utf8'));
      beforeGate.pregates['42'] = { pr: 42, head: before, state: 'red', tried: [], requeues: 0, at: w.deps().now.toISOString() };
      writeFileSync(repairLedger, JSON.stringify(beforeGate));
      await w.harvest();
      const starts: { pr: number; head: string }[] = [];
      w.deps().ports.pregateFacts = () => ({ cpus: 32, load1: 0, ramFreeMb: 65536 });
      w.deps().ports.pregateStart = pr => { starts.push({ pr, head: w.tip('fleet/part-42') }); return { ok: true, detail: 'sim' }; };
      nodePregate(w.deps());
      const gate = JSON.parse(readFileSync(repairLedger, 'utf8')).pregates as Record<string, { pr: number; state: string }>;
      const observed = { state: body.envelope.state, grew: w.grew(before, 'fleet/part-42'), branches: w.heads(), pr: w.row().ship?.pr, head: w.row().ship?.head === w.tip('fleet/part-42'), pregate: Object.values(gate).map(r => [r.pr, r.state]), starts: starts.map(r => [r.pr, r.head === w.tip('fleet/part-42')]), noTypecheck: !existsSync(w.at('typecheck-asked')), cleaned: !body.worktrees.includes(body.cwd) };
      const expected = { state: 'done', grew: true, branches: ['fleet/part-42', 'main'], pr: 42, head: true, pregate: [[42, 'running']], starts: [[42, true]], noTypecheck: true, cleaned: true };
      ctx.recorder.event('repair', { expected, observed, summary: body.envelope.summary, log: w.log() });
      const configure = (a: typeof w) => { a.policy.yield.subagentCodeMax = 0; a.deps().ports.typecheckSlot = () => false; };
      const moved = await world(join(ctx.universeRoot, 'moved'), { 42: { branch: 'fleet/part-42' } });
      configure(moved);
      const [m] = moved.placed();
      if (!m) return simWorldFailure('moved repair not placed', moved.log());
      const mb = await moved.capsuleBody(m);
      moved.push('fleet/part-42', 'src/shared.py', 'other head\n');
      const theirs = moved.tip('fleet/part-42');
      await moved.harvest();
      const retried = moved.placed()[0];
      const movedGot = { state: mb.envelope.state, unchanged: moved.tip('fleet/part-42') === theirs, retry: retried?.env.ELANOUS_REPAIR_HEAD === theirs };
      const movedWant = { state: 'done', unchanged: true, retry: true };
      ctx.recorder.event('head-moved', { expected: movedWant, observed: movedGot, log: moved.log() });
      const pr = { 42: { branch: 'fleet/part-42', state: 'OPEN' } };
      const closed = await world(join(ctx.universeRoot, 'closed'), pr);
      configure(closed);
      const old = closed.tip('fleet/part-42'), [c] = closed.placed();
      if (!c) return simWorldFailure('closed repair not placed', closed.log());
      const cb = await closed.capsuleBody(c);
      pr[42].state = 'CLOSED';
      await closed.harvest();
      const closedGot = { state: cb.envelope.state, unchanged: closed.tip('fleet/part-42') === old, refused: /closed|no longer open/i.test(closed.log()) };
      const closedWant = { state: 'done', unchanged: true, refused: true };
      ctx.recorder.event('closed', { expected: closedWant, observed: closedGot, log: closed.log() });
      const fresh = await world(join(ctx.universeRoot, 'fresh'), {}, ['BUILD-ONE']);
      configure(fresh);
      const ledgerFile = join(fresh.state, 'loop-agents/fleet-conductor/ledger.json');
      const ledger = JSON.parse(readFileSync(ledgerFile, 'utf8'));
      Object.assign(ledger.goals['BUILD-ONE'], { kind: 'implement', goal: 'Implement the part.', title: 'Implement the part.' });
      writeFileSync(ledgerFile, JSON.stringify(ledger));
      let drafts = 0;
      const gh: NonNullable<Parameters<typeof liveShipToHq>[3]> = (args) => ({ ok: true, stdout: Buffer.from(args[1] === 'create' ? (drafts++, 'https://example.invalid/repo/pull/99\n') : '[]'), stderr: Buffer.alloc(0), exitCode: 0, maybeTruncated: false });
      fresh.deps().ports.shipToHq = input => liveShipToHq(input, fresh.policy, fresh.at('hq'), gh);
      const [f] = fresh.placed();
      if (!f) return simWorldFailure('implementation not placed', fresh.log());
      const fb = await fresh.capsuleBody(f);
      await fresh.harvest();
      const freshGot = { state: fb.envelope.state, drafts, pr: fresh.row().ship?.pr };
      const freshWant = { state: 'done', drafts: 1, pr: 99 };
      ctx.recorder.event('implementation', { expected: freshWant, observed: freshGot, log: fresh.log() });
      return JSON.stringify([observed, movedGot, closedGot, freshGot]) === JSON.stringify([expected, movedWant, closedWant, freshWant])
        ? { ok: true } : simWorldFailure('capsule repair contract differs', JSON.stringify({ expected, observed, movedWant, movedGot, movedLog: moved.log(), closedWant, closedGot, closedLog: closed.log(), freshWant, freshGot, freshBody: fb.envelope.summary, freshLog: fresh.log(), body: body.envelope.summary, log: w.log() }));
    } finally { setTestStateRoot(previous ?? null); }
  },
}];

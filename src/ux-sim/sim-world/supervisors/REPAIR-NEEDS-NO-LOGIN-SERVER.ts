import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { readHolds, setHold } from '../../../land-graph/land-graph.js';
import { liveShipToHq } from '../../../kit/fleet-conductor/graph-nodes.js';
import { repairHeadWhyReader } from '../../../kit/fleet-conductor/light-repair.js';
import { world } from '../fleet/repair-goals-go-to-subagents.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-NEEDS-NO-LOGIN-SERVER', title: 'A login-free repair continues another seat’s pull request without pushing its branch',
  async run(ctx) {
    const previous = getTestStateRoot(), root = ctx.universeRoot;
    setTestStateRoot(join(root, 'test-state'));
    try {
      const observe: Record<string, unknown> = {};
      for (const mode of ['success', 'failure', 'moved', 'race'] as const) {
        const w = await world(join(root, mode), { 42: { branch: 'seat/feature' } });
        const ports = w.deps().ports, old = w.tip('seat/feature'), actions: string[] = [];
        ports.githubLogin = () => false;
        ports.headTimes = heads => new Map(heads.map(head => [head, Date.parse('2026-12-20T00:00:00Z')]));
        ports.branchWork = () => null;
        setHold(w.state, 42, 'waiting for a release', 'DIRECTOR', new Date('2026-12-20T00:00:00Z'));
        let opened = false, closed = false, createdBody = '';
        const gh = ((args: string[]) => {
          actions.push(args.slice(0, 2).join(' '));
          if (args[0] === 'pr' && args[1] === 'create') {
            createdBody = args[args.indexOf('--body') + 1]!;
            if (mode === 'failure') return { ok: false, exitCode: 1, stdout: Buffer.from(''), stderr: Buffer.from('failed'), maybeTruncated: false };
            opened = true;
            if (mode === 'moved') w.push('seat/feature', 'src/part.py', 'owner moved\n');
            return { ok: true, exitCode: 0, stdout: Buffer.from('https://example.invalid/o/r/pull/99\n'), stderr: Buffer.from(''), maybeTruncated: false };
          }
          return { ok: false, exitCode: 1, stdout: Buffer.from(''), stderr: Buffer.from('unexpected'), maybeTruncated: false };
        }) as typeof import('../../../git-fs/gh-cli.js').runGhCliWithResult;
        ports.prComment = (_pr, body) => { actions.push(`comment ${body}`); return true; };
        ports.closeProposal = () => { actions.push('close'); closed = true; if (mode === 'race') w.push('seat/feature', 'src/part.py', 'owner raced close\n'); return true; };
        ports.reopenProposal = () => { actions.push('reopen'); closed = false; return true; };
        ports.shipToHq = input => liveShipToHq(input, w.policy, w.at('hq'), gh);
        const [placed] = w.placed();
        if (placed) { w.answer(placed, 'src/part.py'); await w.harvest(); }
        const holds = readHolds(w.state);
        observe[mode] = { kind: placed?.kind ?? null, target: placed?.goals[0]?.gatewayRepair?.proposal ?? null, opened, closed,
          body: createdBody.split('\n')[0], hold: holds['99']?.reason ?? null, actions, ownerUnchanged: w.tip('seat/feature') === old,
          proposalExists: w.heads().some(b => b.startsWith('fleet/proposal-42-')), status: w.row().status, why: w.row().why };
      }
      const w = await world(join(root, 'line'), { 1: { branch: 'fleet/a' }, 2: { branch: 'fleet/b', file: 'src/auth/session.py' }, 3: { branch: 'seat/recent' } });
      const ports = w.deps().ports; ports.githubLogin = () => false; ports.branchWork = () => null;
      ports.headTimes = heads => new Map(heads.map(head => [head, Date.parse('2026-12-22T23:00:00Z')]));
      const placed = w.placed();
      for (let i = 0; i < 4; i++) w.placed();
      observe.line = { placed: placed.flatMap(p => p.goals.map(g => g.id)), guarded: w.row('LAND-REPAIR-2').notLight, recent: w.row('LAND-REPAIR-3').notLight };
      const whyWorld = await world(join(root, 'reasons'), { 10: { branch: 'fleet/title' }, 11: { branch: 'fleet/check' }, 12: { branch: 'fleet/silent' } });
      const wp = whyWorld.deps().ports; wp.githubLogin = () => false; wp.repairWhy = () => null;
      const ledgerFile = join(whyWorld.deps().dir, 'ledger.json'), ledger = JSON.parse(readFileSync(ledgerFile, 'utf8'));
      for (const row of Object.values(ledger.goals) as { goal: string; title: string }[]) { row.goal = 'Task: investigate'; row.title = 'unspecified'; }
      ledger.goals['LAND-REPAIR-10'].title = 'proof only: CELL asks for a repair';
      writeFileSync(ledgerFile, JSON.stringify(ledger));
      const seat = join(root, 'receipt-seat'), head = whyWorld.tip('fleet/check');
      const receipt = join(seat, 'RES/evidence/PREGATE-RED', `11-${head.slice(0, 12)}-spot`);
      mkdirSync(receipt, { recursive: true });
      writeFileSync(join(receipt, 'receipt.json'), JSON.stringify({ pr: 11, head, host: 'spot', mode: 'light', status: 'RED', mergedOk: true, focused: [], steps: [{ name: 'focused', exit: 1 }] }));
      wp.repairHeadWhy = repairHeadWhyReader(whyWorld.state, seat);
      for (let i = 0; i < 5; i++) whyWorld.placed();
      observe.reasons = { placed: whyWorld.launches.flatMap(x => x.goals.map(g => g.id)), silent: whyWorld.row('LAND-REPAIR-12').notLight };
      ctx.recorder.event('repair-no-login', observe);
      const reasons = observe.reasons as { placed: string[]; silent?: string };
      const a = observe.success as any, b = observe.failure as any, c = observe.moved as any, race = observe.race as any, l = observe.line as any;
      const ok = reasons.placed.includes('LAND-REPAIR-10') && reasons.placed.includes('LAND-REPAIR-11') && !reasons.placed.includes('LAND-REPAIR-12') && /no task/.test(reasons.silent ?? '') && a.kind === 'subagent' && !!a.target && a.opened && a.closed && a.body === 'Continues #42.' && a.hold === 'waiting for a release' && a.ownerUnchanged && a.actions.indexOf('pr create') < a.actions.indexOf('close') &&
        b.kind === 'subagent' && !b.opened && !b.closed && b.ownerUnchanged && b.proposalExists && c.opened && !c.closed && c.proposalExists && !c.ownerUnchanged && /moved/.test(c.why) && race.opened && !race.closed && race.actions.includes('reopen') && /moved/.test(race.why) &&
        l.placed.includes('LAND-REPAIR-1') && !l.placed.includes('LAND-REPAIR-2') && !l.placed.includes('LAND-REPAIR-3') && /security/.test(l.guarded ?? '') && /owner/.test(l.recent ?? '');
      return ok ? { ok: true } : simWorldFailure('repair placement or continuation differs', JSON.stringify(observe));
    } finally { setTestStateRoot(previous ?? null); }
  },
}];

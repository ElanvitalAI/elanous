import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-52087',
  title: 'A conflicting contract row rejects only its own cell',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const problems: string[] = [];
    for (const kind of ['edge', 'event'] as const) {
      const root = join(ctx.universeRoot, kind), version = '0.0.1';
      mkdirSync(join(root, 'release', version), { recursive: true });
      writeFileSync(join(root, 'release', version, 'checklist.json'), JSON.stringify({ version, items: [], history: [] }));
      const cli = (args: string[]) => spawnElanousSync(['--config-dir', root, 'release', 'checklist', ...args], {
        stateDir: root, bin: join(repo, 'bin/elanous.mjs'), cwd: repo, encoding: 'utf8', timeout: 60_000, env: { ...process.env, ELANOUS_TRACK: 'OP' },
      });
      const proof = { kind: 'sim', ref: 'supervisors/COREFIX-52087', status: 'new' };
      const contract = (edge: string, event: string) => ({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
        core: [{ id: 'C1', claim: 'The original contract is satisfied', security4: 'none', proof }],
        edges: [{ id: 'E1', case: edge, expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event, proof }] });
      const original = contract('The first edge stays intact', 'The first event stays intact');
      const other = contract(kind === 'edge' ? 'A different first edge' : original.edges[0]!.case,
        kind === 'event' ? 'A different first event' : original.universe[0]!.event);
      const batch = join(root, 'batch.jsonl');
      writeFileSync(batch, [original, other].map((c, i) => JSON.stringify({ id: `CELL-${i ? 'B' : 'A'}`, title: `Cell ${i}`, priority: 'P1', done: 'The contract is satisfied', contract: c })).join('\n') + '\n');
      const added = cli(['add-bulk', '--version', version, '--file', batch, '--json']);
      const amended = { ...original, core: [...original.core, { id: 'C2', claim: 'The amended contract is satisfied', security4: 'none', proof }] };
      const file = join(root, 'amend.json');
      writeFileSync(file, JSON.stringify(amended));
      const result = cli(['set', 'CELL-A', 'CELL-B', '--version', version, '--contract', file, '--reason', 'review']);
      const listed = cli(['list', '--version', version, '--json']);
      let a: string[] = [], b: string[] = [], bEdge = '', bEvent = '';
      try {
        const board = JSON.parse(String(listed.stdout)) as { items: { id: string; contract: { core: { id: string }[]; edges: { case: string }[]; universe: { event: string }[] } }[] };
        a = board.items.find(x => x.id === 'CELL-A')?.contract.core.map(x => x.id) ?? [];
        const bContract = board.items.find(x => x.id === 'CELL-B')?.contract;
        b = bContract?.core.map(x => x.id) ?? [];
        bEdge = bContract?.edges[0]?.case ?? '';
        bEvent = bContract?.universe[0]?.event ?? '';
      } catch { /* report unreadable state below */ }
      const actual = `add=${added.status}, exit=${result.status}, A=${a.join(',') || 'missing'}, B=${b.join(',') || 'missing'}, B-edge=${bEdge}, B-event=${bEvent}, refusal=${String(result.stderr).includes(`CELL-B: --contract cannot change the first ${kind}`)}`;
      if (added.status !== 0 || result.status === 0 || a.join(',') !== 'C1,C2' || b.join(',') !== 'C1' || bEdge !== other.edges[0]!.case || bEvent !== other.universe[0]!.event || !String(result.stderr).includes(`CELL-B: --contract cannot change the first ${kind}`))
        problems.push(`${kind}: expected A=C1,C2, B=C1 with original rows and B refusal; observed ${actual}`);
      const ordinary = cli(['set', 'CELL-A', '--version', version, '--contract', file, '--reason', 'review']);
      if (ordinary.status !== 0) problems.push(`${kind} ordinary: expected single compatible amendment exit 0; observed ${ordinary.status}, ${String(ordinary.stderr).slice(-300)}`);
    }
    if (problems.length) return simWorldFailure(problems.join('\u2028'));
    ctx.recorder.event('contract.amend.isolation', { entry: 'release checklist set' });
    return { ok: true };
  },
}];

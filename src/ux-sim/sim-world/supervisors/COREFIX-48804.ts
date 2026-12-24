import { Command } from 'commander';
import { join } from 'node:path';
import { registerTriggerCommands } from '../../../loops/trigger-cli.js';
import { groupBudgetOf, loadRunTimeoutPolicy, triggerGroupSummary } from '../../../loops/trigger-launch.js';
import { listTriggers, openTriggerRegistry, registerTrigger, tickTriggers, triggerDeclDefaults, type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48804', title: 'Effective owner and independent overloaded groups',
  async run(ctx) {
    const failures: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const root = join(ctx.universeRoot, 'corefix-48804');
    const db = openTriggerRegistry(root);
    const policy = loadRunTimeoutPolicy().startRate!.groups!;
    const cron = (graphId: string, group?: string): TriggerDecl => ({ ...triggerDeclDefaults(), graphId,
      file: 'graphs/triggers/sim.yaml', owner: 'OP', group, cron: '0 0 * * *', timeZone: 'UTC',
      goal: { kind: 'file-mtime', path: join(root, graphId) } });
    const cards: string[] = [];
    const deps: TriggerTickDeps = { now: () => new Date('2026-12-21T07:33:00Z'), vars: { stateRoot: root, seatState: root },
      runGraph: async (_, __, runId) => ({ status: 'done', runId }),
      postCard: async (seat, body) => { if (seat === 'TRIGGER-STEWARD' && body.startsWith('Split oversized cron groups:')) cards.push(body); return 'sent'; }, scheduleAction: async () => {} };
    try {
      const ownerRowId = 'owner-row';
      registerTrigger(db, cron(ownerRowId));
      const summary = () => triggerGroupSummary(listTriggers(db).filter(r => r.graphId === ownerRowId), policy)[0];
      check('C1 before owner group and budget', ['OP', groupBudgetOf(policy, 'OP')], [summary()?.group, summary()?.budget]);
      const cli = new Command().exitOverride();
      registerTriggerCommands(cli.command('loop'), { stateRoot: root });
      await cli.parseAsync(['loop', 'trigger', 'set-owner', ownerRowId, 'TC', '--by', 'OP', '--why', 'handoff', '--json'], { from: 'user' });
      const row = listTriggers(db).find(r => r.graphId === ownerRowId)!;
      check('U1 real set-owner ledger', ['TC', 'OP', 'handoff'], [row.owner, row.lastReason?.by, row.lastReason?.why]);
      check('C1 after owner group and budget', ['TC', groupBudgetOf(policy, 'TC')], [summary()?.group, summary()?.budget]);
      for (const group of ['A', 'B']) {
        for (let i = 0; i < policy.sizeWarn; i++) registerTrigger(db, cron(`${group}-${i}`, group));
        registerTrigger(db, cron(`${group}-extra`, `${group}HOLD`));
      }
      const place = (group: string, destination: string) => db.query("UPDATE graph_trigger_registry SET decl_json=json_set(decl_json,'$.group',?) WHERE graph_id=?").run(destination, `${group}-extra`);
      const tick = () => tickTriggers(db, deps);
      const count = (group: string) => cards.filter(body => body.includes(`\"${group}\"`)).length;
      place('A', 'A'); await tick(); await tick();
      check('E1 A overload once', 1, count('A'));
      place('B', 'B'); await tick(); await tick();
      check('E1 B overload while A open', 1, count('B'));
      place('A', 'AHOLD'); await tick();
      place('A', 'A'); await tick();
      check('E1 A relapse', 2, count('A'));
      check('E1 B still open', 1, count('B'));
      place('B', 'BHOLD'); await tick();
      place('B', 'B'); await tick();
      check('E1 B relapse', 2, count('B'));
      check('E1 A still open', 2, count('A'));
    } finally { db.close(); }
    if (failures.length) throw Error(failures.join('\u2028'));
    return { ok: true };
  },
}];

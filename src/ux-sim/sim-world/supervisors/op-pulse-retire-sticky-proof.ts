// Real bulk registration in a scenario-owned package and registry; never touch the live registry.
import { Command } from 'commander';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { registerTriggerCommands } from '../../../loops/trigger-cli.js';
import { listTriggers, openTriggerRegistry } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-OP-PULSE-RETIRE-STICKY-PROOF',
  title: 'Bulk updates keep both retired OP triggers retired until explicit revive',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'op-pulse-proof');
    const state = join(root, 'state');
    const graphs = join(root, 'graphs/triggers');
    const agentDir = join(root, 'graphs/loop-agents/sim-owner');
    mkdirSync(graphs, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(join(agentDir, 'agent.yaml'), 'id: sim-owner\n');
    const ids = ['op-pulse', 'op-hourly-retro', 'control'];
    const write = (cron: string) => ids.forEach(id => writeFileSync(join(graphs, `${id}.yaml`), [
      `graph_id: ${id}`, "supervisors: [{ ref: 'loop:sim-owner@1', role: primary, scope: run }]",
      'loop:', '  owner: OP', `  trigger: { cron: '${cron}' }`,
      '  goal: { kind: file-mtime, path: goal.done }', '',
    ].join('\n')));
    const call = async (...args: string[]) => {
      const p = new Command().exitOverride();
      registerTriggerCommands(p.command('loop'), { root, stateRoot: state, reconcileTabs: async () => {} });
      await p.parseAsync(['loop', 'trigger', ...args, '--json'], { from: 'user' });
    };
    const rows = () => { const db = openTriggerRegistry(state, root); try { return listTriggers(db); } finally { db.close(); } };
    const snapshot = () => ids.map(id => { const r = rows().find(row => row.graphId === id); return { id, stage: r?.stage, cron: r?.cron }; });
    const matches = (cron: string) => snapshot().every(r => r.stage === (r.id === 'control' ? 'live' : 'retired') && r.cron === cron);
    write('*/5 * * * *');
    await call('register', '--update');
    for (const id of ids.slice(0, 2)) await call('retire', id, '--yes');
    await call('register', '--update');
    const unchanged = snapshot();
    if (!matches('*/5 * * * *')) return { ok: false, reason: 'unchanged bulk registration changed a retired stage', diff: JSON.stringify(unchanged) };
    write('*/10 * * * *');
    await call('register', '--update');
    const changed = snapshot();
    ctx.recorder.event('op-pulse.retire-sticky', { unchanged, changed });
    if (!matches('*/10 * * * *')) return { ok: false, reason: 'changed bulk registration resurrected a retired trigger or failed to update', diff: JSON.stringify(changed) };
    await call('revive', 'op-pulse', '--yes');
    const revived = snapshot();
    if (revived[0]?.stage !== 'live' || revived[1]?.stage !== 'retired' || revived[2]?.stage !== 'live')
      return { ok: false, reason: 'explicit revive changed the wrong trigger', diff: JSON.stringify(revived) };
    return { ok: true };
  },
}];

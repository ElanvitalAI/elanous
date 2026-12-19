import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { loopCronLogPath } from '../../../loops/loop-log.js';
import { registerTriggerCommands, TRIGGER_DECLARATION_DRIFT_LOG } from '../../../loops/trigger-cli.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, triggerDeclSha } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run({ universeRoot, recorder }: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(universeRoot, 'package');
  const stateRoot = join(universeRoot, 'state');
  const nested = join(root, 'graphs', 'release');
  const agents = join(root, 'graphs', 'loop-agents', 'sim-owner');
  mkdirSync(join(root, 'graphs', 'triggers'), { recursive: true });
  mkdirSync(nested, { recursive: true });
  mkdirSync(agents, { recursive: true });
  writeFileSync(join(agents, 'agent.yaml'), 'id: sim-owner\n');

  const ownedTrigger = { id: 'rocket', file: join('graphs', 'release', 'rocket.yaml') };
  const unownedTrigger = { id: 'refused', file: join('graphs', 'release', 'refused.yaml') };
  const declare = (file: string, id: string, lane: string, owned = true) => writeFileSync(join(root, file), [
    `graph_id: ${id}`,
    ...(owned ? ["supervisors: [{ ref: 'loop:sim-owner@1', role: primary, scope: run }]"] : []),
    `loop: { owner: OP, lane: ${lane}, trigger: { cron: '*/5 * * * *' }, goal: { kind: file-mtime, path: rocket.done } }`,
  ].join('\n'));

  const registered = () => {
    const db = openTriggerRegistry(stateRoot, root);
    try { return listTriggers(db); } finally { db.close(); }
  };
  const output: string[] = [];
  const errors: string[] = [];
  const original = { log: console.log, error: console.error, exitCode: process.exitCode };
  const invoke = async (...args: string[]) => {
    process.exitCode = 0;
    const p = new Command().exitOverride();
    registerTriggerCommands(p.command('loop'), { root, stateRoot, reconcileTabs: async () => {} });
    await p.parseAsync(['loop', 'trigger', ...args], { from: 'user' });
    return Number(process.exitCode);
  };
  try {
    console.log = (...args: unknown[]) => { output.push(args.join(' ')); };
    console.error = (...args: unknown[]) => { errors.push(args.join(' ')); };
    declare(ownedTrigger.file, ownedTrigger.id, 'think');
    declare(unownedTrigger.file, unownedTrigger.id, 'think');
    if (await invoke('register', '--update') !== 0) return { ok: false, diff: errors.join('\n') };
    const before = registered().find(row => row.graphId === unownedTrigger.id);

    // Synthetic install: the new package has one valid change and one refusal. Run the rail's real CLI step.
    declare(ownedTrigger.file, ownedTrigger.id, 'reflex');
    declare(unownedTrigger.file, unownedTrigger.id, 'reflex', false);
    const updateRc = await invoke('register', '--update');
    const auditPath = loopCronLogPath(TRIGGER_DECLARATION_DRIFT_LOG, stateRoot);
    const audit = (await Bun.file(auditPath).exists())
      ? readFileSync(auditPath, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
    const after = registered();
    output.length = 0;
    await invoke('list');
    const laneColumn = output[0]?.split('\t').indexOf('lane') ?? -1;
    const listedLane = output.find(line => line.startsWith(ownedTrigger.id + '\t'))?.split('\t')[laneColumn];
    const [drift] = audit;
    recorder.event('goal-trigger-decl-drift-proof', { listedLane, updateRc, audit, errors });
    if (listedLane === 'reflex' && after.find(row => row.graphId === ownedTrigger.id)?.lane === 'reflex' &&
        updateRc === 1 && errors.some(line => line.includes('refused') && line.includes(unownedTrigger.file)) &&
        before && audit.length === 1 &&
        after.find(row => row.graphId === unownedTrigger.id)?.declSha === before.declSha &&
        drift.graphId === unownedTrigger.id && drift.registrySha === before.declSha &&
        drift.declaredSha === triggerDeclSha(readTriggerDecl(unownedTrigger.file, root)) &&
        drift.why.includes('no owner supervisor')) return { ok: true };
    return { ok: false, diff: JSON.stringify({ listedLane, updateRc, audit, errors }) };
  } finally {
    console.log = original.log;
    console.error = original.error;
    process.exitCode = original.exitCode ?? 0;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TRIGGER-DECL-DRIFT-PROOF',
  title: 'Rail registration reconciles embedded trigger declarations and audits refusals',
  run,
}];

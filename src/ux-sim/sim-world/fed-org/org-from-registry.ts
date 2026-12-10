import { deepStrictEqual, match, strictEqual } from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import type { OrgChart, OrgPolicy } from '../../../org/org-contract.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const now = '2026-12-07T00:05:00.000Z';
const seats = [
  { address: 'SIM-COORD', authority: 'coordinator', session: 'sim:coord' },
  { address: 'SIM-HAND', authority: 'hand' },
];
const loops = [
  { id: 'sim-super', authority: 'super', active: true },
  { id: 'sim-supervisor', authority: 'supervisor', active: false },
];

function writeLoopDefinition(packageRoot: string, id: string, authority: string) {
  const definition = join(packageRoot, 'graphs', 'loop-agents', id);
  mkdirSync(definition, { recursive: true });
  writeFileSync(join(definition, 'agent.yaml'), stringify({
    authority, identity: { id }, wake: { owner: 'SIM-COORD', registered_as: id, trigger: { cron: '*/15 * * * *' } },
    body: { entry_node: id, nodes: [{ node_id: id, kind: 'gate' }] },
  }));
}

function writeLoopRegistry(root: string, packageRoot: string) {
  const triggers = join(packageRoot, 'graphs', 'triggers');
  mkdirSync(triggers, { recursive: true });
  const db = openTriggerRegistry(root, packageRoot);
  try {
    for (const loop of loops) {
      writeLoopDefinition(packageRoot, loop.id, loop.authority);
      const shim = join(triggers, `${loop.id}.yaml`);
      writeFileSync(shim, stringify({ graph_id: loop.id, loop: { from_agent: loop.id } }));
      registerTrigger(db, readTriggerDecl(shim, packageRoot), { packageRoot, now: new Date(now) });
      if (loop.active) {
        db.query(`INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, updated_at)
          VALUES (?, ?, 'live', 'running', 1, ?)`).run(loop.id, '2026-12-07T00:00:00.000Z', now);
      }
    }
  } finally {
    db.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ORG-FROM-REGISTRY',
  title: 'Project registered seats and loops into the organization chart',
  async run(ctx) {
    const root = ctx.universeRoot;
    const packageRoot = join(root, 'package');
    const seatFile = join(root, 'seat-registry.json');
    const doc = join(root, 'organization.md');
    const bootstrap = join(root, 'org-cli.mjs');
    const pluginCli = new URL('../../../cli/plugin-cli.ts', import.meta.url).href;
    const registry = new URL('../../../org/org-registry.ts', import.meta.url).href;
    // A fresh process on each read. Only the root, clock, and seat-session observation come from the scene.
    writeFileSync(bootstrap, `
      import { Command } from ${JSON.stringify(import.meta.resolve('commander'))};
      import { registerPluginCommands } from ${JSON.stringify(pluginCli)};
      import { readOrgRegistry } from ${JSON.stringify(registry)};
      const program = new Command();
      registerPluginCommands(program, {
        readOrgRegistry: stateRoot => readOrgRegistry(stateRoot, {
          packageRoot: ${JSON.stringify(packageRoot)}, seatRoot: stateRoot, now: new Date(${JSON.stringify(now)}),
          seatActive: async seat => seat.session === 'sim:coord',
        }),
      });
      await program.parseAsync(process.argv);
    `);
    const run = async (event: string, ...flags: string[]) => {
      const result = await simCli(['plugin', 'map', '--org', ...flags], {
        mode: 'spawn', entrypoint: bootstrap, injectTestFlag: false,
        allowPaths: [['plugin', 'map']], stateRoot: root,
      });
      ctx.recorder.event(event, { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr });
      return result;
    };
    const writeSeats = (rows: typeof seats) => writeFileSync(seatFile, JSON.stringify({
      version: 2,
      seats: rows.map(row => ({
        host: 'local', runtime: 'human', delivery: 'parked', optIn: false, replyBody: 'none', ...row,
      })),
    }));

    try {
      writeSeats(seats);
      writeLoopRegistry(root, packageRoot);
      const orgDir = join(packageRoot, '.elanous');
      mkdirSync(orgDir);
      writeFileSync(join(orgDir, 'federation.yaml'), stringify({ org: { duties: { 'escalation-parent': 'SIM-COORD' } } }));
      const orphan = join(packageRoot, 'graphs', 'loop-agents', 'sim-bodyless');
      mkdirSync(orphan, { recursive: true });
      writeFileSync(join(orphan, 'agent.yaml'), 'identity: { id: sim-bodyless }\nauthority: supervisor\n');
      const registeredIds = [...seats.map(row => row.address), ...loops.map(row => row.id)];
      writeFileSync(doc, [...registeredIds, 'SIM-GHOST'].map(id => `<!-- org-cell: ${id} -->`).join('\n'));
      const first = await run('org:registered', '--json', '--lint-doc', doc);
      strictEqual(first.exitCode, 1);
      if (!first.stdout.trim()) return { ok: false, diff: first.stderr };
      const chart = JSON.parse(first.stdout) as OrgChart;
      deepStrictEqual(chart.cells.map(({ id, kind, authority, level, color, active, l0 }) =>
        ({ id, kind, authority, level, color, active, l0 })).sort((a, b) => String(a.id).localeCompare(String(b.id))), [
        { id: 'SIM-COORD', kind: 'seat', authority: 'coordinator', level: 'L0', l0: 'CEO', color: 'green', active: true },
        { id: 'SIM-HAND', kind: 'seat', authority: 'hand', level: 'L3', l0: 'SIM-COORD', color: 'gray', active: false },
        { id: 'sim-super', kind: 'loop', authority: 'super', level: 'L1', l0: 'SIM-COORD', color: 'green', active: true },
        { id: 'sim-supervisor', kind: 'loop', authority: 'supervisor', level: 'L2', l0: 'SIM-COORD', color: 'gray', active: false },
      ].sort((a, b) => a.id.localeCompare(b.id)));
      deepStrictEqual(chart.diagnostics.map(({ id, severity, code }) =>
        ({ id, severity, code })).sort((a, b) => String(a.id).localeCompare(String(b.id))), [
        { id: 'SIM-GHOST', severity: 'RED', code: 'unregistered-cell' },
        { id: 'sim-bodyless', severity: 'RED', code: 'bodyless-definition' },
      ].sort((a, b) => a.id.localeCompare(b.id)));

      const policyUrl = new URL('../../../../graphs/policies/agent-rights/org-profiles.yaml', import.meta.url);
      const policy = parse(readFileSync(policyUrl, 'utf8')) as { profiles: OrgPolicy };
      for (const { authority, level, allowedActions } of chart.cells) {
        deepStrictEqual({ level, allowedActions }, policy.profiles[authority]);
      }
      const rendered = await run('org:rendered');
      strictEqual(rendered.exitCode, 1);
      match(rendered.stderr, /RED bodyless-definition: sim-bodyless/);
      const documentRows = Array.from(rendered.stdout.matchAll(/<!-- org-cell: ([^<>]+) -->/g), item => item[1]);
      deepStrictEqual(documentRows.sort(), registeredIds.sort());
      match(rendered.stdout, /L0.*SIM-COORD.*Seat session.*🟢 Active/);
      match(rendered.stdout, /L1.*sim-super.*Loop agent.*🟢 Active/);
      match(rendered.stdout, /L2.*sim-supervisor.*Loop agent.*⚪ Inactive/);
      match(rendered.stdout, /L3.*SIM-HAND.*Seat session.*⚪ Inactive/);
      const restarted = await run('org:restart', '--json', '--lint-doc', doc);
      strictEqual(restarted.exitCode, first.exitCode);
      deepStrictEqual(JSON.parse(restarted.stdout), chart);

      rmSync(seatFile);
      mkdirSync(seatFile);
      const unreadable = await run('org:read-failure', '--json', '--lint-doc', doc);
      strictEqual(unreadable.exitCode, 1);
      strictEqual(unreadable.stdout, '');
      match(unreadable.stderr, /seat.+registry|EISDIR/i);

      rmSync(seatFile, { recursive: true });
      writeSeats([]);
      rmSync(join(packageRoot, 'graphs'), { recursive: true });
      const db = openTriggerRegistry(root, packageRoot);
      try {
        db.exec('DELETE FROM graph_trigger_fires; DELETE FROM graph_trigger_registry');
      } finally {
        db.close();
      }
      const empty = await run('org:empty', '--json', '--lint-doc', doc);
      strictEqual(empty.exitCode, 1);
      const emptyChart = JSON.parse(empty.stdout) as OrgChart;
      deepStrictEqual(emptyChart.cells, []);
      deepStrictEqual(emptyChart.diagnostics.map(({ severity, code, id }) =>
        [severity, code, id]).sort(), [...registeredIds, 'SIM-GHOST'].map(id => ['RED', 'unregistered-cell', id]).sort());
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    }
  },
}];

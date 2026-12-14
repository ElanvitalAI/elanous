// NEXUS-TRIGGERS-ONE-VIEW — synthetic triggers from 4 sources in a test universe
// go through the real readers, the real CLI and the real daemon handler.
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { openSchedulesDb } from '../../../domains/schedule-registry.js';
import { createWatchPromise } from '../../../kit/watch-promise/index.js';
import { openTriggerRegistry } from '../../../loops/trigger-registry.js';
import { collectNexusTriggers, handleNexusTriggers, nexusTriggersScreen, type NexusTriggerView } from '../../../nexus/api/triggers.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'NEXUS-TRIGGERS-ONE-VIEW';
const systemGraphId = 'sys-loop';

/**
 * Seed one universe: `extraUser` additional eln schedules (seed-dependent) ⊕ one system graph loop
 * (with one memo skip) ⊕ one chat schedule ⊕ one watch promise ⊕ one schedule already ported to a
 * graph trigger (must not show twice). Returns the expected user count.
 */
export function seedNexusTriggerSources(root: string, now: Date, extraUser = 0): number {
  const prior = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    const reg = openTriggerRegistry(root);
    const decl = { graphId: systemGraphId, file: `graphs/${systemGraphId}.yaml`, owner: 'hq', cron: '30 12 * * *', timeZone: 'UTC',
      goal: { kind: 'run-ok' }, goalDeadlineMin: 30, maxAttempts: 1, backoffSec: [60], cutoverAfter: 0, staleAfterMin: 60 };
    reg.run(`INSERT INTO graph_trigger_registry (graph_id, decl_json, decl_sha, stage, shadow_successes, registered_at, updated_at)
      VALUES (?, ?, 'sha', 'live', 0, ?, ?)`, [systemGraphId, JSON.stringify(decl), now.toISOString(), now.toISOString()]);
    const skippedAt = new Date(now.getTime() - 29 * 60_000).toISOString();
    reg.run(`INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, updated_at, memo_skipped_at)
      VALUES (?, ?, 'live', 'memo-skipped', 1, ?, ?)`, [systemGraphId, new Date(now.getTime() - 30 * 60_000).toISOString(), skippedAt, skippedAt]);
    reg.close();
    const db = openSchedulesDb(join(root, 'schedules.db'));
    const ins = db.prepare(`INSERT INTO schedule_registry (id, name, source, cron, command, category, enabled, managed_by, run_via, last_status, last_run)
      VALUES (?, ?, 'crontab', ?, ?, 'report', ?, ?, ?, ?, ?)`);
    ins.run('s-user', 'morning-report', '0 13 * * *', 'bun scripts/morning.ts', 1, 'manual', 'crontab', 'ok', '2026-12-06T13:00:00Z');
    for (let i = 0; i < extraUser; i++) ins.run(`s-extra-${i}`, `extra-${i}`, `${i} 9 * * *`, `bun scripts/extra-${i}.ts`, 1, 'manual', 'crontab', null, null);
    ins.run('s-chat', 'chat-schedule-abc', '0 8 * * 1', 'bun bin/elanous.mjs workflow run chat-schedule-abc', 1, 'manual', 'crontab', null, null);
    ins.run('s-ported', 'ported', '30 12 * * *', 'bun scripts/ported.ts', 1, 'manual', 'trigger', null, null);
    db.close();
    createWatchPromise({ stateDir: root, now: () => now, ledger: { raiseOnce: () => ({}) as never } })
      .record({ owner: 'me', target: { url: 'https://delivery.invalid/' }, condition: { kind: 'changed' }, every: 5, until: new Date(now.getTime() + 3_600_000) });
  } finally {
    if (prior === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prior;
  }
  return 3 + extraUser;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'One Nexus Triggers list over graph · schedule · chat schedule · watch',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = new Date();
    const extra = ctx.seed % 3;
    const users = seedNexusTriggerSources(root, now, extra);

    const all = collectNexusTriggers(root, { now });
    assert.deepEqual([...new Set(all.map(t => t.source))].sort(), ['chat-schedule', 'graph', 'schedule', 'watch']);
    assert.equal(all.length, users + 1, 'the schedule ported to a graph trigger is not copied');
    assert.equal(all.find(t => t.source === 'graph')!.skipped, 1);

    const cli = await simCli(['nexus', 'triggers', 'list', '--state-root', root, '--json'], { allowPaths: [['nexus', 'triggers', 'list']], stateRoot: root });
    assert.equal(cli.exitCode, 0, cli.stderr);
    const viaCli = JSON.parse(cli.stdout) as NexusTriggerView;
    assert.deepEqual(viaCli.counts, { user: users, system: 1 });
    assert.ok(viaCli.triggers.every(t => t.owner === 'user'), 'system loops folded by default');
    assert.deepEqual(viaCli.folded, { system: 1 });

    const res = await handleNexusTriggers(new Request('http://nexus/v1/nexus/triggers?all=1'), { noAuth: true }, root);
    const viaHttp = await res.json() as NexusTriggerView;
    assert.equal(viaHttp.triggers.length, users + 1);
    assert.equal(viaHttp.triggers.at(-1)!.owner, 'system', 'user triggers first');
    assert.ok(viaHttp.triggers.some(t => t.source === 'chat-schedule') && viaHttp.triggers.some(t => t.source === 'watch'),
      'chat schedule and watch are in the same list');

    const text = await simCli(['nexus', 'triggers', 'list', '--state-root', root], { allowPaths: [['nexus', 'triggers', 'list']], stateRoot: root });
    const screen = nexusTriggersScreen(root);
    assert.equal(screen.lines.join('\n'), text.stdout.trim(), 'Triggers screen = CLI lines');

    ctx.recorder.event('nexus-triggers', { sources: 4, user: users, system: 1, seed: ctx.seed });
    ctx.recorder.event('done-when', { cell, pass: true, synthetic: true });
    return { ok: true };
  },
}];

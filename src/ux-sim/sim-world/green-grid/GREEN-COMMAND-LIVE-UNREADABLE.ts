// Each fact of HQ is taken away once: nothing new is planned, the line names the fact, and the next round goes on. Then the command of the trigger itself
// runs on an HQ that has nothing.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { resetOpsValuesMemo } from '../../../kit/ops-values/reader.js';
import { opsLedgerPath } from '../../../kit/ops-values/store.js';
import type { SimWorldScenario } from '../types.js';
import { liveHq } from './live-round.js';
import { saw } from './saw.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-COMMAND-LIVE-UNREADABLE', title: 'A fact that cannot be read starts nothing and is named', async run(ctx) {
  try {
    const x = liveHq(ctx.universeRoot, 'unreadable', { a: 'red' }, ['a']); let minute = 0;
    const goes = async (): Promise<void> => { x.q.w.now += ++minute; const r = await x.round(); assert.deepEqual((r.chunks as unknown[]).length, 1, `it goes on: round ${minute}, ${JSON.stringify(r)}`); };
    const stops = async (name: RegExp, facts: Parameters<typeof x.round>[0] = {}): Promise<void> => { x.q.w.now += ++minute; const r = await x.round(facts); assert.deepEqual(r.chunks, []); assert.match(String(r.why), name); };
    const away = async (path: string, text: string | null, name: RegExp): Promise<void> => { renameSync(path, `${path}.kept`); if (text !== null) writeFileSync(path, text); await stops(name); renameSync(`${path}.kept`, path); await goes(); };
    await goes(); await stops(/the board \(locked\)/u, { board: () => { throw new Error('locked'); } }); await stops(/the paid servers \(nobody wrote them down\)/u, { fleet: () => { throw new Error('nobody wrote them down'); } });
    await stops(/HQ load/u, { load: () => 99 }); await stops(/hour money/u, { fleet: () => ({ workers: [{ hourlyUsd: 30, launchedAt: '2026-01-01T00:00:00Z' }] as never, preemptions: [] }) });
    // The runs of a scene proof stand on a server, so a busy HQ closes that way later than the captains' one, and the line says what closed it.
    const shut = async (load: number): Promise<string> => { x.q.w.now += ++minute; return ((await x.round({ load: () => load })).scenes as { why: string }).why; };
    assert.doesNotMatch(await shut(99), /HQ load/u); assert.equal(await shut(150), 'HQ load limit');
    await goes(); await away(x.busy, null, /the cells others measure/u); await away(x.locked, 'half a li', /the part lists/u); await away(join(x.q.dir, 'ledger.json'), 'half a le', /the ledger of the conductor/u);
    const db = opsLedgerPath(x.home); mkdirSync(dirname(db), { recursive: true }); writeFileSync(db, 'this is no database, and it is longer than one page header would be, so it cannot be read as one'); resetOpsValuesMemo(); await stops(/operating values/u); renameSync(db, `${db}.broken`); resetOpsValuesMemo(); await goes();
    // The registered command, as the trigger types it.
    const repo = resolve(import.meta.dir, '../../../..'), graphs = join(repo, 'graphs/triggers'), trigger = parse(readFileSync(join(graphs, 'green-command.yaml'), 'utf8')) as { nodes: { recipe?: string }[] }, name = trigger.nodes[0]!.recipe!.replace('cmd:', '');
    const command = (parse(readFileSync(join(graphs, 'recipes.yaml'), 'utf8')) as Record<string, { command: string }>)[name]!.command, home = join(ctx.universeRoot, 'empty');
    const ran = spawnSync('sh', ['-c', command], { encoding: 'utf8', timeout: 100_000, env: { ...process.env, ELANOUS_GRAPH_DIR: graphs, ELANOUS_STATE_DIR: home, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: home, ELANOUS_SEAT_STATE: join(home, 'seats'), ELANOUS_GRAPH_CONTEXT: '' } });
    const said = JSON.parse(ran.stdout.trim().split('\n').at(-1) ?? '{}') as { outcome?: string; chunks?: unknown[]; why?: string }; assert.deepEqual([ran.status, said.outcome, said.chunks], [0, 'ok', []], `${ran.stdout.slice(-300)} ${ran.stderr.slice(-300)}`); assert.match(said.why ?? '', /cannot read|unreadable/u);
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'something started without its facts, or the line does not name them', diff: saw(error) }; }
} }];

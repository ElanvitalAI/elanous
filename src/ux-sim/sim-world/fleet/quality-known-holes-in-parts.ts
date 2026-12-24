import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runDailyHoles } from '../../../kit/quality/daily-holes.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'QUALITY-KNOWN-HOLES-IN-PARTS', title: 'Daily known dependency vulnerabilities become cards',
  async run(ctx) {
    const decl = readTriggerDecl('graphs/quality-known-holes/graph.yaml', resolve(import.meta.dir, '../../../..'));
    if (decl.cron !== '0 9 * * *' || decl.timeZone !== 'UTC') return simWorldFailure('The daily UTC trigger is missing');
    const lockfile = join(ctx.universeRoot, 'bun.lock');
    writeFileSync(lockfile, '{"packages":{"left-pad":["left-pad@1.3.0", "", {}]}}');
    let calls = 0; let body = '';
    const request = async (_input: string, init: RequestInit) => {
      calls++; body = String(init.body);
      return Response.json({ results: [{ vulns: [{ id: 'OSV-123' }, { id: 'OSV-123' }] }] });
    };
    const input = { lockfile, stateRoot: ctx.universeRoot, now: new Date('2026-12-20T09:00:00Z'), request };
    await runDailyHoles(input);
    const firstTasks = JSON.parse(readFileSync(join(ctx.universeRoot, 'task-agent-actions.json'), 'utf8')).tasks;
    if (Object.values(firstTasks).length !== 1) return simWorldFailure('The first check did not create one card');
    await runDailyHoles(input);
    if (calls !== 1 || body !== '{"queries":[{"package":{"name":"left-pad","ecosystem":"npm"},"version":"1.3.0"}]}') return simWorldFailure('The lock was not checked once on the day');
    await runDailyHoles({ ...input, now: new Date('2026-12-21T09:00:00Z') });
    if (Number(calls) !== 2) return simWorldFailure('The lock was not checked on the next day');
    const tasks = JSON.parse(readFileSync(join(ctx.universeRoot, 'task-agent-actions.json'), 'utf8')).tasks;
    const cards = Object.values(tasks) as Array<{ text: string; status: string }>;
    if (cards.length !== 1 || cards[0]?.status !== 'handed' || !cards[0]?.text.includes('OSV-123') || !cards[0]?.text.includes('left-pad@1.3.0')) return simWorldFailure('The advisory did not become one task card');
    try { await runDailyHoles({ ...input, now: new Date('2026-12-22T09:00:00Z'), request: async () => new Response('', { status: 503 }) }); return simWorldFailure('Unavailable OSV was treated as clean'); } catch { /* expected */ }
    return { ok: true };
  },
}];

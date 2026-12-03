import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { harvestSubs, launchSub, readLeases, subTick } from './sub-harvest.js';

const TEN = ['pulse', 'lease', 'fuel', 'keys', 'macrophage', 'patrol', 'post', 'neuron', 'gate-desk', 'res-planner'];
const syncChild = (id: string, ms: number) => ['bun', '-e', `Bun.sleepSync(${ms}); console.log('noise'); console.log(JSON.stringify({kpi:{value:'${id} ok',ok:true},actions:['probe']}))`];
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const dirs: string[] = [];
const dir = () => { const d = mkdtempSync(join(tmpdir(), 'sub-harvest-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) { for (const l of readLeases(d)) { try { process.kill(-l.pid, 'SIGKILL'); } catch { /* gone */ } } rmSync(d, { recursive: true, force: true }); } });
const waitUntil = async (dirPath: string, n: number, ms: number) => { const end = Date.now() + ms; let rows = [] as ReturnType<typeof harvestSubs>; while (Date.now() < end && rows.length < n) { await Bun.sleep(100); rows = rows.concat(harvestSubs(dirPath, Date.now())); } return rows; };

describe('GUARDIAN-V4 ③ launch now · harvest next tick (synchronous body tick)', () => {
  test('the tick launches 10 synchronous subs without waiting; a later harvest reads all 10', async () => {
    const d = dir();
    const t0 = performance.now();
    const r = subTick(d, { due: TEN.map(a => ({ agent: a, line: `${a}-1` })), argvFor: a => syncChild(a, 600), budgetMs: 20_000, retryMax: 0, nowMs: Date.now() });
    const tickMs = performance.now() - t0;
    expect(r.launched.length).toBe(10);
    expect(tickMs).toBeLessThan(600); // the body never waited on a 600ms sub
    const rows = await waitUntil(d, 10, 15_000);
    const wall = performance.now() - t0;
    expect(rows.length).toBe(10);
    expect(rows.every(x => x.ok)).toBe(true);
    expect(rows.map(x => x.result.kpi.value).sort()).toEqual(TEN.map(a => `${a} ok`).sort());
    expect(wall).toBeLessThan(6000 / 2); // 10 × 600ms overlapped
    expect(readLeases(d)).toEqual([]);
  }, 30_000);

  test('a sub still inside its budget is left alone; a running sub is not launched twice', () => {
    const d = dir(); const now = Date.now();
    subTick(d, { due: [{ agent: 'keys', line: 'keys-1' }], argvFor: () => ['bun', '-e', 'Bun.sleepSync(5_000)'], budgetMs: 60_000, retryMax: 0, nowMs: now });
    const again = subTick(d, { due: [{ agent: 'keys', line: 'keys-2' }], argvFor: () => ['bun', '-e', 'Bun.sleepSync(5_000)'], budgetMs: 60_000, retryMax: 0, nowMs: now + 1000 });
    expect(again.harvested).toEqual([]);
    expect(again.launched).toEqual([]);
    expect(readLeases(d).map(l => l.line)).toEqual(['keys-1']);
  });

  test('a hung sub past its deadline is killed (whole group) and fails alone → incident; others ok', async () => {
    const d = dir(); const now = Date.now();
    const hung = launchSub(d, { line: 'keys-1', agent: 'keys', argv: ['bun', '-e', 'Bun.sleepSync(60_000)'], budgetMs: 500, nowMs: now });
    launchSub(d, { line: 'fuel-1', agent: 'fuel', argv: syncChild('fuel', 100), budgetMs: 10_000, nowMs: now });
    await Bun.sleep(1500);
    const r = subTick(d, { due: [], argvFor: () => null, budgetMs: 500, retryMax: 0, nowMs: Date.now() });
    expect(r.harvested.find(h => h.agent === 'keys')!.end).toBe('budget');
    expect(r.harvested.find(h => h.agent === 'fuel')!.ok).toBe(true);
    expect(r.incidents).toEqual(['keys']);
    await Bun.sleep(200);
    expect(alive(hung.pid)).toBe(false);
  }, 20_000);

  test('exit ≠ 0 or no result line fails alone; a retry is relaunched, then an incident', async () => {
    const d = dir();
    const argv: Record<string, string[]> = { keys: ['bun', '-e', 'process.exit(3)'], post: ['bun', '-e', 'console.log("not json")'], fuel: syncChild('fuel', 50) };
    subTick(d, { due: Object.keys(argv).map(a => ({ agent: a, line: `${a}-1` })), argvFor: a => argv[a] ?? null, budgetMs: 10_000, retryMax: 1, nowMs: Date.now() });
    await Bun.sleep(1500);
    const r1 = subTick(d, { due: [], argvFor: a => argv[a] ?? null, budgetMs: 10_000, retryMax: 1, nowMs: Date.now() });
    expect(r1.harvested.find(h => h.agent === 'keys')!.result.kpi.value).toContain('exit 3');
    expect(r1.harvested.find(h => h.agent === 'post')!.result.kpi.value).toContain('no result line');
    expect(r1.harvested.find(h => h.agent === 'fuel')!.ok).toBe(true);
    expect(r1.incidents).toEqual([]);
    expect(r1.launched.map(l => `${l.agent}@${l.attempt}`).sort()).toEqual(['keys@2', 'post@2']);
    await Bun.sleep(1500);
    const r2 = subTick(d, { due: [], argvFor: a => argv[a] ?? null, budgetMs: 10_000, retryMax: 1, nowMs: Date.now() });
    expect(r2.incidents.sort()).toEqual(['keys', 'post']);
    expect(r2.launched).toEqual([]);
  }, 20_000);
});

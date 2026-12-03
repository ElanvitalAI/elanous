import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { harvestSubs, launchSub, readLeases, subTick } from './sub-harvest.js';

const ok = (id: string) => `console.log(JSON.stringify({kpi:{value:'${id} ok',ok:true},actions:[]}))`;
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const dirs: string[] = [];
const dir = (prefix = 'sub-edge-') => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) { for (const l of readLeases(d)) { try { process.kill(-l.pid, 'SIGKILL'); } catch { /* gone */ } } rmSync(d, { recursive: true, force: true }); } });
const settle = async (d: string, ms: number) => { const end = Date.now() + ms; let rows = [] as ReturnType<typeof harvestSubs>; while (Date.now() < end) { await Bun.sleep(100); rows = rows.concat(harvestSubs(d, Date.now())); if (readLeases(d).length === 0) break; } return rows; };

describe('GUARDIAN-V4 edge sims — detached subs', () => {
  test('E1 torn lease file is cleared, not left forever', () => {
    const d = dir(); mkdirSync(d, { recursive: true });
    writeFileSync(join(d, 'keys-1.json'), '{"line":"keys-1","pid":');
    harvestSubs(d, Date.now());
    expect(existsSync(join(d, 'keys-1.json'))).toBe(false);
  });

  test('E2 a new body process harvests leases an earlier body left (file-based, restart-safe)', async () => {
    const d = dir();
    // 출처: #42214 GUARDIAN-V4 sim bound — a budget far above the instant ok child
    const spec = { line: 'fuel-1', agent: 'fuel', argv: ['bun', '-e', ok('fuel')], budgetMs: 10_000 };
    const child = Bun.spawnSync(['bun', '-e', `const m=await import(${JSON.stringify(join(import.meta.dir, 'sub-harvest.ts'))}); m.launchSub(${JSON.stringify(d)},{...${JSON.stringify(spec)},nowMs:Date.now()});`]);
    expect(child.exitCode).toBe(0);
    const rows = await settle(d, 8000);
    expect(rows.map(r => [r.agent, r.ok])).toEqual([['fuel', true]]);
  }, 15_000);

  test('E3 a child killed from outside (no rc) fails alone as «died»', async () => {
    const d = dir();
    const l = launchSub(d, { line: 'keys-1', agent: 'keys', argv: ['bun', '-e', 'Bun.sleepSync(30_000)'], budgetMs: 60_000, nowMs: Date.now() });
    await Bun.sleep(300);
    process.kill(-l.pid, 'SIGKILL');
    await Bun.sleep(300);
    const rows = harvestSubs(d, Date.now());
    expect(rows[0]!.ok).toBe(false);
    expect(rows[0]!.result.kpi.value).toMatch(/died|exit/);
    expect(readLeases(d)).toEqual([]);
  }, 10_000);

  test('E4 noisy stdout and trailing blank lines: the last JSON line still wins', async () => {
    const d = dir();
    launchSub(d, { line: 'post-1', agent: 'post', argv: ['bun', '-e', `for(let i=0;i<2000;i++)console.log('noise '+i); ${ok('post')}; console.log(''); console.log('')`], budgetMs: 10_000, nowMs: Date.now() });
    const rows = await settle(d, 8000);
    expect(rows[0]!.ok).toBe(true);
    expect(rows[0]!.result.kpi.value).toBe('post ok');
  }, 15_000);

  test('E5 exit 0 with a JSON line of the wrong shape fails (no false green)', async () => {
    const d = dir();
    launchSub(d, { line: 'neuron-1', agent: 'neuron', argv: ['bun', '-e', 'console.log(JSON.stringify({ok:true}))'], budgetMs: 10_000, nowMs: Date.now() });
    const rows = await settle(d, 8000);
    expect(rows[0]!.ok).toBe(false);
    expect(rows[0]!.result.kpi.value).toContain('no result line');
  }, 15_000);

  test('E6 an unknown sub (argvFor → null) is never launched; its failed retry becomes an incident', async () => {
    const d = dir();
    const r = subTick(d, { due: [{ agent: 'ghost', line: 'ghost-1' }], argvFor: () => null, budgetMs: 1000, retryMax: 3, nowMs: Date.now() });
    expect(r.launched).toEqual([]);
    launchSub(d, { line: 'keys-1', agent: 'keys', argv: ['bun', '-e', 'process.exit(2)'], budgetMs: 10_000, nowMs: Date.now() });
    await Bun.sleep(800);
    const r2 = subTick(d, { due: [], argvFor: () => null, budgetMs: 1000, retryMax: 3, nowMs: Date.now() });
    expect(r2.incidents).toEqual(['keys']);
    expect(r2.launched).toEqual([]);
  }, 10_000);

  test('E7 retryMax 0: the first failure is an incident, nothing relaunched', async () => {
    const d = dir();
    subTick(d, { due: [{ agent: 'lease', line: 'lease-1' }], argvFor: () => ['bun', '-e', 'process.exit(1)'], budgetMs: 10_000, retryMax: 0, nowMs: Date.now() });
    await Bun.sleep(800);
    const r = subTick(d, { due: [], argvFor: () => ['bun', '-e', 'process.exit(1)'], budgetMs: 10_000, retryMax: 0, nowMs: Date.now() });
    expect(r.incidents).toEqual(['lease']);
    expect(r.launched).toEqual([]);
  }, 10_000);

  test('E8 a hung sub with a hung grandchild: the budget kill takes the whole group', async () => {
    const d = dir();
    const pidFile = join(d, 'grandchild.pid');
    launchSub(d, { line: 'patrol-1', agent: 'patrol', argv: ['bun', '-e', `const c=Bun.spawn(['sleep','60']); require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); Bun.sleepSync(60_000)`], budgetMs: 800, nowMs: Date.now() });
    await Bun.sleep(1500);
    const gc = Number(require('node:fs').readFileSync(pidFile, 'utf8'));
    expect(alive(gc)).toBe(true);
    const rows = harvestSubs(d, Date.now());
    expect(rows[0]!.end).toBe('budget');
    await Bun.sleep(300);
    expect(alive(gc)).toBe(false);
  }, 10_000);

  test('E9 quotes and spaces in argv and in the state dir path survive the sh wrapper', async () => {
    const d = dir("sub edge 'q' ");
    launchSub(d, { line: 'macrophage-1', agent: 'macrophage', argv: ['bun', '-e', `console.log(JSON.stringify({kpi:{value:process.argv[1],ok:true},actions:[]}))`, "it's a \"quoted\" arg"], budgetMs: 10_000, nowMs: Date.now() });
    const rows = await settle(d, 8000);
    expect(rows[0]!.ok).toBe(true);
    expect(rows[0]!.result.kpi.value).toBe("it's a \"quoted\" arg");
  }, 15_000);

  test('E10 a budget already spent at launch is killed on the next harvest; others in the same tick are fine', async () => {
    const d = dir();
    const now = Date.now();
    launchSub(d, { line: 'res-planner-1', agent: 'res-planner', argv: ['bun', '-e', 'Bun.sleepSync(30_000)'], budgetMs: 0, nowMs: now });
    launchSub(d, { line: 'gate-desk-1', agent: 'gate-desk', argv: ['bun', '-e', ok('gate-desk')], budgetMs: 10_000, nowMs: now });
    const rows = await settle(d, 8000);
    expect(rows.find(r => r.agent === 'res-planner')!.end).toBe('budget');
    expect(rows.find(r => r.agent === 'gate-desk')!.ok).toBe(true);
    expect(readdirSync(d)).toEqual([]);
  }, 15_000);
});

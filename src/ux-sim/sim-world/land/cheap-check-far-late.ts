// CHEAP-CHECK-FAR-TESTS-END: the shipped check program on a real git repository. `hub.ts` is what the PR changes; the tests that import it are the
// far ones, eight to a group. A far test that hangs starts a program of its own, as the terminal tests do.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { cheapResult, cheapScript } from '../../../kit/gate-desk/cheap-check.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

type Case = 'FAR-LATE' | 'OWN-LATE' | 'OWN-RED' | 'FAR-RED-FIRST' | 'ROOM-FOR-MAIN';
const LIMITS = { affectedBudgetSec: 6, affectedEndSec: 8 };
const DESK_SEC = 14; // the desk's own limit in this world
interface Receipt { verdict: string; failures: string[]; selection: { tests: number; of: number; cut: boolean; late?: string[] } }

async function play(ctx: SimWorldScenarioContext, which: Case) {
  const cwd = join(ctx.universeRoot, 'repo'), pidFile = join(ctx.universeRoot, 'program.pid');
  const git = (...args: string[]) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); if (r.status) throw new Error(r.stderr); return r.stdout.trim(); };
  const put = (path: string, text: string) => { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), text); };
  const hang = `const p = Bun.spawn(['sleep', '120']); writeFileSync(${JSON.stringify(pidFile)}, String(p.pid)); await p.exited;`;
  const far = (name: string, body: string) => put(`${name}.test.ts`, `import { test, expect } from 'bun:test'; import { writeFileSync } from 'node:fs'; import { hub } from './hub.ts';\ntest('${name}', async () => { ${body} });\n`);
  mkdirSync(cwd, { recursive: true });
  git('init', '-qb', 'main'); git('config', 'user.email', 'sim@example.invalid'); git('config', 'user.name', 'SimKit');
  put('hub.ts', 'export const hub = 1;\n');
  put('always.test.ts', "import { test } from 'bun:test'; test('always', () => {});\n");
  put('scripts/ci-isolation-hardcode-gate.ts', "console.log('[isolation-gate] PASS');");
  // git lists the names in order, so the first group is a0 to a7 and the second b0 to b7
  for (let i = 0; i < 8; i++) far(`a${i}`, which === 'FAR-RED-FIRST' && i === 3 ? 'expect(hub).toBe(1);' : which === 'ROOM-FOR-MAIN' && i === 3 ? 'await Bun.sleep(3500); expect(hub).toBe(9);' : 'expect(hub).toBeGreaterThan(0);');
  if (which !== 'OWN-LATE') for (let i = 0; i < 8; i++) far(`b${i}`, i === 5 ? hang : 'expect(hub).toBeGreaterThan(0);');
  git('add', '.'); git('commit', '-qm', 'main'); const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
  put('hub.ts', 'export const hub = 2;\n');
  if (which === 'OWN-LATE') far('hub', hang);
  if (which === 'OWN-RED') far('hub', 'expect(hub).toBe(3);');
  git('add', '.'); git('commit', '-qm', 'head'); const head = git('rev-parse', 'HEAD'); git('checkout', '-q', '--detach', head);
  const r = spawnSync('timeout', ['-s', 'KILL', String(which === 'OWN-LATE' ? DESK_SEC : 60), process.execPath, '-e', cheapScript({ head, main }, { tests: ['always.test.ts'], timeoutSec: 60, perTestTimeoutSec: 100, ...LIMITS })], { cwd, encoding: 'utf8' });
  const outcome = cheapResult({ params: { pr: '7', head, main } } as unknown as Job, r.status ?? 137, r.stdout, r.stderr) as { rc: number | null; receipt?: Receipt };
  const pid = (() => { try { return Number(readFileSync(pidFile, 'utf8')); } catch { return 0; } })();
  let left = false; if (pid) try { process.kill(pid, 0); left = true; process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  return { outcome, receipt: outcome.receipt, started: pid > 0, left };
}

const late = Array.from({ length: 8 }, (_, i) => `b${i}.test.ts`);
const CASES: Record<Case, { title: string; check: (r: Awaited<ReturnType<typeof play>>) => Record<string, boolean> }> = {
  'FAR-LATE': { title: 'A group of far tests that does not end leaves an answer, its names, and no program behind', check: r => ({ answer: r.receipt?.verdict === 'GREEN', cut: r.receipt?.selection.cut === true,
    counted: r.receipt?.selection.tests === 8 && r.receipt.selection.of === 16, named: JSON.stringify(r.receipt?.selection.late) === JSON.stringify(late), hung: r.started, nothingLeft: !r.left }) },
  'OWN-LATE': { title: "A PR whose own test does not end gets no answer", check: r => ({ hung: r.started, notMeasured: r.outcome.rc === null && r.receipt === undefined }) },
  'OWN-RED': { title: "A PR's own failure stays red beside far tests that do not end", check: r => ({ red: r.receipt?.verdict === 'RED', which: JSON.stringify(r.receipt?.failures) === '["hub.test.ts > hub"]', named: r.receipt?.selection.late?.length === 8 }) },
  'ROOM-FOR-MAIN': { title: 'A slow failure sets aside the time it needs again on main, so no later group begins', check: r => ({ answer: r.receipt?.verdict === 'GREEN', notBegun: !r.started,
    counted: r.receipt?.selection.tests === 8 && r.receipt.selection.cut && r.receipt.selection.late === undefined }) },
  'FAR-RED-FIRST': { title: 'A far failure that was measured stays red when a later group does not end', check: r => ({ red: r.receipt?.verdict === 'RED', which: JSON.stringify(r.receipt?.failures) === '["a3.test.ts > a3"]', named: r.receipt?.selection.late?.length === 8 }) },
};

export const simWorldScenarios: readonly SimWorldScenario[] = (Object.keys(CASES) as Case[]).map(which => ({ id: `CHEAP-CHECK-${which}`, title: CASES[which].title,
  async run(ctx: SimWorldScenarioContext) {
    const r = await play(ctx, which), got = CASES[which].check(r), wrong = Object.keys(got).filter(k => !got[k]);
    return wrong.length ? { ok: false as const, reason: 'the check answers wrongly about far tests that do not end', diff: `${wrong.join(', ')} · ${JSON.stringify(r.receipt ?? r.outcome).slice(0, 400)}` } : { ok: true as const };
  } }));

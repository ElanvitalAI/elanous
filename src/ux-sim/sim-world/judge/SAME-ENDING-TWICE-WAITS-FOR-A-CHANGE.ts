// 12-30, 02:00–06:27: 359 proof runs went to 78 cells. One failed proof ran 17 times in 105 minutes with one error, a passed one 15 times, and 1,354 cells
// with their scenes on main had never had a run. Real: the judge's round, the desk ledger, git. Synthetic: the clock and the servers that run the jobs.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import { butlerWorld, DeskWorld, deskPort } from '../supervisors/gate-desk.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'SAME-ENDING-TWICE-WAITS-FOR-A-CHANGE', TWO_HOURS_MIN = 120, ONE_DAY_MIN = 24 * 60, INSTALLS = 4;

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A proof that failed twice the same way runs again only when something it reads has changed', async run(ctx) {
  const repo = mkdtempSync(join(ctx.universeRoot, 'same-ending-')), git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=op', '-c', 'user.email=op@example.invalid', '-C', repo, ...args], { encoding: 'utf8' }).trim();
  const put = (file: string, text: string) => { mkdirSync(join(repo, 'src'), { recursive: true }); writeFileSync(join(repo, file), text); };
  const install = (note: string) => { put('src/other.ts', `// ${note}\n`); git('add', '-A'); git('commit', '-qm', note); return git('rev-parse', 'HEAD'); };
  git('init', '-q');
  for (const i of [0, 1, 2]) { put(`src/gd-${i}.test.ts`, `import { value } from './gd-${i}.js';\nvalue();\n`); put(`src/gd-${i}.ts`, `export const value = () => ${i};\n`); }
  const w = new DeskWorld(job => ({ mins: 3, end: 'done', rc: job.params.cell === 'GD-1' ? 0 : 1 }));
  try {
    const b = butlerWorld(w, 3), letters: string[] = [];
    const ports = (): ButlerPorts => ({ ...b.ports(deskPort(w)), cellReviewContext: { repo } as ButlerPorts['cellReviewContext'], post: (key, _to, body) => { letters.push(`${key} ${body}`); return 1; } });
    const runs = () => [0, 1, 2].map(i => w.launches.filter(l => { const j = w.store.read(l.key); return j?.kind === 'e4-evidence' && j.params.cell === `GD-${i}`; }).length);
    const round = async (build: string, minutes = TWO_HOURS_MIN) => { w.now += minutes * 60_000; await runTick(b.view(build) as ButlerView, ports()); w.step(6); await runTick(b.view(build) as ButlerView, ports()); };
    for (let n = 0; n < INSTALLS; n++) await round(install(`install ${n}`));
    const still = runs();
    put('src/gd-0.ts', `export const value = () => 10 + ${ctx.seed};\n`); await round(install('the product file of the first proof'));
    const changed = runs();
    const last = git('rev-parse', 'HEAD'); await round(last, ONE_DAY_MIN);
    const nextDay = runs();
    const said = letters.filter(l => l.startsWith('e4-waits:GD-2')).length;
    ctx.recorder.event('judge.same-ending', { still, changed, nextDay, said });
    const diffs = [
      still[0] === 2 && still[2] === 2 ? '' : `two failed proofs ran ${still[0]} and ${still[2]} times over ${INSTALLS} installs that changed nothing they read, expected 2 and 2`,
      still[1] === 1 ? '' : `a passed proof ran ${still[1]} times, expected 1`,
      changed[0] === 3 ? '' : `after its product file changed the first proof has ${changed[0]} runs, expected 3`,
      changed[2] === 2 ? '' : `another product file started the third proof: ${changed[2]} runs, expected 2`,
      nextDay[2] === 3 ? '' : `a day later the third proof has ${nextDay[2]} runs, expected 3`,
      said === 1 ? '' : `the wait of the third proof was said ${said} times, expected once`,
    ].filter(Boolean);
    return diffs.length ? simWorldFailure(diffs.join(' · ')) : { ok: true };
  } finally { w.cleanup(); }
} }];

// MEASURED-RED-IS-TOLD — S: the light check runs a PR's own tests first, then types, public imports and the rule files, and the desk stops it after 15 minutes.
// C: 12-29 #61349, #60080: the PR's own test was red (and green on main) after 9 minutes; the check went on, was stopped and answered nothing, three times.
// Q: how does a red that is known reach the author? A: past `red_ends_sec` such a check starts no further step and answers. Real: the check's script, git, bun
// test over a small repository. Replaced: the type checker and the public import gate (they write that they ran) and the minutes that have passed.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildPregateLightScript } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

interface Said { failure: string | null; steps: { name: string }[]; notMeasured: string[] }

function lightCheck(root: string, o: { late: boolean; prTest: string; mainTest?: string; conflict?: boolean }): { said: Said; ran: string } {
  const repo = mkdtempSync(join(root, 'told-')), ran = join(repo, '..', `ran-${repo.slice(-6)}`);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const put = (path: string, text: string) => { mkdirSync(join(repo, path, '..'), { recursive: true }); writeFileSync(join(repo, path), text); };
  const mark = (name: string) => `require('node:fs').writeFileSync(${JSON.stringify(ran)} + '-${name}', '');`;
  const own = (body: string) => `import { expect, test } from 'bun:test';\ntest('own', () => { ${body} });\n`;
  git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
  put('scripts/ci-typecheck-changed.ts', `${mark('types')} process.exit(0);\n`);
  put('scripts/ci-public-export-import-gate.ts', `// --new-since\n${mark('imports')} process.exit(0);\n`);
  put('package.json', JSON.stringify({ scripts: { 'test:deterministic': 'bun test' } }));
  put('rules/rule.test.ts', `import { test } from 'bun:test';\ntest('rule', () => { ${mark('rules')} });\n`);
  put('src/a.test.ts', own(o.mainTest ?? 'expect(1).toBe(1);'));
  git('add', '-A'); git('commit', '-qm', 'base'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  put('src/a.test.ts', own(o.prTest)); put('src/a.ts', 'export const a = 1;\n');
  git('add', '-A'); git('commit', '-qm', 'pr'); git('checkout', '-q', '--detach');
  if (o.conflict) { const head = git('rev-parse', 'HEAD'); git('checkout', '-q', 'HEAD~1'); put('src/a.ts', 'export const a = 2;\n'); git('add', '-A'); git('commit', '-qm', 'main moved'); git('update-ref', 'refs/remotes/origin/main', 'HEAD'); git('checkout', '-q', head); }
  const script = buildPregateLightScript({ tests: ['rules/rule.test.ts'], timeoutSec: 60 });
  const text = o.late ? script.replace(/redEndsMs = \d+/u, 'redEndsMs = 0') : script;
  let out = '';
  try { out = execFileSync(process.execPath, ['-e', text], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (error) { out = String((error as { stdout?: string }).stdout ?? ''); }
  const said = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(out)?.[1];
  if (!said) throw new Error(`no answer: ${out.slice(-400)}`);
  return { said: JSON.parse(said) as Said, ran: ['types', 'imports', 'rules'].filter(n => existsSync(`${ran}-${n}`)).join() };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MEASURED-RED-IS-TOLD', title: 'A light check that has measured a red in the PR tells it before its time is over',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'told-')), all = 'types,imports,rules', bad = 'expect(1).toBe(2);';
    try {
      const late = lightCheck(root, { late: true, prTest: bad });
      if (late.ran || late.said.failure !== 'focused' || late.said.notMeasured.join() !== 'changed-tsc,public-imports,ratchet' || late.said.steps.some(s => late.said.notMeasured.includes(s.name)))
        return simWorldFailure('C1: a known red went on into further steps, or left them out without a word', JSON.stringify(late).slice(0, 600));
      const clash = lightCheck(root, { late: false, prTest: 'expect(1).toBe(1);', conflict: true });
      if (clash.ran || clash.said.failure !== 'merge-main' || clash.said.notMeasured.join() !== 'public-imports,ratchet')
        return simWorldFailure('C3: a PR that conflicts with main was measured further, or the steps were left out without a word', JSON.stringify(clash).slice(0, 600));
      const rest = [
        ['C2: a red measured early did not get every step', { late: false, prTest: bad }, 'focused'],
        ['E1: a check without a red left steps out', { late: true, prTest: 'expect(1).toBe(1);' }, null],
        ['E2: a red that main has too stopped the check', { late: true, prTest: bad, mainTest: bad }, null],
      ] as const;
      for (const [why, how, failure] of rest) {
        const got = lightCheck(root, how);
        if (got.ran !== all || got.said.failure !== failure || got.said.notMeasured.length) return simWorldFailure(why, JSON.stringify(got).slice(0, 600));
      }
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];

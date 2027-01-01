// LIGHT-RULES-SIDE-BY-SIDE — S: the last step of the light check runs 68 rule files, in one process, one after the other, for 4 to 7 minutes.
// C: 12-28 and 12-29, 18 of 40 checks that ran out of their 15 minutes had every other step done and stopped in this one.
// Q: can the files run side by side without a different answer? A: `ratchet.at_once` at a time, each in its own process; one that fails beside others runs again
// alone, and only that run counts. Real: the check's script, git, bun test over a small repository. Replaced: the type checker (always passes).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildPregateLightScript } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

interface Said { failure: string | null; steps: { name: string; exit: number; timedOut?: boolean }[]; ratchetBaseline?: { newRed?: string[] }; at: string }

function lightCheck(root: string, rules: Record<string, string>, atOnce: number, timeoutSec = 60): Said {
  const repo = mkdtempSync(join(root, 'side-')), at = `${repo}-log`;
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const put = (path: string, text: string) => { mkdirSync(join(repo, path, '..'), { recursive: true }); writeFileSync(join(repo, path), text); };
  const rule = (name: string, body: string) => `import { appendFileSync, existsSync, readFileSync } from 'node:fs'; import { expect, test } from 'bun:test';
test('${name}', async () => { const at = ${JSON.stringify(at)}; appendFileSync(at, '${name}\\n'); const ran = () => readFileSync(at, 'utf8').trim().split('\\n'); ${body} });\n`;
  git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
  put('scripts/ci-typecheck-changed.ts', 'process.exit(0);\n');
  put('package.json', JSON.stringify({ scripts: { 'test:deterministic': 'bun test' } }));
  for (const name of Object.keys(rules)) put(`rules/${name}.test.ts`, rule(name, ''));
  git('add', '-A'); git('commit', '-qm', 'base'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  for (const [name, body] of Object.entries(rules)) put(`rules/${name}.test.ts`, rule(name, body));
  put('notes.md', 'x\n');
  git('add', '-A'); git('commit', '-qm', 'pr'); git('checkout', '-q', '--detach');
  // The rule files are the PR's own tests too: this check asks for the last step alone.
  const text = buildPregateLightScript({ tests: ['rules/*.test.ts'], timeoutSec, atOnce }).replace('for (const f of ownTests(codeFiles)) focusedSet.add(f);', "focusedSet.add('own/own.test.ts');");
  put('own/own.test.ts', "import { expect, test } from 'bun:test'; test('own', () => { expect(1).toBe(1); });\n");
  let out = '';
  try { out = execFileSync(process.execPath, ['-e', text], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (error) { out = String((error as { stdout?: string }).stdout ?? ''); }
  const said = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(out)?.[1];
  if (!said) throw new Error(`no answer: ${out.slice(-400)}`);
  return { ...JSON.parse(said) as Said, at: existsSync(at) ? readFileSync(at, 'utf8').trim() : '' };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIGHT-RULES-SIDE-BY-SIDE', title: 'The rule files of a light check run side by side and answer as if each ran alone',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'side-'));
    const together = "for (let i = 0; i < 400 && new Set(ran()).size < 3; i++) await Bun.sleep(25); expect(new Set(ran()).size).toBeGreaterThan(2);";
    const ratchet = (said: Said) => said.steps.find(s => s.name === 'ratchet');
    const say = (said: Said) => JSON.stringify({ failure: said.failure, step: ratchet(said), red: said.ratchetBaseline, ran: said.at.split('\n') }).slice(0, 600);
    try {
      const side = lightCheck(root, { a: together, b: together, c: together }, 3);
      if (side.failure !== null || ratchet(side)?.exit !== 0 || side.at.split('\n').length !== 3) return simWorldFailure('C1: three rule files did not run beside each other', say(side));
      const nervous = lightCheck(root, { a: 'await Bun.sleep(300);', b: "expect(ran().filter(n => n === 'b').length).toBe(2);" }, 2);
      if (nervous.failure !== null || nervous.at.split('\n').filter(n => n === 'b').length !== 2) return simWorldFailure('C2: a file that fails only beside others was not asked again alone', say(nervous));
      const red = lightCheck(root, { a: '', b: 'expect(1).toBe(2);', c: '' }, 3);
      if (red.failure !== 'ratchet' || red.ratchetBaseline?.newRed?.length !== 1 || !red.ratchetBaseline.newRed[0]!.includes('b.test.ts')) return simWorldFailure('E1: a real red was not named', say(red));
      // An error outside any test, in a file that is not the last one.
      const loose = lightCheck(root, { a: "}); void Promise.reject(new Error('left alone')); test('more', async () => {", b: '', c: '' }, 3);
      if (loose.failure !== 'ratchet') return simWorldFailure('E1: an error outside any test was lost between the runs', say(loose));
      const late = lightCheck(root, { a: '', b: 'await Bun.sleep(60_000);' }, 2, 3);
      if (late.failure !== 'ratchet' || !ratchet(late)?.timedOut || late.ratchetBaseline?.newRed) return simWorldFailure('E2: a run that did not end in time was taken as an answer', say(late));
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];

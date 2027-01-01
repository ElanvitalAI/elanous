// 12-30: the full round of the judge runs the compiled program, its one-cell worker the source. The version of the rules was a hash of the functions' text
// inside the running program, so one build had two versions, and every refusal and every proof request of the one looked outdated to the other.
// Real: the judge's rules, loaded by two programs. Synthetic: the compiler, as a loader that gives a local name of the same file a short one (the real one takes a minute and 3 GB a seed).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'ONE-RULES-VERSION-FOR-BOTH-JUDGES', LIMIT_MS = 60_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'The compiled judge and its source worker name the same version of the rules', async run(ctx) {
  const repo = resolve(import.meta.dir, '../../../..'), dir = mkdtempSync(join(ctx.universeRoot, 'rules-version-')), entry = join(dir, 'entry.ts'), compiler = join(dir, 'compiler.ts');
  writeFileSync(entry, `import { RULES_VERSION, judgeCell } from ${JSON.stringify(join(repo, 'src/judge-butler/done-when.ts'))};\nprocess.stdout.write(JSON.stringify({ version: RULES_VERSION, text: judgeCell.toString().length }));\n`);
  writeFileSync(compiler, `import { readFileSync } from 'node:fs';\nBun.plugin({ name: 'compiler', setup(build) { build.onLoad({ filter: /judge-butler\\/done-when\\.ts$/ }, ({ path }) => ({
    contents: readFileSync(path, 'utf8').replaceAll('const candidate =', 'const cand =').replaceAll('candidate.', 'cand.').replaceAll('return candidate;', 'return cand;'), loader: 'ts' })); } });\n`);
  const run = (args: string[]) => { const r = spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', timeout: LIMIT_MS });
    try { return JSON.parse(r.stdout) as { version: string; text: number }; } catch { return { version: '', text: 0, why: (r.stderr ?? '').slice(-300) }; } };
  const source = run([entry]), compiled = run(['--preload', compiler, entry]);
  ctx.recorder.event('judge.rules-version', { source: source.version, compiled: compiled.version });
  if (!/^[0-9a-f]{12}$/u.test(source.version) || !compiled.version) return simWorldFailure(`a program named no version: ${JSON.stringify({ source, compiled })}`);
  if (source.text === compiled.text) return simWorldFailure('the second program holds the same text: nothing was measured');
  if (compiled.version !== source.version) return simWorldFailure(`one build, two versions of the rules: source ${source.version}, compiled ${compiled.version}`);
  return { ok: true };
} }];

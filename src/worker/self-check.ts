// BODY-WRAP-SELF-CHECK — the `check` node of graphs/goal-flow/body-wrap.yaml. On 12-23 two of twenty fleet pull requests passed their first
// review: the scene did not walk the product path, a failed read passed for «empty» or «yes», one stuck item stopped the rest. A body
// that is asked whether it checked says yes, so it hands in lines to cut instead, and this runs the scene without each of them.
// Observe = the words of one refusal · judge = exit codes of runs in a copy of the folder · recover = the same session gets the words.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { markFolder } from './body-wrap.js';

export const SELF_CHECK = 'self-check.json';
const PROVES = ['fix', 'unread', 'stuck'] as const;
type Proves = (typeof PROVES)[number];
export interface Edit { readonly file: string; readonly was: string; readonly now: string }
interface Cut extends Edit { readonly proves: Proves }
type Git = (args: string[]) => string;
export type CheckRun = (cwd: string, argv: readonly string[], ms: number, signal: AbortSignal) => Promise<{ readonly code: number | null; readonly out: string }>;

/** What the body is told with its goal, and again with every refusal. */
export const selfCheckInstruction = (dir: string): string => `Commit your work; do not push it and do not open a pull request: the fleet does both after its check.
The check reads ${join(dir, SELF_CHECK)}, which you write before you end:
{"run":"<world/SCENE of your sim scene, or a list of test files>","cuts":[{"proves":"fix","file":"src/…","was":"<exact text, once in the file>","now":"<what stands there without it>"}],"none":{"unread":"…","stuck":"…"}}
It runs \`run\` on a copy of your folder: green as it is, and red after each single cut. Give one cut for each of these:
- fix: the line that makes the goal true. A scene that does not start where production starts stays green without it.
- unread: the line that says «could not read» when a file, git, the network or a ledger fails, instead of an empty list, 0 or «yes».
- stuck: the line that lets the other items go on when one fails or hangs.
Only when the change adds no read, or no loop, give the reason in \`none\` instead; a reviewer reads it.`;

/** What a change does to the product: every file but tests, scenes, words and pictures, in whatever language it is. A file this list does not know counts. */
const ASIDE = /^(?:\.elanous\/debug|docs|tests?|\.rules|src\/ux-sim)\/|\.(?:test|fixture|d)\.[cm]?[jt]sx?$|\.(?:md|txt|png|jpe?g|gif|webp|svg|ico)$/u;
export const isProduct = (file: string): boolean => !ASIDE.test(file);
export const productFiles = (git: Git, base: string, to: string, filter = 'ACDMRT'): string[] => git(['diff', '--name-only', '-z', '--no-renames', `--diff-filter=${filter}`, startOf(git, base, to), to]).split('\0')
  .filter(f => f && isProduct(f));
/** Where the change starts. A body that took a newer main did not write what landed there. */
function startOf(git: Git, base: string, to: string): string {
  let main = '';
  try { main = git(['merge-base', 'refs/remotes/origin/main', to]).trim(); git(['merge-base', '--is-ancestor', base, main]); return main; } catch { return git(['merge-base', base, to]).trim(); }
}

const quoted = (text: string): string => `\`${text.trim().replace(/\s+/gu, ' ').replaceAll('`', "'").slice(0, 200)}\``;
/** A cut that ends the run by itself proves no line. Letting a caught error through again is the one way a missing catch looks. */
export const crashes = (c: Edit): boolean => /\bthrow\b|\bprocess\s*\.\s*(?:exit|abort|kill)|\bPromise\s*\.\s*reject|\bsys\.exit|\braise\b/u.test(c.now.replace(/catch\s*\((\w+)\)\s*\{\s*throw \1;?\s*\}/gu, m => c.was.includes('catch') ? '' : m)) && !/\bthrow\b|\braise\b/u.test(c.was);

/** The run ended because the file no longer loads or a name is gone: that says nothing about what the scene asks. */
export const BROKEN = /SyntaxError|Cannot find (?:module|package)|Export named|ParseError|IndentationError|ReferenceError|TypeError|error: (?:Unexpected|Expected|Could not resolve)/u;

/** The cut line stays in its file as words. A test that only looks for it in the source is still green then, and is refused. */
export function asWords({ file, was }: Edit): string {
  if (/\.[cm]?[jt]sx?$/u.test(file) && !was.includes('*/')) return `/*\n${was}\n*/\n`;
  return /\.(?:py|ya?ml|toml|sh)$/u.test(file) ? `${was.split('\n').map(l => `# ${l}`).join('\n')}\n` : '';
}

/** The files as they are, committed or not, as one commit. */
export function folderCommit(git: Git): string {
  const at = markFolder(git);
  return git(['rev-parse', `${at.head}^{tree}`]).trim() === at.tree ? at.head
    : git(['-c', 'user.name=body-wrap', '-c', 'user.email=body-wrap@example.invalid', 'commit-tree', at.tree, '-p', at.head, '-m', 'checked files']).trim();
}

export const liveCheckRun = (env: Readonly<Record<string, string | undefined>>): CheckRun => (cwd, argv, ms, signal) => new Promise(done => {
  const here: Record<string, string | undefined> = { ...env, ELANOUS_RUNTIME_ROOT: cwd }; let out = '';
  const child = spawn(argv[0]!, argv.slice(1), { cwd, env: here as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  const stop = () => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* it has ended */ } };
  const timer = setTimeout(stop, ms);
  signal.addEventListener('abort', stop, { once: true });
  const end = (code: number | null, more = '') => { clearTimeout(timer); signal.removeEventListener('abort', stop); done({ code, out: out + more }); };
  for (const s of [child.stdout, child.stderr]) s.on('data', d => { out = (out + String(d)).slice(-20_000); });
  child.on('error', e => end(null, String(e)));
  child.on('close', code => end(code));
});

/** `no` = the words for the body, null when the evidence holds or there is no product change to prove. `report` goes into the pull request, for its reviewer. */
export async function selfCheck(input: { readonly git: Git; readonly checkout: string; readonly base: string; readonly dir: string; readonly runMs: number; readonly run: CheckRun; readonly signal: AbortSignal }): Promise<{ readonly no: string | null; readonly report: string }> {
  const { git, dir, signal } = input, to = folderCommit(git), product = productFiles(git, input.base, to), cuttable = productFiles(git, input.base, to, 'AM');
  if (!product.length) return { no: null, report: '' };
  const no = (why: string) => ({ no: `self-check: ${why}\n${selfCheckInstruction(dir)}`, report: '' });
  if (!cuttable.length) return no(`this change only deletes product files (${product.slice(0, 8).join(', ')}), and a cut cannot prove that. Say so in your last answer: a person reads it`);
  let raw: { run?: unknown; cuts?: unknown; none?: Partial<Record<Proves, unknown>> };
  try { raw = JSON.parse(readFileSync(join(dir, SELF_CHECK), 'utf8')) ?? {}; }
  catch (error) { return no(existsSync(join(dir, SELF_CHECK)) ? `${SELF_CHECK} cannot be read: ${String(error).slice(0, 200)}` : `${SELF_CHECK} is missing`); }
  const scene = typeof raw.run === 'string' && /^[\w-]+\/[\w-]+$/u.test(raw.run) ? raw.run : null;
  const tests = Array.isArray(raw.run) && raw.run.length && raw.run.every(f => typeof f === 'string' && /^(?!.*\.\.)[\w./-]+\.test\.tsx?$/u.test(f) && !f.startsWith('-')) ? raw.run as string[] : null;
  if (!scene && !tests) return no('`run` names no scene and no test file');
  const cuts = (Array.isArray(raw.cuts) ? raw.cuts : []) as Cut[];
  for (const p of PROVES) if (!cuts.some(c => c?.proves === p) && (p === 'fix' || typeof raw.none?.[p] !== 'string' || (raw.none[p] as string).trim().length < 20)) return no(`no cut for «${p}»${p === 'fix' ? '' : ' and no reason in `none`'}`);
  const at = (ref: string, file: string) => { try { return git(['show', `${ref}:${file}`]); } catch { return ''; } };
  for (const c of cuts) {
    if (!PROVES.includes(c?.proves) || typeof c.file !== 'string' || typeof c.was !== 'string' || typeof c.now !== 'string' || !c.was.trim() || c.was === c.now) return no('a cut needs proves, file, was and now, and must change something');
    if (!cuttable.includes(c.file)) return no(`the cut for «${c.proves}» is in ${c.file}, which is not a product file of this change (${cuttable.slice(0, 8).join(', ')})`);
    if (crashes(c)) return no(`the cut for «${c.proves}» crashes on purpose, and any scene goes red then. Give the wrong answer the code would give without the line`);
    if (at(to, c.file).split(c.was).length !== 2) return no(`«was» of the cut for «${c.proves}» is not exactly once in ${c.file}`);
    if (c.proves === 'fix' && at(input.base, c.file).includes(c.was)) return no(`the cut for «fix» is a line that stood in ${c.file} before this change`);
  }
  if (cuts.length > 2 && new Set(cuts.map(c => `${c.file}\0${c.was}`)).size === 1) return no('one line stands for all three points. Name the line of each');
  const copy = mkdtempSync(join(dirname(dir), 'check-'));
  // Every run starts from the same files: what the last one left in the copy is no result of the next.
  const run = () => { git(['-C', copy, 'clean', '-qfdx', '-e', 'node_modules']); return input.run(copy, scene ? ['bun', 'bin/elanous.mjs', 'sim', 'run', scene, '--seeds', '1'] : ['bun', 'test', ...tests!.map(f => `./${f}`)], input.runMs, signal); };
  const tail = (out: string) => out.trim().split('\n').slice(-6).join('\n').slice(-600);
  try {
    git(['worktree', 'add', '-q', '--detach', '--force', copy, to]);
    for (const m of ['node_modules', 'apps/pwa/node_modules']) if (existsSync(join(input.checkout, m)) && existsSync(dirname(join(copy, m))) && !existsSync(join(copy, m))) symlinkSync(join(input.checkout, m), join(copy, m));
    const whole = await run();
    if (whole.code !== 0) return no(`${scene ?? tests!.join(' ')} is not green on your files (exit ${whole.code ?? `none within ${input.runMs / 60_000} minutes`}):\n${tail(whole.out)}`);
    const green: string[] = [];
    for (const c of cuts) {
      const file = join(copy, c.file), text = readFileSync(file, 'utf8');
      writeFileSync(file, `${text.split(c.was).join(c.now)}\n${asWords(c)}`);
      const r = await run();
      writeFileSync(file, text);
      if (signal.aborted) return no('it was stopped');
      if (r.code === 0) green.push(`«${c.proves}» (${c.file}: ${c.was.trim().split('\n')[0]!.slice(0, 120)})`);
      else if (r.code === null) return no(`the run without «${c.proves}» did not end within ${input.runMs / 60_000} minutes`);
      else if (BROKEN.test(r.out)) return no(`without «${c.proves}» the file no longer loads or crashes on a name or type, which proves nothing. Give a «now» that still runs:\n${tail(r.out)}`);
    }
    return green.length ? no(`${scene ?? tests!.join(' ')} stays green without ${green.join(' and ')}. It does not walk that line (one that reads the source text does not count): start it where production starts, and break the read or the item in it`)
      : { no: null, report: [`Self-check: \`${scene ?? tests!.join(' ')}\` is green on commit ${to.slice(0, 12)} and red after each of these cuts.`, ...cuts.map(c => `- ${c.proves}: ${c.file} · ${quoted(c.was)} → ${quoted(c.now)}`),
        ...PROVES.filter(p => !cuts.some(c => c.proves === p)).map(p => `- ${p}: not cut. The body says: ${quoted(String(raw.none?.[p]))}`)].join('\n') };
  } finally {
    try { git(['worktree', 'remove', '--force', copy]); } catch { rmSync(copy, { recursive: true, force: true }); try { git(['worktree', 'prune']); } catch { /* the folder is gone */ } }
  }
}

// BODY-WRAP-SELF-CHECK — the `check` node of graphs/goal-flow/body-wrap.yaml. On 12-23 two of twenty fleet pull requests passed their first
// review: the scene did not walk the product path, a failed read passed for «empty» or «yes», one stuck item stopped the rest. A body
// that is asked whether it checked says yes, so it hands in lines to cut instead, and this runs the scene without each of them.
// Observe = the words of one refusal · judge = exit codes of runs in a copy of the folder · recover = the same session gets the words.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadWrapPolicy, markFolder, type WrapAsk } from './body-wrap.js';

export const SELF_CHECK = 'self-check.json';
const PROVES = ['fix', 'unread', 'stuck'] as const;
type Proves = (typeof PROVES)[number] | (string & {});
export interface Edit { readonly file: string; readonly was: string; readonly now: string }
interface Cut extends Edit { readonly proves: Proves }
export type { Cut };
type Git = (args: string[]) => string;
export type CheckRun = (cwd: string, argv: readonly string[], ms: number, signal: AbortSignal) => Promise<{ readonly code: number | null; readonly out: string }>;

/** What the body is told with its goal, and again with every refusal. */
export const selfCheckInstruction = (dir: string, asks: readonly WrapAsk[] = loadWrapPolicy().asks): string => {
  const cuts = asks.filter(a => a.by === 'cut'), free = cuts.filter(a => !a.must).map(a => a.name), callers = asks.find(a => a.by === 'callers');
  return `Commit your work; do not push it and do not open a pull request: the fleet does both after its check.
The check reads ${join(dir, SELF_CHECK)}, which you write before you end:
{"run":"<world/SCENE of your sim scene, or a list of test files>","cuts":[{"proves":"fix","file":"src/…","was":"<exact text, once in the file>","now":"<what stands there without it>"}],"none":{${free.map(n => `"${n}":"…"`).join(',')}}${callers ? ',"callers":{"src/…#function":"fixed: … | same: … | test: src/….test.ts"}' : ''}}
It runs \`run\` on a copy of your folder: green as it is, and red after each single cut. Give one cut for each of these:
${cuts.map(a => `- ${a.name}: ${a.ask}.`).join('\n')}
${free.length ? `Only when the change has no place for ${free.join(', ')}, give the reason in \`none\` instead; a reviewer reads it.` : ''}${callers ? `
\`callers\`: ${callers.ask}. \`bun bin/elanous.mjs land self-check --callers\` lists them; leave it out when it lists none.` : ''}`;
};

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

const DECLARES = /^(?:export\s+)?(?:default\s+)?(?:declare\s+|abstract\s+|async\s+)*(?:function\*?|class|const|let)\s+([A-Za-z_$][\w$]*)/u;
const METHOD = /^(?: {2}|\t)(?:(?:public|private|protected|static|async|override|get|set)\s+)*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\(/u;
/** The top-level declaration each line stands in, and in a class the method (`Class.method`); '' above the first one. */
function homes(text: string): string[] {
  let now = '', inClass = false;
  return text.split('\n').map(l => {
    const top = DECLARES.exec(l)?.[1];
    if (top) { now = top; inClass = /\bclass\s/u.test(l); }
    else if (/^\}/u.test(l)) { const was = now; now = now.split('.')[0]!; return was; }
    else if (inClass) { const m = METHOD.exec(l)?.[1]; if (m) now = m === 'constructor' ? now.split('.')[0]! : `${now.split('.')[0]}.${m}`; }
    return now;
  });
}
const word = (name: string): RegExp => new RegExp(`(?<![\\w$])${name.replaceAll('$', '\\$')}(?![\\w$])`, 'u');
/** Every place in the product that uses a function this change edited and that stood there before. One in three first-review findings of 12-23
 *  was a fix that held for one user of a function and not for the next; a body that writes the list from memory leaves that one out.
 *  A method is looked for as `.method(` in files that name its class or take something from its file. One that travels in an object is not found. */
export function callersOf(git: Git, base: string, to: string, max: number): { readonly at: string; readonly uses: readonly string[] }[] {
  const code = (f: string) => /\.[cm]?[jt]sx?$/u.test(f), from = startOf(git, base, to), sites = new Map<string, Set<string>>();
  for (const file of productFiles(git, base, to, 'M').filter(code)) {
    const text = git(['show', `${to}:${file}`]), home = homes(text), before = new Set(homes(git(['show', `${from}:${file}`]))), edited = new Set<string>();
    for (const [, start, count] of git(['diff', '-U0', '--no-color', '--no-ext-diff', from, to, '--', file]).matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gmu))
      for (let i = Number(start), end = i + Math.max(1, Number(count ?? 1)); i < end; i++) { const h = home[i - 1]; if (h && before.has(h)) edited.add(h); }
    for (const said of edited) {
      const [owner, method] = said.split('.') as [string, string?], name = method ?? owner;
      const use = method ? new RegExp(`\\.\\s*${word(method).source}\\s*\\(`, 'u') : word(name), from1 = file.split('/').at(-1)!.replace(/\.[^.]+$/u, '');
      const exported = !!method || new RegExp(`^export\\s[^=(]*${word(name).source}|export\\s*\\{[^}]*${word(name).source}`, 'mu').test(text);
      let hits = [file];
      // git grep ends with 1 when it finds nothing; the file itself always holds the name, so an error here is an error
      if (exported) hits = git(['grep', '-lwF', '-e', name, to, '--', '*.ts', '*.tsx', '*.mts', '*.js', '*.mjs']).split('\n').filter(Boolean).map(l => l.slice(to.length + 1)).filter(f => f === file || !ASIDE.test(f));
      for (const f of hits) {
        const body = f === file ? text : git(['show', `${to}:${f}`]);
        // a word of the same spelling is no user: another file takes the name in with an import, or calls it on the module
        if (method && f !== file && !word(owner).test(body) && !new RegExp(`from\\s*['"][^'"]*\\b${word(from1).source}(?:\\.[cm]?js)?['"]`, 'u').test(body)) continue;
        if (!method && f !== file && !new RegExp(`\\{[^{}]*${word(name).source}[^{}]*\\}\\s*(?:=|from)|\\.\\s*${word(name).source}\\s*\\(`, 'u').test(body)) continue;
        const h = f === file ? home : homes(body);
        let inImport = false;
        body.split('\n').forEach((line, i) => {
          if (/^\s*(?:import|export)\s*(?:type\s*)?[{*]/u.test(line)) inImport = true;
          const skip = inImport || /^\s*(?:const|let)\s*\{[^}]*\}\s*=\s*await\s+import\(/u.test(line) || /^\s*(?:\/\/|\*|\/\*)/u.test(line) || h[i] === said && f === file;
          if (inImport && /['"]\s*;?\s*$/u.test(line)) inImport = false;
          if (skip || !use.test(line)) return;
          const at = `${f}#${h[i] || 'top'}`;
          sites.set(at, (sites.get(at) ?? new Set()).add(said));
        });
      }
    }
  }
  if (sites.size > max) for (const [at, uses] of [...sites]) { const f = at.split('#')[0]!; sites.delete(at); sites.set(f, new Set([...sites.get(f) ?? [], ...uses])); }
  return [...sites].map(([at, uses]) => ({ at, uses: [...uses].sort() })).sort((a, b) => a.at.localeCompare(b.at));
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

export interface SelfCheckResult { readonly no: string | null; readonly report: string; /** what the runner saw, for a receipt */ readonly ran?: { readonly run: string; readonly commit: string; readonly cuts: readonly (Cut & { readonly exit: number })[] } }
/** `no` = the words for the body, null when the evidence holds or there is no product change to prove. `report` goes into the pull request, for its reviewer. */
export async function selfCheck(input: { readonly git: Git; readonly checkout: string; readonly base: string; readonly dir: string; readonly runMs: number; readonly run: CheckRun; readonly signal: AbortSignal;
  readonly asks?: readonly WrapAsk[]; readonly callersMax?: number }): Promise<SelfCheckResult> {
  const policy = input.asks && input.callersMax ? null : loadWrapPolicy(), asks = input.asks ?? policy!.asks, byCut = asks.filter(a => a.by === 'cut');
  const { git, dir, signal } = input, to = folderCommit(git), product = productFiles(git, input.base, to), cuttable = productFiles(git, input.base, to, 'AM');
  if (!product.length) return { no: null, report: '' };
  const no = (why: string) => ({ no: `self-check: ${why}\n${selfCheckInstruction(dir, asks)}`, report: '' });
  if (!cuttable.length) return no(`this change only deletes product files (${product.slice(0, 8).join(', ')}), and a cut cannot prove that. Say so in your last answer: a person reads it`);
  let raw: { run?: unknown; cuts?: unknown; none?: Record<string, unknown>; callers?: Record<string, unknown> };
  try { raw = JSON.parse(readFileSync(join(dir, SELF_CHECK), 'utf8')) ?? {}; }
  catch (error) { return no(existsSync(join(dir, SELF_CHECK)) ? `${SELF_CHECK} cannot be read: ${String(error).slice(0, 200)}` : `${SELF_CHECK} is missing`); }
  const scene = typeof raw.run === 'string' && /^[\w-]+\/[\w-]+$/u.test(raw.run) ? raw.run : null;
  const tests = Array.isArray(raw.run) && raw.run.length && raw.run.every(f => typeof f === 'string' && /^(?!.*\.\.)[\w./-]+\.test\.tsx?$/u.test(f) && !f.startsWith('-')) ? raw.run as string[] : null;
  if (!scene && !tests) return no('`run` names no scene and no test file');
  const cuts = (Array.isArray(raw.cuts) ? raw.cuts : []) as Cut[];
  for (const { name: p, must } of byCut) if (!cuts.some(c => c?.proves === p) && (must || typeof raw.none?.[p] !== 'string' || (raw.none[p] as string).trim().length < 20)) return no(`no cut for «${p}»${must ? '' : ' and no reason in `none`'}`);
  const at = (ref: string, file: string) => { try { return git(['show', `${ref}:${file}`]); } catch { return ''; } };
  for (const c of cuts) {
    if (!byCut.some(a => a.name === c?.proves) || typeof c.file !== 'string' || typeof c.was !== 'string' || typeof c.now !== 'string' || !c.was.trim() || c.was === c.now) return no('a cut needs proves, file, was and now, and must change something');
    if (!cuttable.includes(c.file)) return no(`the cut for «${c.proves}» is in ${c.file}, which is not a product file of this change (${cuttable.slice(0, 8).join(', ')})`);
    if (crashes(c)) return no(`the cut for «${c.proves}» crashes on purpose, and any scene goes red then. Give the wrong answer the code would give without the line`);
    if (at(to, c.file).split(c.was).length !== 2) return no(`«was» of the cut for «${c.proves}» is not exactly once in ${c.file}`);
    if (byCut.find(a => a.name === c.proves)!.must && at(input.base, c.file).includes(c.was)) return no(`the cut for «${c.proves}» is a line that stood in ${c.file} before this change`);
  }
  if (cuts.length > 2 && new Set(cuts.map(c => `${c.file}\0${c.was}`)).size === 1) return no(`one line stands for all ${cuts.length} points. Name the line of each`);
  const users = asks.some(a => a.by === 'callers') ? callersOf(git, input.base, to, input.callersMax ?? policy!.callersMax) : [], said = users.map(u => ({ ...u, says: String(raw.callers?.[u.at] ?? '').trim() })), covering = new Set<string>();
  const open = said.filter(u => {
    const [, kind, rest] = /^(fixed|same|test)\s*:\s*(.+)$/su.exec(u.says) ?? [];
    if (kind === 'test' && /^(?!.*\.\.)[\w./-]+\.test\.tsx?$/u.test(rest!) && !rest!.startsWith('-') && at(to, rest!)) { covering.add(rest!); return false; }
    return !(kind === 'fixed' && product.includes(u.at.split('#')[0]!)) && !(kind === 'same' && rest!.trim().length >= 20);
  });
  if (open.length) return no(`${open.length} of ${users.length} places that use an edited function have no answer in \`callers\` («fixed:» only for a file this change edits, «same:» with the reason, «test:» with a test file that exists):\n${open.map(u => `- "${u.at}" uses ${u.uses.join(', ')}${u.says ? ` · you said: ${u.says.slice(0, 80)}` : ''}`).join('\n')}`);
  const copy = mkdtempSync(join(dirname(dir), 'check-'));
  // Every run starts from the same files: what the last one left in the copy is no result of the next.
  const run = (files = tests) => { git(['-C', copy, 'clean', '-qfdx', '-e', 'node_modules']); return input.run(copy, scene && files === tests ? ['bun', 'bin/elanous.mjs', 'sim', 'run', scene, '--seeds', '1'] : ['bun', 'test', ...files!.map(f => `./${f}`)], input.runMs, signal); };
  const tail = (out: string) => out.trim().split('\n').slice(-6).join('\n').slice(-600);
  try {
    git(['worktree', 'add', '-q', '--detach', '--force', copy, to]);
    for (const m of ['node_modules', 'apps/pwa/node_modules']) if (existsSync(join(input.checkout, m)) && existsSync(dirname(join(copy, m))) && !existsSync(join(copy, m))) symlinkSync(join(input.checkout, m), join(copy, m));
    const whole = await run();
    if (whole.code !== 0) return no(`${scene ?? tests!.join(' ')} is not green on your files (exit ${whole.code ?? `none within ${input.runMs / 60_000} minutes`}):\n${tail(whole.out)}`);
    if (covering.size) {
      const covered = await run([...covering]);
      if (covered.code !== 0) return no(`the tests that you named for \`callers\` are not green (exit ${covered.code ?? 'none in time'}):\n${tail(covered.out)}`);
    }
    const green: string[] = [], exits: number[] = [];
    for (const c of cuts) {
      const file = join(copy, c.file), text = readFileSync(file, 'utf8');
      writeFileSync(file, `${text.split(c.was).join(c.now)}\n${asWords(c)}`);
      const r = await run();
      writeFileSync(file, text);
      if (signal.aborted) return no('it was stopped');
      exits.push(r.code ?? -1);
      if (r.code === 0) green.push(`«${c.proves}» (${c.file}: ${c.was.trim().split('\n')[0]!.slice(0, 120)})`);
      else if (r.code === null) return no(`the run without «${c.proves}» did not end within ${input.runMs / 60_000} minutes`);
      else if (BROKEN.test(r.out)) return no(`without «${c.proves}» the file no longer loads or crashes on a name or type, which proves nothing. Give a «now» that still runs:\n${tail(r.out)}`);
    }
    return green.length ? no(`${scene ?? tests!.join(' ')} stays green without ${green.join(' and ')}. It does not walk that line (one that reads the source text does not count): start it where production starts, and break the read or the item in it`)
      : { no: null, ran: { run: scene ?? tests!.join(' '), commit: to, cuts: cuts.map((c, i) => ({ ...c, exit: exits[i]! })) }, report: [`Self-check: \`${scene ?? tests!.join(' ')}\` is green on commit ${to.slice(0, 12)} and red after each of these cuts.`, ...cuts.map(c => `- ${c.proves}: ${c.file} · ${quoted(c.was)} → ${quoted(c.now)}`),
        ...byCut.filter(a => !cuts.some(c => c.proves === a.name)).map(a => `- ${a.name}: not cut. The body says: ${quoted(String(raw.none?.[a.name]))}`),
        ...said.map(u => `- ${u.at} uses ${u.uses.join(', ')} · ${u.says.startsWith('test') ? `${quoted(u.says)}, green here` : `the body says: ${quoted(u.says)}`}`)].join('\n') };
  } finally {
    try { git(['worktree', 'remove', '--force', copy]); } catch { rmSync(copy, { recursive: true, force: true }); try { git(['worktree', 'prune']); } catch { /* the folder is gone */ } }
  }
}

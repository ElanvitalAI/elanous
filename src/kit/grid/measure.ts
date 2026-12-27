// GRID-CAPTAIN-MEASURES. S: a body ends with a receipt that says of each condition «proven». C: those are its words; a red test, a file that
// runs no test and a test made easier all read the same. Q: what does the captain take? A: what it ran itself, on the commit it was given.
// Each condition names what shows it (`show`): test files, scenes, «kept» (no test was made easier), «neighbours» (the tests next to the product
// files that changed), «own» (the tests and scenes the change brings itself, for work whose test nobody could name before). It is green when that runs green on the commit. A test the body changed must also be green as it was before, and a test the
// body wrote must be red without its product change. A test or scene that was out of date has no product change to take out: there the body names a line
// of the product, and the captain cuts it. It is seen only when a check that stood there before the body came goes red by it, and the body added lines only. A line it changed may now ask for the
// wrong answer of a broken product, and that goes red by a cut too: then a reader in a new conversation sees the line before and after, and both have to say yes. Where that does not hold, or nothing is named, the condition stands on the body's words only.
// Observe = the line per condition · judge = these runs · recover = red goes back to a body with the output, words only goes to a reader.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { asWords, BROKEN, crashes, isProduct, productFiles, type CheckRun, type Edit } from '../../worker/self-check.js';
import { sceneOnce } from '../../worker/wrap-author.js';

export type Shown = { readonly state: 'green' | 'red' | 'said'; readonly by: string; /** half of a proof: red without the named line, but a line that stood there was changed. The yes of a reader in a new conversation is the other half */ readonly half?: true };
export interface MeasureInput {
  readonly repo: string; readonly folder: string; readonly run: CheckRun; readonly runMs: number;
  /** Where the work started: the base of the chunk; for an open pull request its head and the main commit it took. */
  readonly refs: readonly [string, ...string[]]; /** The merge of these the captain made: what it already joined is not the body's work */ readonly joined?: string; /** null = the body changed nothing */ readonly head: string | null;
  readonly lines: readonly { readonly id: string; readonly show: readonly string[]; readonly cut?: Edit }[];
}
/** What a test or scene asks: its checks, and the words it says when one fails. */
const CHECKS = [/\bassert(?:\.\w+)?\(/gu, /\bexpect\(/gu, /[!=]==/gu, /\bdiff\b/gu, /\b(?:test|it)(?:\.each)?\(/gu];
export const checksIn = (text: string): number[] => CHECKS.map(c => text.match(c)?.length ?? 0);
const wordsIn = (text: string): string[] => text.split('\n').filter(l => !/\b(?:id|title|module|reason): *['"`]/u.test(l) || /\b(?:assert|expect)\b/u.test(l))
  .flatMap(l => [...l.matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/gu)].flatMap(m => m[2]!.split(/\$\{[^}]*\}/u))).map(w => w.trim()).filter(w => w.length > 11 && w.includes(' '));
const TEST = /\.test\.[jt]sx?$/u, WORDS = /\.(?:md|txt|png|jpe?g|gif|webp|svg|ico)$/u;

export async function measure(input: MeasureInput): Promise<Map<string, Shown>> {
  const { repo, folder, refs, runMs } = input, head = input.head ?? refs[0], signal = new AbortController().signal, tree = join(folder, 'tree');
  const git = (args: string[]): string => {
    const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 }), said = r.stderr || String(r.error);
    if (r.status !== 0) throw new Error(`git ${args[0]}: ${said.trim().slice(0, 300)}`);
    return r.stdout;
  };
  const has = (ref: string, file: string): boolean => spawnSync('git', ['cat-file', '-e', `${ref}:${file}`], { cwd: repo }).status === 0;
  const differs = (ref: string): string[] => git(['diff', '--name-only', '-z', '--no-renames', ref, head]).split('\0').filter(Boolean);
  // What the body did itself: a file that is as one of the starting points had it came from there.
  const [first, ...rest] = [...refs, ...(input.joined ? [input.joined] : [])].map(differs), changed = first!.filter(f => rest.every(d => d.includes(f)));
  const productOf = new Set(refs.flatMap(ref => productFiles(git, ref, head))), product = changed.filter(f => productOf.has(f)), aside = changed.filter(f => !productOf.has(f) && !WORDS.test(f));
  const old = aside.filter(f => refs.some(r => has(r, f)));
  const sceneAt = (ref: string, s: string): boolean => spawnSync('git', ['grep', '-qE', `^ *- id: ${s.split('/')[1]} *$`, ref, '--', 'src/ux-sim/worlds/packs'], { cwd: repo }).status === 0;
  const stoodAt = (ref: string, what: string): boolean => TEST.test(what) ? has(ref, what) : sceneAt(ref, what);
  rmSync(folder, { recursive: true, force: true }); mkdirSync(folder, { recursive: true });
  /** Green = it ended well and ran something. A case may take a minute: how busy this server is, is no condition of the work. */
  const ask = async (what: string): Promise<{ green: boolean; by: string; out: string; /** the server ended it for its memory: neither green nor red */ killed?: true }> => {
    const test = TEST.test(what); if (test && !existsSync(join(tree, what))) return { green: false, by: `${what} is not there`, out: '' };
    const r = await input.run(tree, test ? ['bun', 'test', '--timeout', '60000', `./${what}`] : sceneOnce(what), runMs, signal);
    const n = Number((test ? /^\s*(\d+) pass\s*$/mu : /^GREEN .* pass (\d+)\/\1\b/mu).exec(r.out)?.[1] ?? 0);
    if (r.code === 0 && n > 0) return { green: true, by: `${what}: ${n} pass`, out: r.out };
    if (r.code === 137 || /oom.?kill|heap out of memory/iu.test(r.out)) return { green: false, killed: true, by: `${what}: ended for its memory, so it is not measured`, out: '' }; // not-policy: 137 = SIGKILL
    const end = r.code === 0 ? 'nothing ran green' : r.code === null ? `no end within ${runMs / 60_000} minutes` : `exit ${r.code}`;
    return { green: false, by: `${what}: ${end} · ${r.out.trim().split('\n').filter(l => /fail|RED|rror|expected|received|diff/iu.test(l)).slice(0, 6).join(' | ').slice(0, 500)}`, out: r.code === null ? '' : r.out };
  };
  const inTree = (args: string[]) => git(['-C', tree, ...args]);
  /** The tree of the commit, with some files as another commit has them. */
  const stand = (at = head, from?: string, files: readonly string[] = []): void => {
    inTree(['checkout', '-q', '-f', '--detach', at]); inTree(['clean', '-qfdx', '-e', 'node_modules']);
    if (!from) return;
    const there = files.filter(f => has(from, f));
    if (there.length) inTree(['checkout', '-q', from, '--', ...there]);
    for (const f of files) if (!there.includes(f)) rmSync(join(tree, f), { force: true });
  };
  const show = async (what: string): Promise<Shown> => {
    stand(); const now = await ask(what);
    if (!now.green) return { state: now.killed ? 'said' : 'red', by: now.by };
    const stood = refs.filter(r => stoodAt(r, what));
    if (!stood.length) {
      if (!product.length) return { state: 'said', by: `${what} is new and no product file changed: it proves nothing by itself` };
      stand(head, refs[0], product);
      const bare = await ask(what); if (bare.killed) return { state: 'said', by: bare.by };   // a run that was ended is no proof that the change was needed
      return bare.green ? { state: 'said', by: `${what} is new and stays green without the change of the product` } : { state: 'green', by: `${now.by}, and red without the change` };
    }
    let shownWithout = '', half: true | undefined;
    for (const r of stood) {
      const mine = old.filter(f => has(r, f)); if (!mine.length) continue;
      stand(head, r, mine);
      const before = await ask(what); if (before.green) continue;
      if (before.killed) return { state: 'said', by: before.by };
      const no = await withoutCut(what, r, mine, now.out);
      if (no) return { state: 'said', by: `${what} is green only with the tests or scenes the body changed (${mine.slice(0, 4).join(', ')}): ${no}` };
      for (const f of mine) shownBy.set(f, new Set([...(shownBy.get(f) ?? []), what]));
      const moved = movedIn(r, mine); if (moved) { half = true; for (const f of mine) if (movedIn(r, [f])) halfBy.add(f); }
      shownWithout = `${moved ? `. Lines that stood there were changed; does each still ask for what is right?\n${moved}\n` : ''}; it held something out of date, and a check that stood there before is red without «${cutOf(what)!.was.trim().slice(0, 120)}» in ${cutOf(what)!.file}`;
    }
    return half ? { state: 'said', half, by: `${now.by}${shownWithout}` } : { state: 'green', by: `${now.by}${shownWithout}` };
  };
  const cutOf = (what: string): Edit | undefined => input.lines.find(l => l.cut && l.show.includes(what))?.cut;
  /** Lines that stood in these files and do not any more, with what stands there now. Imports and words for people ask nothing. */
  const movedIn = (was: string, files: readonly string[]): string => {
    const lines = git(['diff', '-U0', '--no-renames', was, head, '--', ...files]).split('\n').filter(l => !/^(?:index|---) /u.test(l));
    return lines.some(l => /^-(?!\s*(?:$|import\b|\/\/|\*|\/\*))/u.test(l)) ? (all => all.length > 6000 ? `${all.slice(0, 6000)}\n(there is more: git diff ${was.slice(0, 12)} ${head.slice(0, 12)} -- ${files.join(' ')})` : all)(lines.join('\n')) : '';
  };
  const halfBy = new Set<string>(), shownBy = new Map<string, Set<string>>(), text = (ref: string, f: string): string => has(ref, f) ? git(['show', `${ref}:${f}`]) : '';
  /** Why a changed test or scene is still not shown, or null: the named line of the product is taken out, and a check from before the body goes red. */
  const withoutCut = async (what: string, was: string, mine: readonly string[], green: string): Promise<string | null> => {
    const c = cutOf(what); if (!c) return 'no line of the product is named without which it is red';
    if (!isProduct(c.file) || !has(head, c.file)) return `the named line is not in a file of the product (${c.file.slice(0, 120)})`;
    if (crashes(c)) return 'the named cut stops the run by itself, and everything is red then';
    if (text(head, c.file).split(c.was).length !== 2) return `the named line does not stand exactly once in ${c.file}`;
    for (const f of mine) {
      const before = checksIn(text(was, f)), after = checksIn(text(head, f)), [put, took] = git(['diff', '--numstat', was, head, '--', f]).split('\t').map(Number);
      if (!has(head, f) || after.some((n, i) => n < before[i]!) || took! > put!) return `${f} asks for less than before`;
    }
    stand(); const at = join(tree, c.file); writeFileSync(at, `${readFileSync(at, 'utf8').split(c.was).join(c.now)}\n${asWords(c)}`);
    const r = await ask(what); if (r.green) return 'it stays green without the named line';
    if (!r.out || /=infra-error\b/u.test(r.out) || BROKEN.test(r.out)) return 'without the named line the run breaks or has no end, and that shows nothing';
    const flat = (s: string) => s.replace(/\s+/gu, ' '), said = flat(r.out), before = flat(green);
    const kept = mine.flatMap(f => { const now = text(head, f); return wordsIn(text(was, f)).filter(w => now.includes(w)); });
    const failed = r.out.split('\n').filter(l => l.startsWith('(fail) ')), named = mine.flatMap(f => { const now = text(head, f); return [...text(was, f).matchAll(/\b(?:test|it)\(\s*(['"`])((?:(?!\1|\$\{).)+)\1/gu)].map(m => m[2]!).filter(n => n.length > 3 && now.includes(n)); });
    return named.some(n => failed.some(l => l.includes(n))) || kept.some(w => said.includes(flat(w)) && !before.includes(flat(w))) ? null : 'it is red without the named line, but not by a check that stood there before and says what it asks';
  };
  /** The scenes a file holds. A file that holds none is shared, and what else rests on it is not known here. */
  const scenesOf = (f: string): string[] => {
    const packs = spawnSync('git', ['grep', '-lF', f, head, '--', 'src/ux-sim/worlds/packs'], { cwd: repo, encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(l => l.slice(l.indexOf(':') + 1));
    return packs.flatMap(p => text(head, p).split(/^(?= *- )/mu).filter(item => item.includes(f)).map(item => `${p.split('/')[4]}/${/\bid: *['"]?([\w-]+)/u.exec(item)?.[1]}`));
  };
  const seen = new Map<string, Shown>();
  const once = async (what: string): Promise<Shown> => { const had = seen.get(what), s = had ?? await show(what); seen.set(what, s); return s; };
  const kept = async (): Promise<Shown> => {
    if (!old.length) return { state: 'green', by: 'no test and no scene that was there has changed' };
    const other = old.filter(f => !TEST.test(f) && !((all: string[]) => all.length && all.every(s => shownBy.get(f)?.has(s)))(scenesOf(f))); 
    if (other.length) {
      // A reader has no command: whether they run is seen here, whether they still ask for as much is for the reader. A shared file may hold many scenes.
      const all = [...new Set(other.flatMap(scenesOf))], ran = all.length <= 6 ? all : [], before: string[] = [];
      for (const what of ran) {
        if ((await once(what)).state !== 'red') continue;
        // Red before this work too: it is not what the change did, and the reader is told.
        if (!stoodAt(refs[0], what)) return (await once(what));
        stand(refs[0]); if ((await ask(what)).green) return (await once(what)); before.push(what);
      }
      const green = ran.filter(w => !before.includes(w));
      return { state: 'said', by: `changed and to be read: ${other.slice(0, 4).join(', ')}${green.length ? `. Run on this commit and green: ${green.join(', ')}` : ''}${before.length ? `. Red on this commit, and red before this work too: ${before.join(', ')}` : ''}` };
    }
    for (const f of old.filter(o => TEST.test(o))) { const s = await once(f); if (s.state !== 'green' && !s.half) return s; }
    const half = old.filter(f => halfBy.has(f)); if (half.length) return { state: 'said', half: true, by: `lines that stood in ${half.slice(0, 4).join(', ')} were changed; is each test and scene as strict as before?` };
    return { state: 'green', by: `${old.length} changed tests or scenes ask for as much as before` };
  };
  const own = async (): Promise<Shown> => {
    const main = refs.at(-1)!, files = differs(main), packs = files.filter(f => /^src\/ux-sim\/worlds\/packs\/[\w-]+\/[\w./-]+\.ya?ml$/u.test(f));
    const scenes = packs.flatMap(f => [...git(['diff', '-U0', main, head, '--', f]).matchAll(/^\+ *- id: ([\w-]+) *$/gmu)].map(m => `${f.split('/')[4]}/${m[1]}`));
    const mine = [...files.filter(f => TEST.test(f) && has(head, f)), ...scenes]; if (!mine.length) return { state: 'said', by: 'the change brings no test and no scene of its own' };
    const bad: Shown[] = []; for (const f of mine) { const s = await once(f); if (s.state === 'red') return s; if (s.state === 'said') bad.push(s); }
    return bad.find(b => !b.half) ?? bad[0] ?? { state: 'green', by: `its own: ${mine.slice(0, 6).join(', ')}` };
  };
  const neighbours = async (): Promise<Shown> => {
    if (!product.length) return { state: 'green', by: 'no product file changed' };
    const next = [...new Set(product.flatMap(f => ['.test', '.sim.test'].map(t => f.replace(/(\.[cm]?[jt]sx?)$/u, `${t}$1`))))].filter(f => TEST.test(f) && has(head, f));
    if (!next.length) return { state: 'said', by: 'no test stands next to the changed files' };
    for (const f of next) {
      const s = await once(f); if (s.state === 'green') continue;
      if (s.state === 'red' && has(refs[0], f)) { stand(refs[0]); if (!(await ask(f)).green) continue; }   // it was red before this work
      return s;
    }
    return { state: 'green', by: `${next.length} test files next to the change are no worse` };
  };
  const out = new Map<string, Shown>();
  try {
    git(['worktree', 'add', '-q', '--detach', '--force', tree, head]);
    for (const m of ['node_modules', 'apps/pwa/node_modules', 'apps/desktop/node_modules']) if (existsSync(join(repo, m)) && existsSync(dirname(join(tree, m)))) symlinkSync(join(repo, m), join(tree, m));
    for (const l of input.lines) {
      const got: Shown[] = []; for (const s of l.show) got.push(s === 'kept' ? await kept() : s === 'neighbours' ? await neighbours() : s === 'own' ? await own() : await once(s));
      out.set(l.id, got.find(g => g.state === 'red') ?? got.find(g => g.state === 'said' && !g.half) ?? got.find(g => g.state === 'said')
        ?? (got.length ? { state: 'green', by: got.map(g => g.by).join(' · ') } : { state: 'said', by: 'nothing is named that shows it' }));
    }
  } finally { spawnSync('git', ['worktree', 'remove', '--force', tree], { cwd: repo }); rmSync(folder, { recursive: true, force: true }); }
  return out;
}

// One question for both conversations. Only the scene on main can stand behind a quote, even when the same prompt shows a diff and a red run.
import { posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';
import { debug } from '../../debug/log.js';
import { sameRunningCode } from './same-run.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { bindPlannedScenes } from '../requirement-judge/contract-evidence.js';
import { isUndoProductPath } from '../undo-records/product-path.js';
import type { DoorCell, ReadingIn } from './door.js';
import { sensitiveContract } from './sensitive.js';
import { drivenUnnamed, unnamedFact, unnamedOn } from './unnamed.js';
import { contractHash, criticalPoints, promiseRows, promiseScenes, proofHashes, proofHolds, READERS, readerVerdict, readingVerdict, speakingProofs, weighed, withoutChange, type CellProof, type CellReading, type CheckedPoint, type OneReading, type ProofRecord, type ReadingVerdict, type RowReading, type SceneResult } from './index.js';
import type { GoalContract } from '../goal-contract/index.js';

// Keep the five slots and the words of verify.py. The readings already in the store were asked this very question.
const P = `You check whether a simulation scene is enough evidence that a finished piece of software keeps its promise. You did not write any of it.

What a machine already measured: with the product change in place the scene is green; with the changed product files put back to their old text, or with the proposed counterfactual product line applied, the scene is red, with the red text below; on today's main the scene is green twice and again after the break is removed. Do not question that. Decide what the scene looks at. A row that only promises «without the repair the scene is red» or «the change taken out brings the failure back» is answered by this measurement: seen, no hole.

THE PROMISE, row by row (C = the core, E = an edge, U = a synthetic event sent through the shipped entry):
%s

What stands after an arrow in a row: "pinned" = this case behaved so already and the scene fixes that behaviour as it is today; it does NOT say that something (a server, a card, a seat) is pinned, held or kept. "fixed" = this case is what the work repaired. When a pinned row names only a case and no result, it is covered by a check of what the product does in that case.

THE GOAL of the piece of work, written before the promise:
%s

THE PRODUCT CHANGE (minus = old, plus = new):
%s

RED TEXT WITHOUT THE CHANGE:
%s

THE SCENE, as it is on main today:
%s

For every row answer:
- "seen": true if a check of the scene looks at the result that this row promises, produced by the real product code (an imported stand-in for an outside device, clock, network or model is fine; a copy of the product logic inside the scene is not). A row may be covered by a check that carries another row's name. Background, history, causes and reference numbers in the row are not promises.
  For a C row "seen" is about its main result: true when that is checked even if a further clause is not (then the hole is "edge"), false when it is not (then the hole is "critical").
- "line": the line of the scene that checks it, copied word for word ("" if none).
- "hole": "none" if the row is covered; otherwise what is missing:
  "critical" = one of these only:
     1. the main result of a C row (what someone gets because of this change) is not looked at by any check, or a check shows the opposite;
     1b. a C row states a count, a time, a period or a share as what someone gets ("every 5 minutes", "2 drafts", "one card"), and no check counts it, or the check lets through less than the row says (the row says 5 minutes, the check allows 10);
     2. you can point at a line of the shown product code that fails in ordinary, everyday use of what the C row promises (name that line in "text");
     3. what is missing touches money, secrets, permissions, deletion that cannot be undone, or customer data.
  "edge" = everything else that is missing: a further clause or detail of a C row whose main result is checked, a rare case, a boundary value, a second variant, a repeat, a wording, or an E or U row that no check looks at while the main results of the C rows are checked. A U row that repeats what the C rows say is covered when the scene sends that event through the real product code, whatever names or numbers it uses.
- "text": for a hole, one plain English sentence that names the case and the result that should be checked ("" if none).
Also answer "goal": compare the promise with the GOAL. "covers" is
  "whole" = the promise asks for the main result that the goal names, and no further point of the goal is missing;
  "detail" = it asks for that main result, but a further point of the goal is missing (a second case, a number, a limit, a reader, a record);
  "less" = the main result itself is missing: someone who got only what the promise says would not have what the goal was written for.
  These never count as missing: how the work is proved (scenes, seeds, mutations, test counts, receipts), numbers to be measured after an installation, file or function names, background, and steps that the goal gives to others. "text": the missing point, one plain English sentence ("" for whole).
Answer with JSON only: {"goal":{"covers":"whole","text":""},"rows":[{"row":"C1","seen":true,"line":"","hole":"none","text":""}]}`;

// NO-RED-BEFORE-IN-THE-JUDGE: the same question for a scene that was not red without the change. What happened is told in plain words, and the line that shows the promise has to be named.
const MACHINE = P.split('\n').find(l => l.startsWith('What a machine already measured:'))!, RED_HEAD = 'RED TEXT WITHOUT THE CHANGE:\n%s';
const HAPPENED = { passes: 'the scene PASSES TOO. So its being green does not show by itself that the change does anything', nothing: 'the run says NOTHING: the scene did not start or the code did not load, so no check of it spoke' };
const plainly = (form: string, without: 'passes' | 'nothing', broken = false): string => form
  .replace(MACHINE, () => `What a machine already measured: with the product change in place the scene is green, and on today's main it is green. Do not question that. ${broken ? 'With one line of the product broken on purpose (COUNTERFACTUAL BREAK below)' : 'With the change taken out again'} ${HAPPENED[without]}. Nobody asks for a red run here; you decide by reading whether the scene shows that the promise is kept.
The question that decides: ${without === 'passes' ? `this scene also passes ${broken ? 'with that line broken' : 'without the change'}: ` : `no run shows what the scene does ${broken ? 'with that line broken' : 'without the change'}: `}which line then shows that the promise is kept? For every C row that must be a check that runs the real product code and compares what happened with what the row promises. A check that only looks whether something exists, that compares a value with itself or with one the scene wrote, that repeats the product logic, or that would stay green when the product did the opposite of the promise, is no such line. When you cannot name one for a C row, answer "seen": false, "line": "", "hole": "critical" for it.`)
  .replace(RED_HEAD, () => 'WHAT THE SCENE SAID WITHOUT THE CHANGE (empty = it passed):\n%s');

// A plain question about named points, with the facts and the measure of the question above. It does not say who named them or what hangs on the answer.
const [FACTS, ASKED] = P.split('For every row answer:\n') as [string, string];
const POINTS = `${FACTS}POINTS that a check list for this scene names. Each one belongs to a row of the promise, or to the goal:
%s

Look at each point by itself, in the scene and in the product change. For every point answer:
- "line": the line of the scene that checks the main result of that row, copied word for word ("" if no check of the scene looks at it).
- "hole": how much the point weighs when the scene is to stand for the promise:
  "none" = the scene checks it already, or the promise does not ask for it; otherwise
${ASKED.slice(ASKED.indexOf('  "critical" = one of these only:'), ASKED.indexOf('- "text": for a hole'))}  For a point of the goal: "critical" = someone who got only what the promise says would not have what the goal was written for; "edge" = a further point of the goal is missing in the promise.
- "text": one plain English sentence that gives the reason.
Answer with JSON only: {"points":[{"point":1,"line":"","hole":"none","text":""}]}`;

const GOAL = 6000, DIFF = 30000, RED = 3500, SCENE = 90000, SHORT = 7; // not-policy: character windows and shortest discarded quote of the original question
const cut = (s: string, n: number): string => s.length <= n ? s : Array.from(s.slice(0, n * 2)).slice(0, n).join('');
const flat = (s: string): string => s.replace(/\s+/gu, ' ').trim();
interface Row { readonly id: string; readonly text: string; readonly expect?: string }
interface Context { readonly rows: readonly Row[]; readonly scene: string; readonly shipped: boolean; /** the scene was not red without the change */ readonly noRed?: boolean }
interface Question { readonly rows: readonly Row[]; readonly goal: string; readonly diff: string; readonly red: string; readonly scene: string; readonly events?: readonly string[]; /** product files the scene drives and no other product file uses */ readonly unnamed?: readonly string[]; /** what the scene did without the change, when it was not red */ readonly without?: 'passes' | 'nothing'; /** no landing was taken out: a product line was broken on purpose */ readonly broken?: boolean }
export const readingQuestion = (input: Question): string => question(P, input);
export const pointsQuestion = (input: Question, points: readonly { row: string; text: string }[]): string => question(POINTS, input, points.map((p, i) => `${i + 1}. [${p.row}] ${p.text.replace(/\s+/gu, ' ').trim()}`).join('\n'));
function question(form: string, input: Question, points = ''): string {
  const rows = input.rows.map(r => `${r.id}: ${r.text}${r.expect && !r.text.includes(r.expect) ? ' -> ' + r.expect : ''}`).join('\n');
  const parts = [rows, cut(input.goal, GOAL), cut(input.diff, DIFF), cut(input.red, RED), cut(input.scene, SCENE), points];
  const told = (input.without ? plainly(form, input.without, input.broken) : form).replace(/%s/gu, () => parts.shift()!), prompt = input.unnamed?.length ? `${told}\n${unnamedFact(input.unnamed)}` : told;
  return input.events?.length ? `${prompt}\nRECORDED EVENTS (the readers may use these as evidence, never as a missing-id refusal): ${input.events.join(', ')}` : prompt;
}

type Git = (...args: string[]) => string;
const testFile = /(?:^|\/)(?:tests?|__tests__|fixtures?|__fixtures__|testdata)\/|\.(?:test|spec)\./iu;
/** The scene of a proof that holds for this promise, as one reader of the whole cell sees it: what it says and what it said when it ran. */
export function shownScene(repo: string, cell: string, contract: GoalContract, main: string, records: readonly ProofRecord[]): { readonly at: string; readonly text: string } | null {
  const p = speakingProofs(records).get(cell); if (!p?.at || p.contractHash !== contractHash(contract) || !proofHolds(p, contract)) return null;
  const git = gitAt(repo), g: Git = (...args) => { const r = git([...args]); if (r.status !== 0 && args[0] !== 'grep') throw new Error(r.stderr.trim()); return r.stdout; };
  const said = (name: string, runs: readonly SceneResult[]): string => runs.map(r => `${name}: ${r.scene} ${r.green ? 'green' : `red: ${r.line}`}${r.events?.length ? ` · events ${r.events.join(', ')}` : ''}`).join('\n');
  return { at: p.at, text: [said('With the change', p.with), said(`Without the change (${p.reverted.join(', ')})`, p.without), said('On main', p.onmain), sceneText(g, main, p.scenes)].filter(Boolean).join('\n') };
}
function sceneText(g: Git, main: string, refs: readonly string[]): string {
  const base = 'src/ux-sim/sim-world/', tracked = new Set(g('ls-tree', '-r', '--name-only', main, 'src/ux-sim').split('\n').filter(f => f && !testFile.test(f)));
  const files: string[] = [], source = new Map<string, string>();
  const show = (file: string): string => { if (!source.has(file)) source.set(file, g('show', `${main}:${file}`)); return source.get(file)!; };
  for (const ref of refs) {
    const [world, id] = ref.split('/');
    if (!/^[\w.-]+\/[\w.-]+$/u.test(ref)) throw new Error(`invalid scene ${ref}`);
    const direct = [...tracked].filter(f => f.toLowerCase() === `${base}${ref}.ts`.toLowerCase());
    if (direct.length) { files.push(...direct); continue; }
    // A pack can name a module that carries several scenes and has none of their names.
    const hits = (dir: string): string[] => g('grep', '-lF', '-e', id!, main, '--', dir).split('\n').map(l => l.slice(main.length + 1)).filter(f => tracked.has(f));
    let file: string | undefined;
    for (const pack of hits(`src/ux-sim/worlds/packs/${world}/`).filter(f => /\.ya?ml$/u.test(f))) {
      const data = parse(show(pack)) as { world?: string; scenarios?: { id: string; module?: string }[] };
      if (data?.world === world) file = data.scenarios?.find(s => s.id === id)?.module ?? file;
    }
    file ??= hits(`${base}${world}/`).find(f => f.endsWith('.ts') && [...show(f).matchAll(/(?:^|[^A-Za-z])id: *['"`]([\w.-]+)['"`]/gmu)].some(m => m[1] === id));
    if (!file || !tracked.has(file) || !file.startsWith(base)) throw new Error(`no scene file on main for ${ref}`);
    files.push(file);
  }
  // One hop only. Neither a product import nor a neighbouring test is part of the scene.
  for (const file of [...files]) for (const [, spec] of show(file).matchAll(/from ['"](\.[^'"]+)['"]/gu)) {
    const path = posix.join(posix.dirname(file), spec!).replaceAll('.js', '.ts');
    if (tracked.has(path) && !files.includes(path) && !/\/(types|kernel|world-registry|index|recorder)\.ts$/u.test(path)) files.push(path);
  }
  return cut(files.map(f => `// ===== ${f} =====\n${show(f)}`).join('\n\n'), SCENE);
}

// Preserve quoted text while removing comments, so a comment cannot become a caller.
function withoutComments(text: string): string {
  return text.replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu, (match, quoted: string | undefined) => quoted ?? ' '.repeat(match.length));
}
function used(g: Git, main: string, files: readonly string[]): boolean {
  return files.some(file => {
    const name = posix.basename(file).replace(/\.[a-z]+$/u, '');
    return g('grep', '-lF', '-e', name, main, '--', 'src', 'bin', 'apps', 'scripts', 'graphs', 'policies').split('\n').some(line => {
      const path = line.slice(main.length + 1);
      if (!path || path === file || testFile.test(path) || path.startsWith('src/ux-sim/')) return false;
      const raw = g('show', `${main}:${path}`), base = posix.basename(path);
      const markup = /\.(?:md|mdx|html?|vue|svelte|xml|astro)$/iu.test(path);
      let text = withoutComments(markup ? raw.replace(/<!--[\s\S]*?-->/gu, m => ' '.repeat(m.length)) : raw);
      const hashKind = /\.(?:ya?ml|sh|bash|zsh|toml|py)$/iu.test(path) || /^(?:Dockerfile|Makefile)$/iu.test(base)
        || /^#![^\n]*\b(?:sh|bash|zsh|python\d*|env)\b/iu.test(raw);
      if (hashKind) text = text.replace(/#.*$/gmu, '');
      else text = text.replace(/^[ \t]*#[^\n]*/gmu, '');
      const target = file.replace(/\.[cm]?[jt]sx?$/u, '');
      // Only explicit module references or exact paths count, never a bare identifier.
      for (const match of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/gu)) {
        const spec = match[1]!;
        if (spec.startsWith('.') && posix.normalize(posix.join(posix.dirname(path), spec)).replace(/\.[cm]?[jt]sx?$/u, '') === target) return true;
      }
      for (const match of text.matchAll(/["']([^"'\n]+)["']/gu)) {
        const value = match[1]!;
        if (value.startsWith('.') && posix.normalize(posix.join(posix.dirname(path), value)).replace(/\.[cm]?[jt]sx?$/u, '') === target) return true;
        if (value === file || value === target) return true;
      }
      return (path.startsWith('graphs/') || path.startsWith('policies/') || path.startsWith('scripts/') || path.startsWith('bin/'))
        && text.split(/[^\w./-]+/u).includes(file);
    });
  });
}

// not-policy: the thirty characters between a repair and its removal are part of verify.py's MACH expression
const MACH = /(수리를|고침을) (끄|빼|되돌)|(repair|change|fix)[^.]{0,30}(taken out|removed|undone|disabled)|without the (repair|change|fix)/iu;
type Answer = Pick<OneReading, 'rows' | 'goal'> & { verdict: ReadingVerdict | 'unquoted' | 'not-shipped' };
/** Lines of an answer that can be a check: a comment looks at nothing. */
const checks = (line: string): string[] => line.replaceAll('\\n', '\n').split('\n').map(flat).filter(l => Array.from(l).length > SHORT && !/^(?:\/\/|\/\*|\*)/u.test(l));
/** Does every row that is called seen quote a line that stands in the scene? */
function quoted(rows: readonly RowReading[], context: Context): boolean {
  const src = flat(cut(context.scene, SCENE));
  for (const r of rows) {
    if (!r.seen || !context.noRed && context.rows.some(q => q.id === r.row && MACH.test(q.text))) continue;
    const lines = r.line.replaceAll('\\n', '\n').split('\n').map(flat).filter(l => Array.from(l).length > SHORT);
    if (!lines.length || lines.filter(l => !src.includes(l.replace(/[ ;,]+$/u, ''))).length > lines.length / 2) return false;
  }
  return true;
}
export function readAnswer(text: string, context: Context): Answer {
  const none = { verdict: 'no-answer', rows: [] } as const;
  // Some turns repeat the whole answer twice (cx.ask).
  const raw = text.trim(), half = raw.length / 2, once = raw.slice(0, half) === raw.slice(half) ? raw.slice(half) : raw;
  let answer: { goal?: OneReading['goal']; rows?: RowReading[] };
  try { answer = JSON.parse(once.match(/\{.*\}/su)?.[0] ?? ''); } catch { return none; }
  const covers = answer.goal?.covers;
  if (!covers || !['whole', 'detail', 'less'].includes(covers) || !Array.isArray(answer.rows)) return none;
  const goal = { covers, text: String(answer.goal?.text ?? '') }, byId = new Map<string, RowReading>();
  for (const r of answer.rows) {
    if (!r || typeof r.row !== 'string' || typeof r.seen !== 'boolean' || !['critical', 'edge', 'none'].includes(r.hole)) return none;
    const line = typeof r.line === 'string' ? r.line : '';
    // Without a red nothing but this line speaks for the row: a reader who names none has not seen it.
    byId.set(r.row, context.noRed && r.row.startsWith('C') && r.seen && !checks(line).length ? { row: r.row, seen: false, line: '', hole: 'critical', text: String(r.text ?? '').trim() || 'no line of the scene is named that compares what happened with what this row promises' }
      : { row: r.row, seen: r.seen, line, hole: r.hole, text: String(r.text ?? '') });
  }
  const ids = context.rows.map(r => r.id), rows = [...byId.values()];
  if (rows.some(r => !ids.includes(r.row))) return none; // the store would ignore a gap about a foreign row
  const verdict = readingVerdict(rows, ids, goal);
  if (verdict === 'no-answer' || verdict === 'critical') return { verdict, rows, goal };
  if (!quoted(rows, context)) return { verdict: 'unquoted', rows, goal };
  return { verdict: context.shipped ? verdict : 'not-shipped', rows, goal };
}

/** The second word on critical points. A point is only made small by a line that stands in the scene and looks at the main result of its row. */
export function pointsAnswer(text: string, points: readonly { row: string; text: string }[], scene: string, /** the scene was not red without the change */ noRed = false): CheckedPoint[] | null {
  const raw = text.trim(), half = raw.length / 2, once = raw.slice(0, half) === raw.slice(half) ? raw.slice(half) : raw, src = flat(cut(scene, SCENE));
  let said: { points?: { point?: unknown; line?: unknown; hole?: unknown; text?: unknown }[] }; try { said = JSON.parse(once.match(/\{.*\}/su)?.[0] ?? ''); } catch { return null; }
  const answers = points.map((p, i): CheckedPoint | null => {
    const a = Array.isArray(said.points) ? said.points.find(x => Number(x?.point) === i + 1) : undefined, line = typeof a?.line === 'string' ? a.line : '';
    if (!a || !['critical', 'edge', 'none'].includes(String(a.hole))) return null;
    const lines = line.replaceAll('\\n', '\n').split('\n').map(flat).filter(l => Array.from(l).length > SHORT), stands = lines.length > 0 && lines.every(l => src.includes(l.replace(/[ ;,]+$/u, ''))) && (!noRed || checks(line).length > 0);
    if (a.hole !== 'critical' && p.row !== 'goal' && !stands) return null;
    return { row: p.row, critical: a.hole === 'critical', line, text: String(a.text ?? '') };
  });
  return answers.every(a => a !== null) ? answers as CheckedPoint[] : null;
}

export type Ask = (prompt: string) => Promise<{ text: string; brain: string; conversation: string }>;
export async function verifyCell(repo: string, cell: DoorCell, proof: CellProof, ask: Ask, /** the last reading of this very proof: a critical point it leaves open is asked about, it is never read away by new readers */ before?: CellReading, /** where the list of unused product files of a main commit is kept */ keep?: string): Promise<ReadingIn & { v: 1 }> {
  if (!cell.contract) throw new Error('the cell has no promise on the board');
  const contract = bindPlannedScenes(cell.contract, cell.id), hash = contractHash(contract);
  if (proof.v !== 1 || proof.kind !== 'proof' || proof.cell !== cell.id || proof.contractHash !== hash || !proofHolds(proof, contract) || !proof.scenes.length || promiseScenes(contract).some(s => !proof.scenes.includes(s))) throw new Error('no matching proof of this promise');
  if (![proof.commit, proof.parent, proof.main].every(h => /^[a-f0-9]{40}$/u.test(h)) || !proof.kept.every(isUndoProductPath)) throw new Error('invalid proof landing');
  const git = gitAt(repo), g: Git = (...args) => {
    const r = git(args);
    if (r.status === 1 && args[0] === 'grep') return '';
    if (r.status !== 0) throw new Error(r.stderr.trim() || `git ${args[0]} failed`);
    return r.stdout.replace(/\r\n?/gu, '\n');
  };
  const main = g('rev-parse', '--verify', 'refs/remotes/origin/main^{commit}').trim();
  g('merge-base', '--is-ancestor', proof.main, main);
  if (!proof.sceneFiles || !Object.keys(proof.sceneFiles).length) throw new Error('the files of the scene proof cannot be compared with main: no scene hash was recorded; measure it again');
  const current = proofHashes(repo, main, proof.scenes, []).sceneFiles;
  if (Object.keys(current).some(f => !proof.sceneFiles![f])) throw new Error('a scene hash was not recorded: measure it again');
  const files = Object.keys(proof.sceneFiles), pairs = files.filter(f => proof.sceneFiles![f] !== current[f]).map(file => ({ file, a: { commit: proof.main, print: proof.sceneFiles![file]! }, b: { commit: main }, scene: files }));
  if (pairs.length && !pairs.every(sameRunningCode(git, main, () => pairs))) throw new Error('the scene changed after the proof: measure it again');
  const expectations = new Map([...contract.core, ...contract.edges, ...(contract.universe ?? [])].map(r => {
    const q = r as { expect?: unknown; expected?: unknown }, value = q.expect || q.expected;
    return [r.id, typeof value === 'string' ? value : ''] as const;
  }));
  const rows = promiseRows(contract).map(r => ({ ...r, expect: expectations.get(r.id) ?? '' })), scene = sceneText(g, main, proof.scenes);
  const breakDiff = proof.breaks?.map(b => `--- ${b.file}\n+++ ${b.file}\n- ${b.from}\n+ ${b.to}`).join('\n') ?? '';
  const events = [...new Set([...proof.with, ...proof.without, ...proof.onmain].flatMap(r => r.events ?? []))];
  // A fact beside the question: when it cannot be looked up, the reading goes on without it.
  const alone = ((): string[] => { try { return drivenUnnamed(scene, unnamedOn(g, main, keep)); }
    catch (e) { debug.log('cell-proof', 'unnamed-files-not-looked-up', { cell: cell.id, main, error: e instanceof Error ? e.message : String(e) }); return []; } })();
  const without = withoutChange(proof), asked = without === 'red' ? undefined : 'without-red' as const;
  const facts: Question = { rows, scene, ...(alone.length ? { unnamed: alone } : {}), goal: `${cell.title ?? ''}\n${cell.doneCriterion ?? ''}`, diff: `${g('diff', proof.parent, proof.commit, '--', ...proof.reverted, ...proof.kept)}${breakDiff ? `\n\nCOUNTERFACTUAL BREAK:\n${breakDiff}` : ''}`,
    red: proof.without.filter(r => !r.green).map(r => r.line).join('\n'), ...(events.length ? { events } : {}), ...(without === 'red' ? {} : { without, broken: !!proof.breaks?.length }) }, prompt = readingQuestion(facts), ordinary = !sensitiveContract(contract), ids = rows.map(r => r.id);
  const context = { rows, scene, shipped: used(g, main, [...proof.reverted, ...(proof.breaks ?? []).map(b => b.file)]), noRed: without !== 'red' }, readers: ReadingIn['readers'][number][] = [], conversations = new Set<string>();
  const fresh = async (words: string) => {
    const said = await ask(words);
    if (!said.brain.trim() || !said.conversation.trim() || conversations.has(said.conversation)) throw new Error('a named answer from a fresh conversation is required');
    conversations.add(said.conversation);
    return said;
  };
  const turn = async () => { const { text, brain, conversation } = await fresh(prompt); return { brain, conversation, ...readAnswer(text, context) }; };
  /** The second word on the critical points of one reading · true = the cell is refused. */
  const refuses = async (at: number): Promise<boolean> => {
    const open = weighed(readers[at]!, ordinary).open;
    // A point that refuses by itself needs no second word.
    if (open.length && readerVerdict(readers[at]!, ids, ordinary) !== 'critical') {
      const words = pointsQuestion(facts, open);
      for (let n = 0; ; n++) {
        const { text, brain, conversation } = await fresh(words), points = pointsAnswer(text, open, scene, without !== 'red');
        if (points) { readers[at] = { ...readers[at]!, checked: { brain, conversation, points } }; break; }
        if (n) throw new Error('the second word on a critical gap came without an answer or without a line of the scene');
      }
    }
    if (readerVerdict(readers[at]!, ids, ordinary) === 'critical') return true;
    // It counts as a reading now, so it has to be one: its lines stand in the scene, and the product uses the changed file.
    const { brain, conversation, rows: own } = readers[at]!, small = new Set(criticalPoints(readers[at]!).map(p => p.row));
    if (!context.shipped || !quoted(own.filter(r => !small.has(r.row)), context)) readers[at] = { brain, conversation, rows: [] };
    return false;
  };
  const kept = before && before.asked === asked && before.contractHash === hash && before.proofCommit === proof.commit && isDeepStrictEqual(before.sceneFiles, proof.sceneFiles) ? before.readers.filter(r => criticalPoints(r).length && r.rows.length) : [];
  let refused = false;
  for (const r of kept) { if (refused || readers.length >= READERS || conversations.has(r.conversation)) continue; conversations.add(r.conversation); const { verdict: _verdict, ...own } = r; readers.push(own); refused = await refuses(readers.length - 1); }
  while (!refused && readers.length < READERS) {
    let a = await turn();
    if (a.verdict === 'no-answer' || a.verdict === 'unquoted') a = await turn();
    // The store computes its own verdict. Leaving the rows of a refused answer here would turn it back into a vote.
    const void_ = a.verdict === 'unquoted' || a.verdict === 'not-shipped' || a.verdict === 'no-answer';
    readers.push(void_ ? { brain: a.brain, conversation: a.conversation, rows: [] } : { brain: a.brain, conversation: a.conversation, rows: a.rows, goal: a.goal });
    if (a.verdict === 'critical') refused = await refuses(readers.length - 1);
  }
  return { v: 1, kind: 'reading', cell: cell.id, contractHash: hash, proofCommit: proof.commit, readers, ...(asked ? { asked } : {}) };
}

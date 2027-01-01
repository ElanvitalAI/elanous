// The one live round of RECOVERY's repair captain (graphs/triggers/failure-captain.yaml): the brains, the code of main and the pull requests it reads.
//   bun src/kit/failure-inbox/captain-run.ts             # one round; its last line is {"outcome":…}
//   … --state <copy of a state root> --dry               # the same round over a copy: real brains, and nothing leaves the copy
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../../debug/log.js';
import { redactSecretText } from '../../debug/secret-redaction.js';
import { failureWhyIdentity } from '../../graph-runner/failure-reason.js';
import { appendOnce } from '../../msg/append-once.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { HQ_REPO_DIR } from '../../release-loop/green-triage.js';
import { writeJsonAtomic } from '../homeostasis/ledger.js';
import { startedHere } from '../../version/node-script.js';
import { sameInstanceRoot } from '../../instance/resolve.js';
import { readLedger } from '../fleet-conductor/graph-nodes.js';
import { policiesDir } from '../ops-values/reader.js';
import { captainRound, type CaptainPorts, type CodeRead } from './captain.js';
import { conductorDir } from './close-evidence.js';

const NEAR = 10, DECLARED = /^(\s*)(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|class|def|interface|type|enum)\s+([A-Za-z_$][\w$]*)/u; // not-policy: a named line and what stands around it
const REF = 'origin/main', LINES = 220, HITS = 60; // not-policy: size of one read; failure-inbox.yaml captain.read_chars cuts the text
const clean = (path: string): string => {
  if (path.startsWith('/') || path.startsWith('-') || path.startsWith(':') || path.split('/').includes('..')) throw Error('only a path inside the repository can be read');
  return path;
};
type Git = (args: string[]) => { status: number | null; stdout: string; stderr: string };
/** The lines of a file that a cause names, by number or by the function they stand in, as they were when it was written. */
export function placesOf(cause: string, file: string, lines: readonly string[]): [number, number][] {
  const out: [number, number][] = [], name = file.split('/').at(-1)!;
  for (const m of cause.matchAll(/([\w@./-]+\.\w+):(\d+)(?:[-–](\d+))?/gu))
    if (m[1] === file || m[1] === name) out.push([+m[2]! - NEAR, +(m[3] ?? m[2])! + NEAR]);
  for (const id of new Set([...cause.matchAll(/`([A-Za-z_$][\w$]*)(?:\(\))?`|\b([A-Za-z_$][\w$]*)\(/gu)].map(m => m[1] ?? m[2]!))) {
    const at = lines.findIndex(l => DECLARED.exec(l)?.[2] === id);
    if (at < 0) continue;
    const deep = DECLARED.exec(lines[at]!)![1]!.length, closes = /[;}]\s*$/u.test(lines[at]!) ? 0 : lines.slice(at + 1).findIndex(l => l.trim() && l.search(/\S/u) <= deep) + 1;
    out.push([at + 1, at + 1 + closes]);
  }
  return out;
}
/** Reads of tracked files at main. Nothing is run, and no file of this machine outside the repository can be named. */
export function codeOfMain(git: Git): Pick<CaptainPorts, 'read' | 'onMain' | 'landedWith' | 'landedSince'> {
  return {
    onMain: path => git(['cat-file', '-e', `${REF}:${clean(path)}`]).status === 0,
    landedWith(pr, path) {
      const r = git(['log', '-1', '--format=%H', '--since=30.days', '-F', `--grep=(#${pr})`, REF, '--', clean(path)]); // not-policy: a repair lands within days of its goal
      if (r.status !== 0) throw Error(r.stderr.slice(0, 200) || 'git log failed');
      return !!r.stdout.trim();
    },
    landedSince(files, at, cause = '') {
      const when = new Date(at).toISOString(), out = (args: string[]): string => {
        const r = git(args);
        if (r.status !== 0) throw Error(r.stderr.slice(0, 200) || `git ${args[0]} failed`); // not-policy: length of one reason
        return r.stdout;
      };
      return files.map(clean).some(file => {
        if (!out(['log', '-1', '--format=%H', `--since=${when}`, REF, '--', file]).trim()) return false;
        // A busy file changes with nearly every landing, so a cause that names a place in it waits for a landing on that place.
        const then = out(['rev-list', '-1', '--first-parent', `--before=${when}`, REF]).trim(), old = then ? git(['show', `${then}:${file}`]) : null;
        const places = old?.status === 0 ? placesOf(cause, file, old.stdout.split('\n')) : [];
        if (!places.length) return true;
        return [...out(['diff', '-U0', then, REF, '--', file]).matchAll(/^@@ -(\d+)(?:,(\d+))? /gmu)]
          .some(([, from, count]) => places.some(([a, b]) => +from! <= b && +from! + Math.max(Number(count ?? 1), 1) - 1 >= a));
      });
    },
    read(q: CodeRead) {
      if ('grep' in q && typeof q.grep === 'string' && q.grep.trim()) {
        const r = git(['grep', '-n', '-F', '-I', '-e', q.grep, REF, '--', ...(q.path ? [clean(q.path)] : ['src', 'graphs', 'scripts', 'bin'])]);
        if (r.status === 1) return 'no match';
        if (r.status !== 0) throw Error(r.stderr.slice(0, 200) || 'git grep failed');
        const hits = r.stdout.trimEnd().split('\n');
        return [...hits.slice(0, HITS).map(l => l.slice(REF.length + 1).slice(0, 240)), ...(hits.length > HITS ? [`… ${hits.length - HITS} more`] : [])].join('\n'); // not-policy: one line of a hit
      }
      if (!('file' in q) || typeof q.file !== 'string') throw Error('a read names a file or a text to look for');
      const r = git(['show', `${REF}:${clean(q.file)}`]);
      if (r.status !== 0) throw Error(`${q.file} is not on main`);
      const lines = r.stdout.split('\n'), from = Math.max(1, Math.trunc(Number(q.from)) || 1), count = Math.min(LINES, Math.max(1, Math.trunc(Number(q.lines)) || LINES));
      return `${q.file} lines ${from} to ${Math.min(lines.length, from + count - 1)} of ${lines.length}\n${lines.slice(from - 1, from - 1 + count).map((l, i) => `${from + i}: ${l}`).join('\n')}`;
    },
  };
}

/** Each turn goes to the brain the door picks for a hard question; a failed one is reported there and the next is asked. */
async function liveAsk(who: string, system: string, user: string, timeoutMs: number): Promise<{ text: string; model: string }> {
  const { liveBrainDoor } = await import('../brain-door/live.js');
  const { doorTextTurn } = await import('../brain-door/text-turn.js');
  const { catalogRoute } = await import('../resource-facts/llm-catalog.js');
  const { liveRoleLlmDeps } = await import('../../loop-agent/role-llm.js');
  const deps = liveRoleLlmDeps();
  return doorTextTurn(liveBrainDoor(), { role: who === 'captain' ? 'decompose' : 'autopsy' }, `failure-captain:${who}`, async choice => {
    const route = catalogRoute(choice.id), provider = deps.provider(route.provider, route.modelId);
    if (!provider) throw Error(`${choice.id}: not signed in or not installed here`);
    const text = await deps.stream([{ role: 'system', content: system }, { role: 'user', content: user }],
      { provider, model: route.modelId, timeoutMs, signal: AbortSignal.timeout(timeoutMs), usageRole: 'coordinator', usageSite: `failure-captain:${who}` });
    return { text, model: `${route.provider}/${route.modelId}` };
  });
}

export async function main(argv: readonly string[]): Promise<Record<string, unknown>> {
  const { elanousStateRoot } = await import('../../autopilot/state-paths.js');
  const live = elanousStateRoot(), at = argv.indexOf('--state'), root = at >= 0 ? resolve(argv[at + 1]!) : live, dry = argv.includes('--dry');
  if (dry && sameInstanceRoot(root, live)) throw Error('--dry needs --state with a copy of the state root');
  const minutes = parse(readFileSync(join(policiesDir(), 'failure-inbox.yaml'), 'utf8')).captain.answer_min as number;
  const git = gitAt(HQ_REPO_DIR), goals = readLedger({ dir: conductorDir(root) }).goals, turns: { who: string; model: string; ms: number; chars: number }[] = [];
  const ports: CaptainPorts = {
    ...codeOfMain(args => git(args)),
    async ask(who, system, user) {
      const start = Date.now(), r = await liveAsk(who, system, user, minutes * 60_000); // not-policy: minutes to milliseconds
      turns.push({ who, model: r.model, ms: Date.now() - start, chars: user.length });
      debug.log('failure-inbox.captain', 'turn', turns.at(-1)!, { level: 'info' });
      if (dry) console.error(`\n### ${who} (${r.model}, ${Date.now() - start} ms)\n${r.text}`);
      return r.text;
    },
    // The run that was let go for this case stands last, so it is always among those that are read.
    records: row => (row.fleetSources ?? []).map(source => { try { return { source, trial: goals[JSON.parse(source)[1]]?.caseTrial?.case === row.id }; } catch { return { source, trial: false }; } })
      .sort((a, b) => Number(a.trial) - Number(b.trial)).flatMap(({ source }) => {
      try { const g = goals[JSON.parse(source)[1]]; return g?.summary ? [`${g.id} on ${g.host ?? 'no server'}, ${g.status}: ${g.summary}`] : []; }
      catch (error) { debug.log('failure-inbox.captain', 'receipt-unreadable', { row: row.id, why: String(error).slice(0, 200) }); return []; }
    }).slice(-3), // not-policy: the newest three runs show the pattern
    prState: pr => {
      const { runGhCliWithResult } = require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js');
      const r = runGhCliWithResult(['pr', 'view', String(pr), '--json', 'state'], { cwd: HQ_REPO_DIR, timeoutMs: 20_000 }); // not-policy: one small read, as in index.ts
      if (!r.ok) throw Error(`the state of #${pr} cannot be read`);
      return (JSON.parse(r.stdout.toString('utf8')) as { state: string }).state;
    },
    cellDone: (versions, id) => {
      const board = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
      return versions.some(v => board.listChecklist(v).items.some(i => i.id === id && (i.status === 'green' || i.status === 'done')));
    },
    addCell: (version, cell) => {
      if (dry) { console.error(`cell not written (dry): ${cell.id}`); return; }
      const board = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
      if (!board.listChecklist(version).items.some(i => i.id === cell.id)) board.addItem(version, { ...cell, origin: { by: 'generator', generator: 'repair-captain', purpose: 'work' } });
    },
  };
  const report = { ...await captainRound(root, ports), turns };
  // A second copy of the round says «busy» and leaves the report of the one at work.
  if (report.outcome !== 'busy') writeJsonAtomic(join(root, 'failure-captain.json'), { at: new Date().toISOString(), ...report });
  if (report.outcome === 'fail' && !dry) tellOwner(root, report.why ?? 'no reason given', Date.now());
  return graphLine(report);
}

/** What the graph reads. A failed round says only why: a round's own numbers would make each failure a new one, and the watch of standing loops
 *  (loops/trigger-registry.ts memoAlarm) speaks after the same failure twice. The whole report is in failure-captain.json. */
export const graphLine = (report: { outcome: string; why?: string }): Record<string, unknown> => (report.outcome === 'fail' ? { outcome: 'fail', why: report.why ?? 'no reason given' } : { ...report });

/** The owner of this loop hears of each cause once a day. A mail that cannot be written never hides the failure: the graph has it too. */
export function tellOwner(root: string, reason: string, now: number): void {
  try {
    const owner = (parse(readFileSync(join(policiesDir(), '..', 'triggers', 'failure-captain.yaml'), 'utf8')) as { loop?: { owner?: string } }).loop?.owner;
    if (!owner) throw Error('graphs/triggers/failure-captain.yaml names no owner');
    const said = redactSecretText(reason), day = new Date(now).toISOString().slice(0, 10); // not-policy: the date part
    const key = `failure-captain:${day}:${createHash('sha256').update(failureWhyIdentity(said)).digest('hex').slice(0, 16)}`; // not-policy: the short form of a key
    mkdirSync(join(root, 'msg'), { recursive: true });
    const store = openMsgStore(join(root, 'msg', 'messages.db'));
    try {
      appendOnce(store, key, () => ({ from: 'RECOVERY', to: owner, intent: 'request', needsAck: true, refs: [key],
        body: `The repair captain's round failed, so repeated failures wait without a cause: ${said}. The report of the round is <state>/failure-captain.json; the next round comes by itself.` }));
    } finally { store.close(); }
  } catch (error) { debug.log('failure-inbox.captain', 'owner-not-told', { why: String(error).slice(0, 300) }, { level: 'warn' }); } // not-policy: length of one reason
}

if (startedHere(import.meta)) {
  try { console.log(JSON.stringify(await main(process.argv.slice(2)))); }
  catch (error) { debug.log('failure-inbox.captain', 'round-failed', { why: String(error).slice(0, 400) }, { level: 'error' }); console.log(JSON.stringify({ outcome: 'error', why: String(error).slice(0, 400) })); process.exitCode = 1; }
  process.exit(process.exitCode ?? 0); // a brain's open connection must not hold the graph
}

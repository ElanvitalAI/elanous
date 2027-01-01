// SYSTEM-LANDING-TAKES-ITSELF-BACK, the live side of landed-red.ts. It runs beside the main check of the train service.
// Reds = the open rows of known-tests.json (failures the gates measured on main), with the repair goal each of them already has.
// Proof = the desk's cheap-check of the merged commit against the main right before it, these tests only: what it names is new with that landing.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { parse } from 'yaml';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { headRow, headVerdict, validCheapReceipt } from '../../kit/gate-desk/cheap-check.js';
import { scheduleOverdueWideChecks } from '../../kit/gate-desk/wide-check.js';
import { submit, TERMINAL } from '../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../kit/gate-desk/live.js';
import { submitFailure } from '../../kit/failure-inbox/index.js';
import { readLedger } from '../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue, valueBeforeStop } from '../../kit/ops-values/door.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { BIG_GREEN_KEY } from './big-green.js';
import { KEEP_KEY, ratchetsGained, READS_LATER_KEY } from '../../kit/receipt-carry/index.js';
import { isCode, reachOf } from '../../kit/receipt-carry/reads.js';
import { parsePathRequiredScenesPolicy, PATH_REQUIRED_SCENES_POLICY_PATH, resolveRequiredScenes } from '../../../scripts/ratchets/path-required-scenes.js';
import { reportTests } from './known-tests.js';
import { opsNumber, policiesDir } from '../../kit/ops-values/reader.js';
import { OpsValueStore } from '../../kit/ops-values/store.js';
import { loadPipelineCheckPolicy } from '../../kit/pipeline-check/index.js';
import { readTailRows } from '../../kit/pipeline-check/probes.js';
import { readJson, writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { spawnElanousSync } from '../../instance/spawn-elanous.js';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import { landedRedTick, revertBranch, type CheckResult, type Landing, type LandedRedPorts } from './landed-red.js';
import { redEvidence } from './known-test-repair.js';
import { sharedOpenList, type LivePaths } from './live.js';
import { SHARE_KEY } from './system-share.js';

interface Known { testId: string; firstSeen: string; reporter: string; goalId: string; dispatched?: string; pr?: number; closed?: string; after?: string; seen?: { host?: string; main?: string; said?: string } }
const LANDED = new Set(['train.landed', 'individual.landed']);
const fileOf = (test: string) => test.split(' > ')[0]!;
const lastPass = new Map<string, number>();

/** The system's own landings, newest first: the train's ledger holds no landing of a person. A torn line is left out. */
export function systemLanded(ledgerFile: string, tailBytes: number, since: number): { pr: number; head: string; merged: string; at: number; deskGreen?: { main: string; job: string; gainedJob?: string } }[] {
  if (!existsSync(ledgerFile)) return [];
  const rows = new Map<number, { pr: number; head: string; merged: string; at: number; deskGreen?: { main: string; job: string; gainedJob?: string } }>();
  for (const r of readTailRows(ledgerFile, tailBytes)) {
    const at = Date.parse(String(r.at)), pr = Number(r.pr), merged = String(r.mergeSha ?? '');
    if (LANDED.has(String(r.event)) && !r.synthetic && pr > 0 && at >= since && /^[0-9a-f]{40}$/.test(merged)) rows.set(pr, { pr, head: String(r.head ?? ''), merged, at, ...(r.deskGreen && typeof r.deskGreen === 'object' ? { deskGreen: r.deskGreen as { main: string; job: string; gainedJob?: string } } : {}) });
  }
  return [...rows.values()].sort((a, b) => b.at - a.at);
}

/** Can this test see one of these files? It follows the imports of the test. What it cannot follow (a policy file, a scene a pack names, a file that
 *  is not in this checkout) counts as yes: the check decides. A document never reddens a test.
 *  Every file is read once: this walked the tree anew for each red test and each landing, and with 599 red tests the whole landing worker stood still
 *  for 100 s of a pass, twice in every landing (12-24 10:53). */
export function reachReader(repo: string): (test: string, files: readonly string[]) => boolean {
  const ids = new Map<string, number>(), paths: string[] = [], imports: (number[] | null | undefined)[] = [], seen = new Map<string, Uint8Array | null>();
  const idOf = (file: string) => { let id = ids.get(file); if (id === undefined) { ids.set(file, id = paths.length); paths.push(file); } return id; };
  /** Every path its imports can mean, for each import up to and with the first one that is here; null = the file cannot be read */
  const read = (file: string): number[] | null => {
    let text: string; try { text = readFileSync(join(repo, file), 'utf8'); } catch { return null; }
    return [...text.matchAll(/(?:from|import|require)\s*\(?\s*['"](\.[^'"]+)['"]/g)].flatMap(([, spec]) => {
      const base = posix.join(posix.dirname(file), spec!), stem = base.replace(/\.[cm]?jsx?$/, '');
      const names = [base, `${stem}.ts`, `${stem}.tsx`, `${base}/index.ts`], at = names.findIndex(p => /\.[cm]?[tj]sx?$/.test(p) && existsSync(join(repo, p)));
      return (at < 0 ? names : names.slice(0, at + 1)).map(idOf);
    });
  };
  const importsOf = (id: number) => { if (imports[id] === undefined) imports[id] = read(paths[id]!); return imports[id]!; };
  /** What a test sees, one bit for each path */
  const sees = (start: string): Uint8Array | null => {
    const first = idOf(start); if (!importsOf(first)) return null;
    const all = new Set([first]), next = [first];
    while (next.length) for (const id of importsOf(next.pop()!) ?? []) if (!all.has(id)) { all.add(id); next.push(id); }
    const bits = new Uint8Array((paths.length >> 3) + 1); for (const id of all) bits[id >> 3]! |= 1 << (id & 7);
    return bits;
  };
  return (test, files) => {
    const code = files.filter(f => !/^docs\/|\.md$/.test(f));
    if (!code.length) return false;
    const start = fileOf(test);
    if (code.some(f => !/^(src|scripts|test)\/.*\.[cm]?[tj]sx?$/.test(f) || (f.startsWith('src/ux-sim/') && start.startsWith('src/ux-sim/')))) return true;
    if (!seen.has(start)) seen.set(start, sees(start));
    const all = seen.get(start)!;
    return !all || code.some(f => { const id = ids.get(f); return id !== undefined && !!((all[id >> 3] ?? 0) & (1 << (id & 7))); });
  };
}
/** The reader of one checkout stays until the checkout has another commit. */
let reader: { at: string; reaches: ReturnType<typeof reachReader> } | undefined;

/** What the check before a landing no longer looks at (LANDED-SCENES): the scenes the policy of this commit asks for by path run after it. Two more are
 *  only counted: lines with a whitespace error, and code no test names. An unread policy is said in the row, and the PR's own tests run all the same. */
export function afterLanding(git: ReturnType<typeof gitAt>, l: Pick<Landing, 'merged' | 'parent' | 'files'>, near: readonly string[]): { scenes: string[]; note: Record<string, unknown> } {
  const note: Record<string, unknown> = {}; let scenes: string[] = [];
  try {
    const text = git(['show', `${l.merged}:${PATH_REQUIRED_SCENES_POLICY_PATH}`]), list = git(['ls-tree', '-r', '--name-only', '-z', l.merged]);
    if (text.status !== 0 || list.status !== 0) throw Error('the policy or the tree of this commit is unread');
    const present = new Set(list.stdout.split('\0'));
    scenes = resolveRequiredScenes(parsePathRequiredScenesPolicy(text.stdout), l.files, s => present.has(s)).tests;
    if (scenes.length) note.scenes = scenes;
  } catch (e) { note.scenesUnread = String(e).slice(0, 200); }
  const spaces = git(['diff', '--check', l.parent, l.merged]).stdout.split('\n').filter(x => /^[^+\- ].*:\d+: /.test(x)).length;
  if (spaces) note.whitespace = spaces;
  if (!near.length && l.files.some(isCode)) note.untested = true;
  return { scenes, note };
}

/** What a landed commit changed never changes: each one is read once, all new ones with one git. Two gits for each of 200 landings at every pass, one after
 *  another, held the whole landing worker for a minute and more, and the reads of other PRs ran out of time meanwhile (12-25: 11 times in an hour). */
const landedFacts = new Map<string, Pick<Landing, 'parent' | 'files'>>();
function readLandings(git: (...a: string[]) => string, merged: readonly string[]): void {
  for (const old of landedFacts.keys()) if (!merged.includes(old)) landedFacts.delete(old);
  const unread = merged.filter(m => !landedFacts.has(m)); if (!unread.length) return;
  let said = ''; try { said = git('-c', 'log.showSignature=false', 'log', '--no-walk=unsorted', '--ignore-missing', '--diff-merges=first-parent', '--name-only', '--no-renames', '--format=%x00%H %P', ...unread); } catch { return; }   // asked again at the next pass
  for (const row of said.split('\0').slice(1)) {
    const [head, ...files] = row.split('\n'), [commit, parent] = head!.split(' ');
    if (parent) landedFacts.set(commit!, { parent, files: files.filter(Boolean) });
  }
}
/** Which tests run after a landing: read from the commit alone, so once for each landing, whatever number of passes waits for its answer. */
const landedTests = new Map<string, { near: readonly string[]; more: ReturnType<typeof afterLanding>; gained: readonly string[] }>();
const letOthersWork = () => new Promise(setImmediate);

/** A rule that lets a GREEN stand goes back by itself after too many new reds among its own landings. */
const BACK = [
  { key: KEEP_KEY, event: 'train.receipt-kept', on: 'a kept GREEN', said: 'A GREEN is measured again whatever main changed' },
  { key: BIG_GREEN_KEY, event: 'train.big-green-used', on: 'the GREEN of a big or an older check', said: 'Only a young landing check answers a landing check again' },
] as const;

/** One pass, at most once in `every_sec`, one process at a time. */
export async function landedRedPass(paths: Pick<LivePaths, 'stateRoot' | 'repo' | 'ledgerFile'>, now = Date.now(), opts?: { tell?: (line: string) => void }): Promise<void> {
  const p = parse(readFileSync(join(policiesDir(), 'landed-red.yaml'), 'utf8')) as Record<string, number>;
  if (now - (lastPass.get(paths.stateRoot) ?? 0) < p.every_sec! * 1000) return;
  const release = tryAdvisoryFileLock(join(paths.stateRoot, 'land-graph', 'landed-red.lock'));
  if (!release) return;
  lastPass.set(paths.stateRoot, now);
  try {
    const { stateRoot: root, repo } = paths, store = liveDeskStore(root), kinds = loadJobKinds();
    const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const here = `${repo} ${git('rev-parse', 'HEAD')}`; if (reader?.at !== here) reader = { at: here, reaches: reachReader(repo) };
    const { reaches: sees } = reader;   // another checkout's pass may come in between
    const known = () => (readJson<{ rows: Known[] }>(join(root, 'land-graph', 'known-tests.json'))?.rows ?? []).filter(r => !r.closed && r.testId.includes(' > '));
    const rowsOf = (tests: readonly string[]) => known().filter(r => tests.includes(r.testId));
    const all = systemLanded(paths.ledgerFile, p.ledger_tail_mb! * 1024 * 1024, now - Math.max(p.window_h!, 72) * 3_600_000).slice(0, Math.max(p.revert_of!, 200));
    readLandings(git, all.map(l => l.merged));
    const landings = all.flatMap((l): Landing[] => { const read = landedFacts.get(l.merged); return read ? [{ ...l, ...read }] : []; });   // left out: this checkout has not fetched it yet
    /** One job for one question; the same question reads its answer. */
    const ask = (l: Landing, head: string, tests: readonly string[], avoid: readonly string[]): CheckResult => {
      const only = ['landed', ...new Set(tests.map(fileOf))].join(' '), regate = `landed-${createHash('sha256').update(JSON.stringify([only, avoid])).digest('hex').slice(0, 12)}`;
      let ended = false;   // it ended without a measurement: this ask starts it once more, and counts as one try
      const { job } = submit(store, kinds, { kind: 'cheap-check', by: 'landed-red', params: { pr: String(l.pr), head, main: l.parent, protocol: 'preland-importers-v1', only, regate,
        ...(avoid.length ? { avoid_hosts: avoid.join(','), avoid_reason: 'landed-red: a second server' } : {}) } }, Date.now(), j => {
        if (j.params.regate !== regate || !TERMINAL.has(j.status)) return undefined;
        ended = j.status !== 'done'; return ended ? undefined : 'answered';
      });
      if (ended) return { state: 'unmeasured' };
      if (!TERMINAL.has(job.status) || job.params.regate !== regate) return { state: 'waiting' };
      return job.status === 'done' && job.host && validCheapReceipt(job) ? { state: 'done', host: job.host, failures: JSON.parse(readFileSync(job.result!.receiptPath!, 'utf8')).failures as string[] } : { state: 'unmeasured' };
    };
    const ports: LandedRedPorts = {
      now: () => now, book: join(root, 'land-graph', 'landed-red.json'), landings: () => landings,
      reds: () => known().map(r => ({ test: r.testId, at: Date.parse(r.firstSeen) })),
      async reaches(l, test) { await letOthersWork(); return sees(test, l.files); },   // the worker that lands does its other work in between
      check: (l, tests, avoid) => ask(l, l.merged, tests, avoid),
      async repair(_l, tests) {   // known-test-repair names one goal per red test; one that still waits for its turn is opened now
        for (const r of rowsOf(tests)) if (!r.dispatched && !r.pr) await submitFailure(r.testId, { kind: 'test', ref: r.testId, goalId: r.goalId, by: r.reporter, evidence: redEvidence(root, r) }, root, now);
        return rowsOf(tests).map(r => r.goalId).join(' ');
      },
      repairGreen(l) {
        const mine = rowsOf(provenOf(root, l.pr));
        if (!mine.length) return true;   // the repair landed: known-test-repair closed its rows
        const goals = readLedger({ dir: loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root) }).goals, open = sharedOpenList(paths)?.prs ?? [];
        return mine.every(r => { const pr = r.pr ?? goals[r.goalId]?.pr, head = open.find(o => o.number === pr)?.headRefOid; return !!pr && !!head && headVerdict(store, pr, head) === 'green'; });
      },
      stillRed(l, tests) {
        const tip = git('rev-parse', 'origin/main'); if (tip === l.merged) return true;
        // Main moves every few minutes: the last question of this kind stands for half an hour, whatever the tip is now.
        const last = store.list('cheap-check-').filter(j => j.by === 'landed-red' && j.params.pr === String(l.pr) && j.params.main === l.parent && j.params.head !== l.merged
          && now - Date.parse(j.queuedAt) < 30 * 60_000).sort((a, b) => b.queuedAt.localeCompare(a.queuedAt))[0];
        const r = ask(l, last?.params.head ?? tip, tests, []);
        return r.state === 'done' ? tests.some(t => r.failures.includes(t)) : 'waiting';
      },
      revert(l) {
        git('fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main');
        const made = revertBranch(repo, l); if (!made.ok) return made;
        const tests = provenOf(root, l.pr), servers = provenOf(root, l.pr, true);
        const body = `(나) The system landed #${l.pr} without a hand and it made main red. Its repair was not green within ${p.repair_wait_min} minutes.\n\nRed since ${l.merged.slice(0, 12)}, green on the main right before it, measured on ${servers.join(' and ')}:\n${tests.map(t => `- ${t}`).join('\n')}\n\nThis takes #${l.pr} back. It lands through the ordinary check and review.`;
        // One cell per landing: the create gate answers a second pull request of the same cell with the first one.
        const opened = runGhCliWithResult(['pr', 'create', '--base', 'main', '--head', made.branch, '--title', `[OP] Take back #${l.pr}: it made a test of main red (SYSTEM-LANDING-BACK-${l.pr})`, '--body', body], { cwd: repo, timeoutMs: 60_000 });
        const pr = Number(/\/pull\/(\d+)/.exec(opened.stdout.toString('utf8'))?.[1]);
        return pr ? { ok: true, pr } : { ok: false, reason: 'no pull request number: ' + opened.stderr.toString('utf8').trim().slice(-200) };
      },
      tell(line) {
        if (opts?.tell) { opts.tell(line); return; }
        const r = spawnElanousSync(['msg', 'post', '--from', 'TRAIN-MANAGER', '--to', 'DIRECTOR', '--kind', 'report', '--body', `[LANDED-RED] ${line}`], { encoding: 'utf8', timeout: 60_000 }); // not-policy: one door call bound
        if (r.status !== 0) throw Error(`msg post rc ${r.status}`);
      },
      async tighten(why) {
        if (!(opsNumber(READS_LATER_KEY, root) > 0)) return false;
        const r = await setOpsValue({ key: READS_LATER_KEY, value: 0, by: 'TRAIN-MANAGER', why }, { stateRoot: root, now: new Date(now) });
        if (!r.ok) throw Error(r.error ?? 'reads_after_landing was not written');
        return true;
      },
      async stopShare(why) {
        const prevShare = opsNumber(SHARE_KEY, root, now);
        if (prevShare > 0) {
          const r = await setOpsValue({ key: SHARE_KEY, value: 0, by: 'TRAIN-MANAGER', why }, { stateRoot: root, now: new Date(now) });
          if (!r.ok) throw Error(r.error ?? 'the share was not written');
        }
        return prevShare;
      },
      async resumeShare(prevShare, why) {
        const store = OpsValueStore.open(root, { readonly: true });
        let was; try { was = store && valueBeforeStop(store, SHARE_KEY, new Date(now)); } finally { store?.close(); }
        // Somebody else moved it, or its own time is over: the stop stands. Otherwise it goes back with the end time it had.
        const untilMs = was?.until ? Date.parse(was.until) : null;
        if (!was || was.value !== prevShare || (untilMs !== null && untilMs <= now)) return false;
        const r = await setOpsValue({ key: SHARE_KEY, value: prevShare, untilMs, expected: 0, by: 'TRAIN-MANAGER', why }, { stateRoot: root, now: new Date(now) });
        if (!r.ok) throw Error(r.error ?? 'the share was not restored');
        return true;
      },
    };
    // READS-AFTER-LANDING: the landing took a GREEN whose tests may read what main changed since. They run on the merged commit; what is red there and not
    // right before it goes to the same list as any red of main: a goal, a second server, and the way back above.
    const seenFile = join(root, 'land-graph', 'landed-checks.json'), seen = readJson<Record<string, string>>(seenFile) ?? {};
    for (const key of landedTests.keys()) if (!landings.some(l => key.startsWith(l.merged) && !seen[l.merged])) landedTests.delete(key);
    for (const l of landings) if (!seen[l.merged] && (now - l.at <= p.after_landing_min! * 60_000 || seen[`pending ${l.merged}`])) {
      await letOthersWork();
      try {
        seen[`pending ${l.merged}`] = 'waiting'; writeJsonAtomic(seenFile, seen);
        // NEW-RATCHET-ALONE: what main gained after the GREEN it landed on and nobody measured in time
        const provenance = l.deskGreen, on = provenance?.main ?? headRow(store.list('cheap-check-'), l.pr, l.head)?.params.main, key = `${l.merged} ${on ?? ''}`;
        let read = landedTests.get(key);
        if (!read) {
          const g = gitAt(repo, { timeoutMs: 60_000 }), near = reachOf(g, l.merged, l.files, []).near;
          landedTests.set(key, read = { near, more: afterLanding(g, l, near), gained: on && on !== l.parent ? ratchetsGained(g, on, l.parent) : [] });
        }
        const { near, more, gained } = read;
        const tests = [...new Set([...near, ...more.scenes, ...gained])];
        const r: CheckResult = tests.length ? ask(l, l.merged, tests, []) : { state: 'done', host: '', failures: [] };
        const late = provenance?.gainedJob ? store.read(provenance.gainedJob) : undefined;
        const lateFailures = late?.status === 'done' && late.result?.rc === 1 && validCheapReceipt(late)
          ? (JSON.parse(readFileSync(late.result.receiptPath!, 'utf8')).failures as string[]).filter(f => f.includes(' > ')) : [];
        // Do not let a slow merged-commit check hide the gained-only answer.
        const lateKey = `gained ${l.merged}`;
        if (lateFailures.length && !seen[lateKey]) {
          reportTests(root, 'landed-check', new Date(now), lateFailures, undefined, undefined, late?.host ?? '', late?.params.main);
          seen[lateKey] = 'red'; writeJsonAtomic(seenFile, seen);
        }
        const mergedKey = `merged ${l.merged}`;
        const mergedFailures = r.state === 'done' ? r.failures.filter(f => f.includes(' > ')) : [];
        if (mergedFailures.length && !seen[mergedKey]) {
          reportTests(root, 'landed-check', new Date(now), mergedFailures.filter(f => !lateFailures.includes(f) || !seen[lateKey]), undefined, undefined, r.state === 'done' ? r.host : '', l.merged);
          seen[mergedKey] = 'red'; writeJsonAtomic(seenFile, seen);
        }
        const early = now - l.at < p.after_landing_min! * 60_000;
        if (early && (r.state !== 'done' || !!late && !TERMINAL.has(late.status))) continue;
        const failures = [...new Set([...mergedFailures, ...lateFailures])];
        seen[l.merged] = seen[mergedKey] || seen[lateKey] ? 'red' : r.state === 'done' && (!provenance?.gainedJob || !!late && late.status === 'done' && validCheapReceipt(late)) ? 'green' : 'unmeasured';
        delete seen[`pending ${l.merged}`];
        writeJsonAtomic(seenFile, seen);
        appendFileSync(paths.ledgerFile, JSON.stringify({ at: new Date(now).toISOString(), event: 'train.landed-check', pr: l.pr, merged: l.merged, verdict: seen[l.merged], tests: tests.length, ...more.note, afterMs: now - l.at, ...(failures.length ? { failures: failures.slice(0, 20) } : {}) }) + '\n');
      } catch { /* asked again at the next pass */ }
    }
    // GREEN-KEEPS-WHEN-NO-FILE-IS-SHARED: too many new reds among its last landings and every GREEN is measured again as before. Reds before that no longer count.
    for (const rule of BACK) try {
      const told = `${rule.key} not told`;
      const kept = new Set(readTailRows(paths.ledgerFile, p.ledger_tail_mb! * 1024 * 1024).filter(r => r.event === rule.event).map(r => `${r.pr} ${r.head}`));
      const last = landings.filter(l => kept.has(`${l.pr} ${l.head}`)).slice(0, p.revert_of!), book = readJson<{ cases: Record<string, { tests: Record<string, { tries: number; ended?: boolean; proven?: boolean }> }> }>(ports.book)?.cases ?? {};
      // A red that a second server did not see again was the test's own: it counts until then, not after.
      const unsteady = (pr: number) => { const tests = Object.values(book[pr]?.tests ?? {}); return tests.length > 0 && tests.every(t => t.ended && !t.proven && t.tries < 3); };
      const reds = last.filter(l => seen[l.merged] === 'red' && l.at > Number(seen[rule.key] ?? 0) && !unsteady(l.pr));
      if (reds.length > p.revert_max! && opsNumber(rule.key, root) > 0) {
        const why = `${reds.length} new reds in the last ${last.length} landings on ${rule.on}: ${reds.map(l => `#${l.pr}`).join(' ')}`;
        const r = await setOpsValue({ key: rule.key, value: 0, by: 'TRAIN-MANAGER', why }, { stateRoot: root, now: new Date(now) });
        if (!r.ok) throw Error(r.error ?? `${rule.key} was not written`);
        seen[rule.key] = String(now); seen[told] = `${rule.said}: ${why} (${rule.key.split('#')[1]} -> 0)`; writeJsonAtomic(seenFile, seen);
      }
      if (seen[told]) { await ports.tell(seen[told]!); delete seen[told]; writeJsonAtomic(seenFile, seen); } // told at the next pass when the door was shut
    } catch { /* counted again at the next pass */ }
    await landedRedTick(ports, { windowH: p.window_h!, candidatesMax: p.candidates_max!, repairWaitMin: p.repair_wait_min!, revertMax: p.revert_max!, revertOf: p.revert_of! });
    scheduleOverdueWideChecks(root, store, kinds, now);
  } finally { release(); }
}

function provenOf(root: string, pr: number, hosts = false): string[] {
  const tests = Object.entries(readJson<{ cases: Record<string, { tests: Record<string, { hosts: string[]; proven?: boolean }> }> }>(join(root, 'land-graph', 'landed-red.json'))?.cases[pr]?.tests ?? {}).filter(([, t]) => t.proven);
  return hosts ? [...new Set(tests.flatMap(([, t]) => t.hosts))] : tests.map(([t]) => t);
}

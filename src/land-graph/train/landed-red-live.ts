// SYSTEM-LANDING-TAKES-ITSELF-BACK, the live side of landed-red.ts. It runs beside the main check of the train service.
// Reds = the open rows of known-tests.json (failures the gates measured on main), with the repair goal each of them already has.
// Proof = the desk's cheap-check of the merged commit against the main right before it, these tests only: what it names is new with that landing.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { parse } from 'yaml';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { headVerdict, validCheapReceipt } from '../../kit/gate-desk/cheap-check.js';
import { submit, TERMINAL } from '../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../kit/gate-desk/live.js';
import { submitFailure } from '../../kit/failure-inbox/index.js';
import { readLedger } from '../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue, valueBeforeStop } from '../../kit/ops-values/door.js';
import { policiesDir } from '../../kit/ops-values/reader.js';
import { OpsValueStore } from '../../kit/ops-values/store.js';
import { loadPipelineCheckPolicy } from '../../kit/pipeline-check/index.js';
import { readTailRows } from '../../kit/pipeline-check/probes.js';
import { readJson } from '../../kit/homeostasis/ledger.js';
import { spawnElanousSync } from '../../instance/spawn-elanous.js';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import { landedRedTick, revertBranch, type CheckResult, type Landing, type LandedRedPorts } from './landed-red.js';
import { sharedOpenList, trainPolicyReader, type LivePaths } from './live.js';
import { SHARE_KEY } from './system-share.js';

interface Known { testId: string; firstSeen: string; reporter: string; goalId: string; dispatched?: string; pr?: number; closed?: string }
const LANDED = new Set(['train.landed', 'individual.landed']);
const fileOf = (test: string) => test.split(' > ')[0]!;
const lastPass = new Map<string, number>();

/** The system's own landings, newest first: the train's ledger holds no landing of a person. A torn line is left out. */
export function systemLanded(ledgerFile: string, tailBytes: number, since: number): { pr: number; head: string; merged: string; at: number }[] {
  if (!existsSync(ledgerFile)) return [];
  const rows = new Map<number, { pr: number; head: string; merged: string; at: number }>();
  for (const r of readTailRows(ledgerFile, tailBytes)) {
    const at = Date.parse(String(r.at)), pr = Number(r.pr), merged = String(r.mergeSha ?? '');
    if (LANDED.has(String(r.event)) && !r.synthetic && pr > 0 && at >= since && /^[0-9a-f]{40}$/.test(merged)) rows.set(pr, { pr, head: String(r.head ?? ''), merged, at });
  }
  return [...rows.values()].sort((a, b) => b.at - a.at);
}

/** Can this test see one of these files? It follows the imports of the test. What it cannot follow (a policy file, a scene a pack names, a file that
 *  is not in this checkout) counts as yes: the check decides. A document never reddens a test. */
export function testReaches(repo: string, test: string, files: readonly string[]): boolean {
  const code = files.filter(f => !/^docs\/|\.md$/.test(f));
  if (!code.length) return false;
  const start = fileOf(test);
  if (code.some(f => !/^(src|scripts|test)\/.*\.[cm]?[tj]sx?$/.test(f) || (f.startsWith('src/ux-sim/') && start.startsWith('src/ux-sim/')))) return true;
  const want = new Set(code), seen = new Set<string>(), next = [start];
  while (next.length) {
    const file = next.pop()!;
    if (want.has(file)) return true;
    if (seen.has(file)) continue; seen.add(file);
    let text: string; try { text = readFileSync(join(repo, file), 'utf8'); } catch { if (file === start) return true; continue; }
    for (const [, spec] of text.matchAll(/(?:from|import|require)\s*\(?\s*['"](\.[^'"]+)['"]/g)) {
      const base = posix.join(posix.dirname(file), spec!), stem = base.replace(/\.[cm]?jsx?$/, '');
      const hit = [base, `${stem}.ts`, `${stem}.tsx`, `${base}/index.ts`].find(p => want.has(p) || (/\.[cm]?[tj]sx?$/.test(p) && existsSync(join(repo, p))));
      if (hit) next.push(hit);
    }
  }
  return false;
}

/** One pass, at most once in `every_sec`, one process at a time. */
export async function landedRedPass(paths: Pick<LivePaths, 'stateRoot' | 'repo' | 'ledgerFile'>, now = Date.now(), opts?: { tell?: (line: string) => void }): Promise<void> {
  const p = parse(readFileSync(join(policiesDir(), 'landed-red.yaml'), 'utf8')) as Record<string, number>;
  if (now - (lastPass.get(paths.stateRoot) ?? 0) < p.every_sec! * 1000) return;
  const release = tryAdvisoryFileLock(join(paths.stateRoot, 'land-graph', 'landed-red.lock'));
  if (!release) return;
  lastPass.set(paths.stateRoot, now);
  try {
    const { stateRoot: root, repo } = paths, store = liveDeskStore(root), kinds = loadJobKinds();
    const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const known = () => (readJson<{ rows: Known[] }>(join(root, 'land-graph', 'known-tests.json'))?.rows ?? []).filter(r => !r.closed && r.testId.includes(' > '));
    const rowsOf = (tests: readonly string[]) => known().filter(r => tests.includes(r.testId));
    const landings = systemLanded(paths.ledgerFile, p.ledger_tail_mb! * 1024 * 1024, now - Math.max(p.window_h!, 72) * 3_600_000).slice(0, Math.max(p.revert_of!, 200)).flatMap((l): Landing[] => {
      try { return [{ ...l, parent: git('rev-parse', `${l.merged}^`), files: git('diff-tree', '-r', '--no-commit-id', '--name-only', '--no-renames', `${l.merged}^`, l.merged).split('\n').filter(Boolean) }]; }
      catch { return []; }   // this checkout has not fetched it yet
    });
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
      reaches: (l, test) => testReaches(repo, test, l.files),
      check: (l, tests, avoid) => ask(l, l.merged, tests, avoid),
      async repair(_l, tests) {   // known-test-repair names one goal per red test; one that still waits for its turn is opened now
        for (const r of rowsOf(tests)) if (!r.dispatched && !r.pr) await submitFailure(r.testId, { kind: 'test', ref: r.testId, goalId: r.goalId, by: r.reporter }, root, now);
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
      async stopShare(why) {
        const prevShare = trainPolicyReader(root)().systemSharePct;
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
    await landedRedTick(ports, { windowH: p.window_h!, candidatesMax: p.candidates_max!, repairWaitMin: p.repair_wait_min!, revertMax: p.revert_max!, revertOf: p.revert_of! });
  } finally { release(); }
}

function provenOf(root: string, pr: number, hosts = false): string[] {
  const tests = Object.entries(readJson<{ cases: Record<string, { tests: Record<string, { hosts: string[]; proven?: boolean }> }> }>(join(root, 'land-graph', 'landed-red.json'))?.cases[pr]?.tests ?? {}).filter(([, t]) => t.proven);
  return hosts ? [...new Set(tests.flatMap(([, t]) => t.hosts))] : tests.map(([t]) => t);
}

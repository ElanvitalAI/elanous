import { appendJsonl, readJson } from '../kit/homeostasis/ledger.js';
import { mainRedStatePath } from '../kit/silence-sources/index.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { readJsonlTail } from '../kit/qa-ledger/ledger-live.js';
import { runGitCommand } from '../git-fs/runner.js';
import { landingPolicy, policies } from './rail-landing-policy.js';
import type { Facts } from './trigger-facts.js';

export const actor = 'graph:rail-on-landing/GUARDIAN';
const minute = 60_000;
function git(repo: string, ...args: string[]) {
  const r = runGitCommand(repo, args, { timeout: 5000, maxBuffer: 8 << 20 });
  if (r.status !== 0 || r.errorCode) throw new Error('Unmeasured rail range');
  return r.stdout;
}

export function mainHead(repo: string) {
  // Verify the fetched commit independently. A single enumerated ref could be either side.
  const remote = git(repo, 'rev-parse', '--verify', 'refs/remotes/origin/main^{commit}').trim();
  try {
    const local = git(repo, 'rev-parse', '--verify', 'refs/heads/main^{commit}').trim();
    if (local !== remote) git(repo, 'merge-base', '--is-ancestor', remote, local);
    return local;
  } catch {
    // Missing objects and disconnected shallow histories cannot prove a fast-forward.
    return remote;
  }
}

export interface Landing {
  candidates?: { sha: string; at: number; stages: string[] }[];
  pair: string; batch: string; shas: string[]; oldest: number; due: number; risks: string[]; riskFiles?: string[]; docs: boolean;
}
let cache: { key: string; value: Landing } | undefined;
export function inspectLanding(repo: string, installed: string, main: string): Landing {
  if (![installed, main].every(s => /^[a-f0-9]{7,40}$/i.test(s))) throw new Error('Unknown rail SHA');
  const p = landingPolicy();
  const table = readFileSync(join(policies, p.risky.security4), 'utf8');
  const key = JSON.stringify([repo, installed, main, p, table]);
  if (cache?.key === key) return cache.value;
  const base = git(repo, 'rev-parse', '--verify', installed).trim();
  git(repo, 'merge-base', '--is-ancestor', base, main);
  const range = base + '..' + main;
  const globs = (patterns: string[]) => {
    const matchers = patterns.map(x => new Bun.Glob(x));
    return (path: string) => matchers.some(g => g.match(path));
  };
  const stages = Object.entries(p.leverage_paths).map(([id, paths]) => ({ id, matches: globs(paths) }));
  const candidates: Landing['candidates'] = [];
  const excluded = globs(p.excluded), ops = globs([...p.ops_paths, ...Object.values(p.leverage_paths).flat()]);
  const { parseSecurity4Policy, security4Hits } = require('../judge-butler/done-when.js') as typeof import('../judge-butler/done-when.js');
  const security = parseSecurity4Policy(table);
  const irreversible = globs(p.risky.irreversible), migration = globs(p.risky['data-migration']);
  const extra = globs(p.risky.security4_extra ?? []);
  const risk = (path: string) => extra(path) || security4Hits([path], security).length ? 'security4'
    : irreversible(path) ? 'irreversible' : migration(path) ? 'data-migration' : '';
  const paths = git(repo, 'diff', '--no-renames', '--name-only', '-z', range).split('\0').filter(Boolean);
  const runtime = paths.filter(x => !excluded(x));
  const riskFiles = runtime.filter(risk);
  const risks = [...new Set(riskFiles.map(risk))];
  const shas: string[] = [], times: number[] = [];
  if (risks.length || runtime.some(ops)) {
    // First-parent time is landing time, including for a merge of a long-lived branch.
    const log = git(repo, 'log', '--first-parent', '--diff-merges=first-parent', '--no-renames',
      '--format=%x00%H %ct', '--name-only', '-z', range);
    for (const block of log.split(/\0(?=[a-f0-9]{40} \d+\0)/)) {
      const [header, ...files] = block.split('\0');
      if (!header) continue;
      if (!files.some(f => { const path = f.replace(/^\n/, ''); return path && !excluded(path) && (ops(path) || risk(path)); })) continue;
      const [sha, time] = header.split(' ');
      const touched = stages.filter(s => files.some(f => {
        const path = f.replace(/^\n/, '');
        return !excluded(path) && s.matches(path);
      })).map(s => s.id);
      if (touched.length) candidates.push({ sha: sha!, at: Number(time) * 1000, stages: touched });
      shas.push(sha!); times.push(Number(time) * 1000);
    }
    if (!times.length) throw new Error('Missing operations landing time');
  }
  const pair = base + '..' + main;
  // Continuous arrivals must not postpone a decision past the lag alarm.
  const oldest = Math.min(...times);
  const due = oldest + p.spacing_min * minute;
  const value = { candidates, pair, batch: shas.length ? base + '..' + shas[0] : pair, shas, risks, riskFiles,
    docs: paths.length > 0 && !runtime.length, oldest, due };
  cache = { key, value };
  return value;
}

export const receipts = (root: string) => join(root, 'loops/rail-on-condition.jsonl');
export const decisions = (root: string) => join(root, 'loops/rail-on-landing.jsonl');
interface Receipt { cardError?: string; urgentMerge?: string; authorized?: boolean; at: string; urgent?: string; recovery?: string; batch: string; pair: string; decision?: string; card?: string; lag?: boolean; delivered?: boolean }
export function rows(path: string): Receipt[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(s => JSON.parse(s));
}
export function verdict(root: string, l: Landing) {
  return rows(decisions(root)).filter(r => r.batch === l.batch && r.decision).at(-1)?.decision; // a veto follows the answer it stops
}
/** RAIL-COUNCIL-ANSWER-KEPT: the council question already asked for this installed base. main moves every few minutes and the answer takes up to
 *  `deadline_min`, so a question tied to the newest landing was replaced before anyone could answer: no council answer was ever recorded, not
 *  even the one given on D-20261221-04. Later landings wait behind the asked range; after a reject they get their own question. */
export function askedRange(root: string, l: Landing, history = rows(receipts(root))): Landing {
  const base = l.pair.split('..')[0] + '..';
  const row = history.filter(r => r.card && r.batch?.startsWith(base)).at(-1);
  if (!row || row.batch === l.batch || verdict(root, { ...l, batch: row.batch }) === 'reject') return l;
  return { ...l, pair: row.pair, batch: row.batch, shas: l.shas.slice(Math.max(0, l.shas.indexOf(row.batch.slice(base.length)))) };
}
/** A new question names the newest GREEN commit, never the tip of main: only a GREEN commit is installed. Null = nothing new is GREEN yet. */
export function greenRange(root: string, repo: string, l: Landing): Landing | null {
  const green = verifiedGreenMain(root), [base, head] = l.pair.split('..') as [string, string];
  if (!green || green === base) return null;
  if (green === head) return l;
  try { git(repo, 'merge-base', '--is-ancestor', base, green); git(repo, 'merge-base', '--is-ancestor', green, head); }
  catch { return null; }
  const range = inspectLanding(repo, base, green);
  return range.shas.length ? range : null;
}
/** What the council is asked about: the files behind the risk and the PRs that changed them. As many files as `fits` allows. */
export function riskSummary(repo: string, l: Landing, fits: (text: string) => boolean = () => true): string {
  const files = l.riskFiles ?? [];
  if (!files.length) return '';
  const subjects = git(repo, 'log', '--first-parent', '--format=%s', l.pair, '--', ...files);
  const prs = [...new Set(Array.from(subjects.matchAll(/\(#(\d+)\)$/gm), m => '#' + m[1]))];
  const full = `${files.join(', ')}${prs.length ? ` (${prs.slice(0, 12).join(' ')})` : ''}`;
  if (fits(full)) return full;
  const short = (n: number) => `${[...files.slice(0, n), `${files.length - n} more files`].join(', ')} of ${prs.length} PRs, listed in the card details`;
  let n = files.length - 1;
  while (n > 0 && !fits(short(n))) n--;
  return short(n);
}
// The installed..main range drops a watched SHA as soon as HQ installs it or a descendant.
function leverage(root: string, l: Landing, history: Receipt[], p: ReturnType<typeof landingPolicy>) {
  if (!l.candidates?.length) return;
  const minutes = readJsonlTail<{ table?: { id: string; state: string }[] }>(join(root, 'cos/council/minutes.jsonl'), 2).at(-1);
  const red = new Set(minutes?.table?.filter(r => r.state === 'red').map(r => r.id));
  const { bulkHeld } = require('../worker/fleet-canary-ledger.js') as typeof import('../worker/fleet-canary-ledger.js');
  if (bulkHeld(root, true)) red.add('canary');
  const { projectRail, readRailRows } = require('../kit/stage-ledger/rail.js') as typeof import('../kit/stage-ledger/rail.js');
  const outcome = projectRail(readRailRows(root)).lastByKind.rail?.outcome;
  if (outcome === 'failed' || outcome === 'refused') red.add('rail');
  const handedOff = new Set(history.filter(r => r.recovery === 'handoff').map(r => r.urgent));
  const watched = new Set(history.map(r => r.urgent));
  return [...l.candidates].reverse().find(c => !handedOff.has(c.sha) &&
    (watched.has(c.sha) || c.stages.filter(id => red.has(id)).length > p.leverage_threshold));
}

export const railWhy = (sha: string, retry: boolean) => 'leverage ' + (retry ? 'retry ' : '') + sha;
function recoveryFacts(root: string, urgent: { sha: string; at: number }, history: Receipt[], now: number, slo: number): Facts {
  const watched = history.filter(r => r.urgent === urgent.sha);
  if (now < urgent.at + slo) return {};
  const retry = watched.find(r => r.recovery === 'retry');
  type Step = { recoveryKey: string; builtin?: string; nodeId: string; outcome: string; blocker?: string };
  const why = railWhy(urgent.sha, !!retry);
  const steps = readJsonlTail<Step>(join(root, 'ops-graphs/rail.jsonl'), landingPolicy().step_tail)
    .filter(s => s.recoveryKey === why && !s.nodeId.startsWith('unlock-'));
  const last = steps.at(-1);
  const failed = last && ['fail', 'error', 'partial', 'denied'].includes(last.outcome);
  if (retry && !failed && !last?.blocker && now < Date.parse(retry.at) + slo) return {};
  return { 'rail.recoveryDue': true, 'rail.recovery': retry ? 'handoff' : 'retry',
    'rail.blocker': last?.blocker ?? (last?.builtin === 'checked' ? 'install' : last?.nodeId ?? 'lock') };
}

export function landingFacts(l: Landing, now: Date, root?: string, lastAt?: string | null): Facts {
  const ahead = !!l.shas.length;
  const lag = ahead ? Math.floor((+now - l.oldest) / minute) : 0;
  const facts: Facts = { 'rail.opsAhead': ahead, 'rail.opsDueAt': ahead ? new Date(l.due).toISOString() : undefined,
    'rail.opsLagMin': lag, 'rail.risky': !!l.risks.length };
  if (!root) return facts;
  const history = rows(receipts(root));
  const p = landingPolicy(root);
  const last = Date.parse(lastAt ?? '');
  // A stage breach still gets SLO tracking, but cannot pull an upgrade forward.
  const interval = p.spacing_min * minute;
  // After an idle interval the first pending landing starts a fresh window.
  const due = last + interval >= l.oldest ? last + interval : l.oldest + interval;
  if (ahead) facts['rail.opsDueAt'] = new Date(due).toISOString();
  const urgent = +now >= due ? leverage(root, l, history, p) : undefined;
  const q = askedRange(root, l, history);
  const card = history.find(r => r.batch === q.batch && r.card)?.card;
  const decided = verdict(root, q);
  const undelivered = decided && decided !== 'reject' && decided !== 'skipped-docs-only'
    && !history.some(r => r.batch === q.batch && r.delivered);
  let pending = !decided;
  if (pending && card) {
    const { DecisionLedger } = require('../decisions/decision-ledger.js') as typeof import('../decisions/decision-ledger.js');
    const entry = new DecisionLedger({ stateDir: root }).show(card);
    pending = entry.status !== 'open' || +now >= Date.parse(entry.dueAt!);
  }
  // Keep the prior authorization's deadline even if a newer batch is still awaiting council.
  const recovery = urgent && history.some(r => r.urgent === urgent.sha && r.delivered && r.authorized)
    ? recoveryFacts(root, { ...urgent, at: Math.max(urgent.at, due) }, history, +now, p.install_slo_min * minute) : {};
  const edge = l.pair + '/' + (card ?? 'initial') + (undelivered ? '/deliver' : '');
  const reported = history.some(r => (r.batch === l.batch && r.urgent) || (r.pair === q.pair && r.lag));
  return { ...facts, ...recovery, 'rail.urgent': urgent?.sha, 'rail.edge': edge + (recovery['rail.recovery'] ?? ''),
    'rail.installPending': (pending || !!undelivered) && ahead, 'rail.docsOnly': pending && l.docs,
    'rail.lagDue': ahead && !reported && lag >= p.lag_card_min && (+now > due || p.lag_card_min < p.spacing_min) };
}

export function landingRefusalOwner(): string {
  try { return landingPolicy().owner; }
  catch {
    // The landing policy itself may be unreadable. Ask the supervising graph's owner.
    return parse(readFileSync(join(policies, '../triggers/rail-on-condition.yaml'), 'utf8')).loop.owner;
  }
}

export class LandingDecisionRefusal extends Error {
  override name = 'LandingDecisionRefusal';
  constructor(readonly base: string, main: string, reason: string) {
    super(`LandingDecisionRefusal: ${reason} for ${base}..${main}. Check rail-on-condition and rail-on-landing.jsonl.`);
  }
}

/** The commit whose own always-ratchet run passed (land-graph/train/main-refresh.ts is the only writer) · null = red, absent or unreadable. */
export function verifiedGreenMain(root: string): string | null {
  // A merged repair writes green without a measurement and leaves checkedAt absent (closeRatchetIncident).
  const row = readJson<{ status?: string; head?: string; checkedAt?: string; failingChecks?: unknown[] }>(mainRedStatePath(root));
  return row?.status === 'green' && Number.isFinite(Date.parse(row.checkedAt ?? '')) && !row.failingChecks?.length && /^[a-f0-9]{40}$/.test(row.head ?? '') ? row.head! : null;
}

/** A decision authorizes its measured base and head only. Order by main, never by receipt time.
 * A fresh safe decision may include new arrivals. Risky tails stay behind the approved prefix. */
export function decidedMain(root: string, repo: string, installed: string, main: string, urgentMerge?: string, batchRun = false): string {
  if (!/^[a-f0-9]{7,40}$/i.test(installed)) throw new Error('Unknown installed SHA');
  const base = git(repo, 'rev-parse', '--verify', installed).trim();
  git(repo, 'merge-base', '--is-ancestor', base, main);
  if (base === main) return base;
  let history: ReturnType<typeof rows>;
  try { history = rows(decisions(root)); }
  catch { throw new LandingDecisionRefusal(base, main, 'unreadable landing ledger'); }
  const byHead = new Map<string, { batch: string; decision: string }>();
  let heldBatch: string | undefined;
  for (const row of history) {
    if (typeof row?.pair !== 'string' || typeof row.batch !== 'string'
      || !row.pair.startsWith(base + '..') || !row.batch.startsWith(base + '..')) continue;
    if (!['auto', 'council-approve', 'council-timeout-default', 'reject', 'skipped-docs-only'].includes(row.decision ?? '')) continue;
    byHead.set(row.pair.slice(base.length + 2), { batch: row.batch, decision: row.decision! });
  }
  // The immediate PR event arrives before the scheduled landing decision. Recheck
  // first-parent membership after fetch and keep council holds and risky ranges intact.
  const freshDecision = (target = main) => {
    const range = inspectLanding(repo, base, target);
    if (range.docs || range.risks.length || verdict(root, range) === 'reject') return false;
    appendJsonl(decisions(root), { at: new Date().toISOString(), pair: range.pair, batch: range.batch,
      decision: 'auto', reason: urgentMerge ? 'urgent merge' : byHead.size ? 'batch refresh' : 'rail run' });
    return true;
  };
  if (urgentMerge) {
    const confirmed = history.some(row => row.urgentMerge === urgentMerge);
    const pending = git(repo, 'rev-list', '--first-parent', base + '..' + main).trim().split('\n');
    if (!confirmed || !pending.includes(urgentMerge)) throw new LandingDecisionRefusal(base, main, 'unverified urgent merge');
    if (freshDecision()) return main;
  }
  // Only a commit whose own ratchet run passed. The newest verified one is installed, not the unverified tip. An urgent merge (above) is the exception.
  let verified: string[] = [];
  const noGreen = () => new LandingDecisionRefusal(base, main, 'no GREEN main check (the main verifier in `eln land train serve` writes land-rail/main-status.json)');
  try {
    const green = verifiedGreenMain(root), path = git(repo, 'rev-list', '--first-parent', base + '..' + main).trim().split('\n');
    if (green && path.includes(green)) verified = path.slice(path.indexOf(green));
  } catch { throw new LandingDecisionRefusal(base, main, 'unmeasured landing range'); }
  const green = verified[0];
  if (!byHead.size) {
    // RAIL-DECIDES-AT-RUN: rail-on-condition decides only spacing_min after the last install, and every install starts a new base. With an
    // install each hour no base was ever decided: 45 rail runs refused in 36 h (12-20 15:22Z on). The rail has its own clock and
    // cooldown, so a running rail records the same `auto` a safe range would get. Risky and docs-only ranges still wait.
    if (!green) throw noGreen();
    let fresh = false;
    try { fresh = freshDecision(green); } catch { throw new LandingDecisionRefusal(base, main, 'unmeasured landing range'); }
    if (fresh) return green;
    throw new LandingDecisionRefusal(base, main, 'missing landing decision');
  }
  let unverified = false;
  try {
    for (const sha of git(repo, 'rev-list', '--first-parent', base + '..' + main).trim().split('\n')) {
      const receipt = byHead.get(sha);
      if (!receipt) continue;
      const range = inspectLanding(repo, base, sha);
      if (range.batch !== receipt.batch) continue;
      if (receipt.decision === 'reject' || receipt.decision === 'skipped-docs-only') {
        if (receipt.decision === 'reject' || range.docs) heldBatch ??= range.batch;
        continue;
      }
      if (!range.risks.length || receipt.decision !== 'auto') {
        if (!green) { unverified = true; break; }
        if (verified.includes(sha)) return batchRun && sha !== green && !heldBatch && freshDecision(green) ? green : sha;
        // Decided, but its own check has not passed yet: the verified part of the decided range, if it adds no risk of its own.
        const part = inspectLanding(repo, base, green).risks;
        if (part.every(risk => range.risks.includes(risk))) return green;
      }
    }
    if (unverified) throw noGreen();
    // A hold for an earlier batch cannot hide a missing decision on new operations.
    if (heldBatch && inspectLanding(repo, base, main).batch === heldBatch) return base;
  } catch (error) { throw error instanceof LandingDecisionRefusal ? error : new LandingDecisionRefusal(base, main, 'unmeasured landing range'); }
  throw new LandingDecisionRefusal(base, main, 'no valid landing decision');
}

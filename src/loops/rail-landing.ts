import { appendJsonl, readJson } from '../kit/homeostasis/ledger.js';
import { mainRedStatePath } from '../kit/silence-sources/index.js';
import { existsSync, readFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { Database } from 'bun:sqlite';
import { opsNumber } from '../kit/ops-values/reader.js';
import { join } from 'node:path';
import { readGraphFile } from '../graph-v2/graph-document.js';
import { readJsonlTail } from '../kit/qa-ledger/ledger-live.js';
import { runGitCommand } from '../git-fs/runner.js';
import { landingPolicy, policies } from './rail-landing-policy.js';
import { fastAncestors } from '../land-graph/train/main-status.js';
import { desktopBuilt, webScreenBroken, webBuildPath, type WebBuildRow } from '../land-graph/train/main-web-build.js';
import { railHeld, type Held } from './rail-held.js';
import { lastRailEnd } from '../kit/stage-ledger/rail-last-end.js';
import type { Facts } from './trigger-facts.js';

/** Why this request starts whatever the load is: an urgent commit, or a seat of `ask_now` asked for an install by hand. The run of such an ask can
 *  end without an install, and the decision then sends a request of its own; that one does not wait either. */
export function noLoadWait(root: string, fields: Record<string, unknown> | undefined, now: number): string | undefined {
  if (fields?.urgent_sha) return 'urgent';
  if (landingPolicy(root).ask_now.actors.includes(String(fields?.actor))) return `asked by ${String(fields?.actor)}`;
  const asked = askedNow(root, '', now);
  return asked ? `asked by ${asked.actor}` : undefined;
}

export function railLoadWait(db: Database, root: string, key: string, now: Date, urgent: string | undefined, readLoad: () => number = () => loadavg()[1]!): boolean {
  const line = opsNumber('rail-on-landing.yaml#load5_max', root);
  const limit = opsNumber('rail-on-landing.yaml#load_wait_max_min', root);
  let load: number | null = null;
  try { const n = readLoad(); if (Number.isFinite(n) && n >= 0) load = n; } catch { /* unreadable load never holds */ }
  db.run('CREATE TABLE IF NOT EXISTS rail_load_wait (request TEXT PRIMARY KEY, first_at INTEGER NOT NULL, ended INTEGER NOT NULL DEFAULT 0)');
  db.run('CREATE TABLE IF NOT EXISTS rail_load_wait_ledger (request TEXT NOT NULL, at TEXT NOT NULL, reason TEXT NOT NULL, load5 REAL, load5_max REAL NOT NULL, waited_min REAL NOT NULL)');
  return db.transaction(() => {
    const existing = db.query('SELECT first_at, ended FROM rail_load_wait WHERE request = ?').get(key) as { first_at: number; ended: number } | null;
    if (existing?.ended) return false;
    const waited = existing ? Math.max(0, (+now - existing.first_at) / minute) : 0;
    const hold = !urgent && load !== null && load > line && waited < limit;
    const record = (reason: string) => db.query('INSERT INTO rail_load_wait_ledger VALUES (?, ?, ?, ?, ?, ?)').run(key, now.toISOString(), reason, load, line, waited);
    if (hold && !existing) {
      db.query('INSERT INTO rail_load_wait(request, first_at) VALUES (?, ?)').run(key, +now);
      record('load above maximum');
    } else if (!hold && existing) {
      db.query('UPDATE rail_load_wait SET ended = 1 WHERE request = ?').run(key);
      record(urgent ? urgent : load === null ? 'load not read' : waited >= limit ? 'waited maximum' : 'load below maximum');
    } else if (urgent || load === null) record(urgent ?? 'load not read');
    return hold;
  }).immediate();
}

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
  securityChanges?: { sha: string; files: string[] }[];
  /** landings whose first line says (나): a repair of a fault that came twice or of one on today's install list */
  twice?: string[];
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
  const securityChanges: NonNullable<Landing['securityChanges']> = [];
  const shas: string[] = [], times: number[] = [], twice: string[] = [];
  {
    // First-parent time is landing time, including for a merge of a long-lived branch.
    const log = git(repo, 'log', '--first-parent', '--diff-merges=first-parent', '--no-renames',
      '--format=%x00%H %ct', '--name-only', '-z', range);
    const why = git(repo, 'log', '--first-parent', '--format=%x00%H%n%b', range).split('\0');
    for (const row of why) { const [sha, first] = row.split('\n'); if (sha && first?.includes('(나)')) twice.push(sha); }
    for (const block of log.split(/\0(?=[a-f0-9]{40} \d+\0)/)) {
      const [header, ...files] = block.split('\0');
      if (!header) continue;
      if (!files.some(f => { const path = f.replace(/^\n/, ''); return path && !excluded(path) && (ops(path) || risk(path)); })) continue;
      const [sha, time] = header.split(' ');
      const securityFiles = files.map(f => f.replace(/^\n/, '')).filter(f => f && !excluded(f) && risk(f) === 'security4');
      if (securityFiles.length) {
        securityChanges.push({ sha: sha!, files: securityFiles });
        for (const file of securityFiles) if (!riskFiles.includes(file)) riskFiles.push(file);
      }
      const touched = stages.filter(s => files.some(f => {
        const path = f.replace(/^\n/, '');
        return !excluded(path) && s.matches(path);
      })).map(s => s.id);
      if (touched.length) candidates.push({ sha: sha!, at: Number(time) * 1000, stages: touched });
      shas.push(sha!); times.push(Number(time) * 1000);
    }
    if (!times.length && (riskFiles.length || runtime.some(ops))) throw new Error('Missing operations landing time');
  }
  const risks = [...new Set(riskFiles.map(risk))];
  const pair = base + '..' + main;
  // Continuous arrivals must not postpone a decision past the lag alarm.
  const oldest = Math.min(...times);
  const due = oldest + p.spacing_min * minute;
  const value = { candidates, twice, securityChanges, pair, batch: shas.length ? base + '..' + shas[0] : pair, shas, risks, riskFiles,
    docs: paths.length > 0 && !runtime.length, oldest, due };
  cache = { key, value };
  return value;
}

export const receipts = (root: string) => join(root, 'loops/rail-on-condition.jsonl');
export const decisions = (root: string) => join(root, 'loops/rail-on-landing.jsonl');
interface Receipt { held?: string; cardError?: string; urgentMerge?: string; authorized?: boolean; veto?: string; at: string; urgent?: string; recovery?: string; batch: string; pair: string; decision?: string; card?: string; lag?: boolean; delivered?: boolean; reason?: string }

/** A started install answers only the commit it actually targets. */
export function approvedRunStarted(root: string, sha: string, since: number): boolean {
  const { projectRail, readRailRows } = require('../kit/stage-ledger/rail.js') as typeof import('../kit/stage-ledger/rail.js');
  return projectRail(readRailRows(root)).entries.some(e => e.kind === 'rail' && e.target === sha && !e.namedHosts
    && Date.parse(e.requestedAt) >= since && (e.outcome === 'open' || e.outcome === 'ok'));
}
/** An approval is spent when its own install started, or when a finished install put another build under it: its range then starts at a build that is gone. */
export function approvalOver(root: string, row: Record<string, unknown>): boolean {
  const { hqInstalled, projectRail, readRailRows } = require('../kit/stage-ledger/rail.js') as typeof import('../kit/stage-ledger/rail.js');
  const sha = String(row.approved_sha), since = Date.parse(String(row.approved_at ?? row.at));
  const base = /^rail-([a-f0-9]{40})\.\./u.exec(String(row.id ?? ''))?.[1];
  return approvedRunStarted(root, sha, since) || !!base && projectRail(readRailRows(root)).entries.some(e => e.kind === 'rail' && hqInstalled(e)
    && !e.namedHosts && !!e.target && e.target !== base && Date.parse(e.requestedAt) >= since);
}
/** The installed build has a question for exactly this commit and its answer is not written yet. */
export function answerNotWritten(root: string, sha: string): boolean {
  const asked = rows(receipts(root)).filter(r => r.pair), pair = asked.at(-1)?.pair.split('..')[0] + '..' + sha;
  return asked.some(r => r.card && r.pair === pair) && !rows(decisions(root)).some(r => r.pair === pair && r.decision);
}
export function rows(path: string): Receipt[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(s => JSON.parse(s));
}
export function verdict(root: string, l: Landing) {
  const decision = rows(decisions(root)).filter(r => r.batch === l.batch && r.decision).at(-1)?.decision; // a veto follows the answer it stops
  return ['council-timeout-default', 'release-decided'].includes(decision ?? '') && l.risks.includes('security4') ? undefined : decision;
}

/** A rejection holds the rejected commit until somebody asks for a commit by name after it, and what landed since until the next regular time.
 *  An ask made before the rejection is answered by it: on 12-25 16:50 the same commit came back two minutes after a «no», from the ask it had answered. */
export function rejectedInstall(root: string, l: Landing, now: number, lastAt?: string | null, target?: string) {
  const base = l.pair.split('..')[0]! + '..';
  const history = rows(decisions(root));
  const row = history.filter(r => r.batch?.startsWith(base) && r.decision === 'reject' && r.card
    && history.filter(later => later.batch === r.batch && later.decision).at(-1) === r).at(-1);
  if (!row?.card) return undefined;
  const boundary = l.shas.indexOf(row.batch.slice(base.length));
  if (boundary < 0) return undefined;
  // A new security change is a different question, even if it adds to the rejected range.
  if ((l.securityChanges ?? []).some(c => { const i = l.shas.indexOf(c.sha); return i >= 0 && i < boundary; })) return undefined;
  const { DecisionLedger } = require('../decisions/decision-ledger.js') as typeof import('../decisions/decision-ledger.js');
  const entry = new DecisionLedger({ stateDir: root }).show(row.card);
  const rejectedAt = Date.parse(row.veto ? row.at : entry.decidedAt ?? row.at);
  if (!Number.isFinite(rejectedAt)) throw new Error('Unknown install rejection time');
  const interval = landingPolicy(root).spacing_min * minute;
  const last = Date.parse(lastAt ?? '');
  const first = Number.isFinite(last) && last + interval >= l.oldest ? last + interval : l.oldest + interval;
  const until = first > rejectedAt ? first : first + (Math.floor((rejectedAt - first) / interval) + 1) * interval;
  const ask = askedNow(root, base.slice(0, -2), now, lastAt);
  const askedAgain = !!ask?.sha && ask.at > rejectedAt;
  return { card: row.card, until, held: !askedAgain && (row.batch === (target ? base + target : l.batch) || now < until) };
}
/** RAIL-ASKS-AFTER-ROLLBACK: this commit was approved, failed to install and was rolled back. The rail never installs it again, so its answer
 *  must not hold the question: on 12-23 every later landing waited behind such a card, with no way to ask about the commit that had the repair. */
function rolledBack(root: string, sha: string): boolean {
  const seen = rows(join(root, 'loops/rail-council.jsonl')) as (Receipt & { writing?: string; rolledBack?: string })[];
  return seen.filter(r => r.writing === sha || r.rolledBack === sha).at(-1)?.rolledBack === sha;
}
/** RAIL-COUNCIL-ANSWER-KEPT: the council question already asked for this installed base. main moves every few minutes and the answer takes up to
 *  `deadline_min`, so a question tied to the newest landing was replaced before anyone could answer: no council answer was ever recorded, not
 *  even the one given on D-20261221-04. Later landings wait behind the asked range; after a reject they get their own question. */
export function askedRange(root: string, l: Landing, history = rows(receipts(root)), now?: number): Landing {
  const base = l.pair.split('..')[0] + '..';
  const row = history.filter(r => r.card && r.batch?.startsWith(base)).at(-1);
  const pin = askedNow(root, base.slice(0, -2), now)?.sha;
  if (pin && row?.pair !== base + pin) return l; // an ask for one commit is a question of its own
  if (!row || row.batch === l.batch || ['reject', 'superseded'].includes(verdict(root, { ...l, batch: row.batch }) ?? '') || rolledBack(root, row.pair.slice(base.length))) return l;
  const boundary = l.shas.indexOf(row.batch.slice(base.length));
  if (boundary < 0) return l;
  const older = new Set((l.securityChanges ?? []).filter(c => l.shas.indexOf(c.sha) >= boundary).flatMap(c => c.files));
  // APPROVAL-SURVIVES-A-LATER-LANDING (12-26 16:40): 21 seconds after a yes, main changed one of the read files again. The approved commit does not hold
  // that change, yet the yes was dropped and the same files were asked a second time. Only an unanswered question gives way.
  if ((l.securityChanges ?? []).some(c => l.shas.indexOf(c.sha) < boundary && c.files.some(f => older.has(f)))) {
    const { DecisionLedger } = require('../decisions/decision-ledger.js') as typeof import('../decisions/decision-ledger.js');
    if (new DecisionLedger({ stateDir: root }).show(row.card!).choice !== 'a') return l;
  }
  return { ...l, pair: row.pair, batch: row.batch, shas: l.shas.slice(boundary) };
}
/** RAIL-ASK-ONE-COMMIT: the commit an install may use now. An ask that names a commit gets that one or nothing: a newer GREEN commit may be the
 *  one to avoid (12-24: 6148631d4bb9 was GREEN and broken, and nothing could ask for the GREEN commit before it). */
function installableNow(root: string, repo: string, base: string, now?: number): string | null {
  const pin = askedNow(root, base, now)?.sha;
  if (!pin) return verifiedGreenMain(root, repo);
  return measuredGreen(root)(pin) && !screenBroken(root, repo, pin) ? pin : null;
}
/** The commit an ask names, when it was measured and main reached it after the installed one: every question and decision is then about the range up to it. */
export function askedCommit(root: string, repo: string, installed: string, main: string, now = new Date()): string | null {
  try {
    const base = git(repo, 'rev-parse', '--verify', installed).trim(), pin = askedNow(root, base, +now)?.sha;
    if (!pin || pin === base || installableNow(root, repo, base, +now) !== pin) return null;
    return git(repo, 'rev-list', '--first-parent', `${base}..${main}`).split('\n').includes(pin) ? pin : null;
  } catch { return null; }
}
/** A new question names the newest GREEN commit, never the tip of main: only a GREEN commit is installed. Null = nothing new is GREEN yet. */
export function greenRange(root: string, repo: string, l: Landing, now?: number): Landing | null {
  const [base, head] = l.pair.split('..') as [string, string], green = installableNow(root, repo, base, now);
  if (!green || green === base || rolledBack(root, green)) return null;
  if (green === head) return l;
  try { git(repo, 'merge-base', '--is-ancestor', base, green); git(repo, 'merge-base', '--is-ancestor', green, head); }
  catch { return null; }
  const range = inspectLanding(repo, base, green);
  return range.shas.length ? range : null;
}
/** The commits before the first risky one can go alone, up to one that was itself measured GREEN: a commit before a GREEN one may still be
 *  RED (12-23: 51d47879 was installed that way). */
export function safePrefix(root: string, repo: string, l: Landing, now?: number): Landing | null {
  const green = greenRange(root, repo, l, now);
  if (!green) return null;
  const [base, head] = green.pair.split('..') as [string, string];
  const commits = git(repo, 'rev-list', '--first-parent', '--reverse', `${base}..${head}`).trim().split('\n').filter(Boolean);
  const measured = measuredGreen(root);
  let safe: Landing | null = null;
  for (const sha of commits) {
    const range = inspectLanding(repo, base, sha);
    if (range.risks.length) break;
    if (range.shas.length && !range.docs && measured(sha) && !screenBroken(root, repo, sha)) safe = range;
  }
  return safe;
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
function leverage(root: string, l: Landing, history: Receipt[], p: ReturnType<typeof landingPolicy>): { sha: string; at: number; why: string } | undefined {
  if (!l.candidates?.length) return;
  const minutes = readJsonlTail<{ table?: { id: string; state: string; red?: string[] }[] }>(join(root, 'cos/council/minutes.jsonl'), 2).at(-1);
  const red = new Map<string, string[]>((minutes?.table ?? []).filter(r => r.state === 'red').map(r => [r.id, r.red?.length ? r.red : ['red']]));
  const stopped = (id: string, why: string) => red.set(id, [...red.get(id) ?? [], why, why, why]);
  const { bulkHeld } = require('../worker/fleet-canary-ledger.js') as typeof import('../worker/fleet-canary-ledger.js');
  if (bulkHeld(root, true)) stopped('canary', 'held');
  const { projectRail, readRailRows } = require('../kit/stage-ledger/rail.js') as typeof import('../kit/stage-ledger/rail.js');
  const outcome = projectRail(readRailRows(root)).lastByKind.rail?.outcome;
  if (outcome === 'failed') stopped('rail', 'failed');
  const handedOff = new Set(history.filter(r => r.recovery === 'handoff').map(r => r.urgent));
  const watched = new Set(history.map(r => r.urgent));
  const twice = new Set(l.twice);
  for (const c of [...l.candidates].reverse()) {
    if (handedOff.has(c.sha)) continue;
    const measures = c.stages.flatMap(id => (red.get(id) ?? []).map(m => `${id}.${m}`));
    const score = measures.length + Number(measures.length > 0 && twice.has(c.sha));
    if (watched.has(c.sha) || score > p.leverage_threshold)
      return { sha: c.sha, at: c.at, why: `${score} points: ${[...new Set(measures)].join(', ') || 'watched since it was first seen'}${twice.has(c.sha) ? ', a fault that came twice' : ''}` };
  }
}

/** A CEO install request is trusted only when the authenticated surface says so; a display name is never identity. */
export function isVerifiedCeoInstallNow(event: Record<string, unknown>): boolean {
  const actor = String(event.actor ?? '').toUpperCase();
  const source = String(event.source ?? event.channel ?? '').toLowerCase();
  const verified = event.verified === true || event.ceo_verified === true || event.identity_verified === true;
  return actor === 'CEO' && verified && (source === 'chat' || source === 'telegram');
}

/** INSTALL-ANY-TIME: the newest `rail.now` with which a seat of `ask_now.actors` asked for an install of everything since the installed build
 *  was started. An ask that the installed build already answered, one that names hosts, and an old one do not count. The tab update after an install (`update-all`)
 *  names the installed build too and answers nothing: on 12-24 an approved ask was lost to it. `sha` = it names one commit. */
export function askedNow(root: string, base: string, now = Date.now(), lastAt?: string | null, replaced?: { id: string; sha: string; by: string }[]): { at: number; actor: string; id: string; sha?: string } | null {
  const p = landingPolicy(root).ask_now;
  const { hqInstalled, projectRail, readRailRows } = require('../kit/stage-ledger/rail.js') as typeof import('../kit/stage-ledger/rail.js');
  const install = projectRail(readRailRows(root)).entries.filter(e => e.kind !== 'update-all' && !!e.target?.startsWith(base) && !['refused', 'up-to-date'].includes(e.outcome ?? '')).at(-1);
  const since = Date.parse(install?.requestedAt ?? lastAt ?? '');
  const all = readJsonlTail<Record<string, unknown>>(join(root, 'loops/trigger-events.jsonl'), 2000);
  const byName = (e: Record<string, unknown>) => !e.urgent_sha || e.urgent_sha === e.expected_sha; // the same commit in both fields is one ask by name
  const asks = all.filter(e => e.topic === 'rail.now' && p.actors.includes(String(e.actor)) && !e.hosts && byName(e));
  for (const e of all.filter(e => e.topic === 'rail.now'
    && ((String(e.actor).toUpperCase() !== 'CROWN' && p.actors.includes(String(e.actor))) || isVerifiedCeoInstallNow(e))
    && !e.hosts && !e.urgent_sha)) if (!asks.includes(e)) asks.push(e);
  for (let i = asks.length - 1; i >= 0; i--) if (String(asks[i].actor).toUpperCase() === 'CROWN') asks.splice(i, 1);
  asks.sort((a, b) => all.indexOf(a) - all.indexOf(b));
  // A partial fleet failure can still have installed this exact build at HQ. The old ask must not block a newer one.
  const answered = (e: Record<string, unknown>) => e.expected_sha
    ? approvedRunStarted(root, String(e.expected_sha), Date.parse(String(e.at)))
      || !!install && !install.namedHosts && hqInstalled(install) && install.target === e.expected_sha && Date.parse(String(e.at)) <= since
    : Date.parse(String(e.at)) <= since;
  const passed = readJson<{ passed?: string[] }>(join(root, 'land-rail/installable-main.json'))?.passed ?? [];
  const place = (e: Record<string, unknown>) => passed.indexOf(String(e.expected_sha));
  // ASK-ENDS-WITH-THE-INSTALL-THAT-HOLDS-IT (12-27): an ask of 17:07 whose commit went in with a later install had no run of its own, so it
  // came back at 23:18 and every hourly install was refused for it. A finished install that began after the ask and is newer than its commit ends it.
  const built = install?.target ? passed.indexOf(install.target) : -1;
  const held = (e: Record<string, unknown>) => !!install && hqInstalled(install) && Date.parse(String(e.at)) <= since && place(e) < built;
  const delivered = (e: Record<string, unknown>) => e.expected_sha && !held(e) && all.some(d => d.approved_sha === e.expected_sha && d.actor === actor && Date.parse(String(d.at)) >= Date.parse(String(e.at)));
  let row = asks.filter(e => e.expected_sha && delivered(e) && !answered(e) || now - Date.parse(String(e.at)) < p.valid_min * minute).at(-1);
  // NAMED-ASK-KEEPS-ITS-START (12-29 20:32): 35 s after the approval of a named commit another program asked without a commit. That later ask had to
  // wait for the spacing, and the answer of the named one was not even written until 20:42. An open ask by name goes first; the other one is served by it or after it.
  if (row && !row.expected_sha) {
    const past = rows(decisions(root)), refused = (e: Record<string, unknown>) => past.some(r => r.decision === 'reject' && r.pair?.endsWith('..' + e.expected_sha) && Date.parse(r.at) >= Date.parse(String(e.at)));
    // A commit that nobody measured and nobody was asked about holds nothing back.
    const known = (e: Record<string, unknown>) => place(e) >= 0 || delivered(e) || rows(receipts(root)).some(r => r.card && r.pair?.endsWith('..' + e.expected_sha));
    row = asks.filter(e => { const t = Date.parse(String(e.at)); return e.expected_sha && t <= now && (now - t < p.valid_min * minute || delivered(e)) && !answered(e) && !held(e) && !refused(e) && known(e); }).at(-1) ?? row;
  }
  if (row?.expected_sha && !row.replace) {
    // OLDER-ASK-DOES-NOT-REPLACE (12-24 12:02): eleven seconds after an ask with an open card, another hand asked for a commit that the first one
    // contains, and nobody answered the first any more. Among open asks the newest named commit wins; `replace` asks for the older one on purpose.
    const since0 = asks.map(e => !!e.replace).lastIndexOf(true); // what was asked before a replacement on purpose is over
    const open = asks.slice(Math.max(0, since0)).filter(e => { const t = Date.parse(String(e.at)); return t <= now && (now - t < p.valid_min * minute || !!delivered(e)) && !answered(e); });
    const newest = place(row) < 0 ? row : open.reduce((best, e) => place(e) > place(best) ? e : best, row);
    if (newest !== row) for (const e of open.slice(open.indexOf(newest) + 1)) if (place(e) >= 0 && place(e) < place(newest))
      replaced?.push({ id: String(e.id), sha: String(e.expected_sha), by: String(newest.expected_sha) });
    row = newest;
  }
  const at = Date.parse(String(row?.at ?? ''));
  return row && at <= now && (now - at < p.valid_min * minute || !!delivered(row)) && !answered(row) ? { at, actor: String(row.actor), id: String(row.id), ...(row.expected_sha ? { sha: String(row.expected_sha) } : {}) } : null;
}

/** When the next install may start, and what decided it. */
function nextDue(root: string, l: Landing, now: number, history: Receipt[], p: ReturnType<typeof landingPolicy>, lastAt?: string | null) {
  const last = Date.parse(lastAt ?? '');
  const after = (min: number) => { const interval = min * minute; return last + interval >= l.oldest ? last + interval : l.oldest + interval; };
  const asked = askedNow(root, l.pair.split('..')[0]!, now, lastAt), high = leverage(root, l, history, p);
  const usual = Math.min(after(p.spacing_min), high ? Math.max(high.at, (last || 0) + p.leverage_spacing_min * minute) : Infinity);
  const ended = asked && !asked.sha ? lastRailEnd(root) : null;
  const askDue = asked && ended !== null && ended <= now ? Math.max(asked.at, ended + p.spacing_min * minute) : asked?.at;
  const due = askDue === undefined ? usual : Math.min(askDue, usual);
  const waiting = asked && !asked.sha && askDue !== undefined && due > now;
  return { asked, high, due,
    why: waiting ? `asked by ${asked.actor} (${asked.id}) waits for spacing until ${new Date(due).toISOString()}; an ask with expected_sha goes at once`
      : asked ? `asked by ${asked.actor} (${asked.id})` : high ? `high leverage ${high.sha.slice(0, 12)}, ${high.why}` : `hourly` };
}

export const railWhy = (sha: string, retry: boolean) => 'leverage ' + (retry ? 'retry ' : '') + sha;
function recoveryFacts(root: string, urgent: { sha: string; at: number }, history: Receipt[], now: number, slo: number, repo?: string): Facts {
  const watched = history.filter(r => r.urgent === urgent.sha);
  const { projectRail, readRailRows } = require('../kit/stage-ledger/rail.js') as typeof import('../kit/stage-ledger/rail.js');
  const active = projectRail(readRailRows(root)).entries.some(e => e.kind === 'rail' && e.outcome === 'open'
    && !!e.target && /^[a-f0-9]{12,40}$/i.test(e.target)
    && (urgent.sha.startsWith(e.target) || !!repo && runGitCommand(repo, ['merge-base', '--is-ancestor', urgent.sha, e.target]).status === 0));
  if (active || now < urgent.at + slo) return {};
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

/** What holds a waiting GREEN build now and was not told yet for this installed base. */
export function newHeld(root: string, l: Landing, now: number, history = rows(receipts(root)), lastAt?: string | null): Held | null {
  const base = l.pair.split('..')[0]!, green = verifiedGreenMain(root), p = landingPolicy(root);
  if (l.docs || !green || green === base || rolledBack(root, green)) return null;
  const next = nextDue(root, l, now, history, p, lastAt);
  const waiting = next.asked && !next.asked.sha && next.due > now;
  const held = railHeld(root, base, now, { due: next.due, spacingMin: p.spacing_min, sayMin: p.held_say_min,
    ...(waiting ? { ask: { id: next.asked!.id, actor: next.asked!.actor, why: next.why } } : {}) });
  return held && !history.some(r => r.held === held.key) ? held : null;
}

export function landingFacts(l: Landing, now: Date, root?: string, lastAt?: string | null, repo?: string): Facts {
  const ahead = !!l.shas.length;
  const lag = ahead ? Math.floor((+now - l.oldest) / minute) : 0;
  const facts: Facts = { 'rail.opsAhead': ahead, 'rail.opsDueAt': ahead ? new Date(l.due).toISOString() : undefined,
    'rail.opsLagMin': lag, 'rail.risky': !!l.risks.length };
  if (!root) return facts;
  const history = rows(receipts(root));
  const p = landingPolicy(root);
  // After an idle interval the first pending landing starts a fresh window.
  const schedule = nextDue(root, l, +now, history, p, lastAt);
  const { asked, high, why } = schedule;
  const rejection = rejectedInstall(root, l, +now, lastAt);
  const due = rejection?.held ? Math.max(schedule.due, rejection.until) : schedule.due;
  if (ahead) facts['rail.opsDueAt'] = new Date(due).toISOString();
  const urgent = +now >= due ? high : undefined;
  const q = askedRange(root, l, history, +now);
  const card = history.filter(r => r.batch === q.batch && r.card).at(-1)?.card;
  const recorded = verdict(root, q);
  const decided = recorded === 'superseded' || rejection && (!rejection.held || !!asked?.sha) && recorded === 'reject' ? undefined : recorded;
  const delivery = history.find(r => r.batch === q.batch && r.delivered);
  const approvedSha = q.pair.split('..')[1]!;
  const retry = !!delivery && !!asked?.sha && asked.sha === approvedSha && Number.isFinite(Date.parse(delivery.at)) && +now >= Date.parse(delivery.at) + p.install_slo_min * minute
    && !approvedRunStarted(root, approvedSha, Date.parse(delivery.at));
  const undelivered = decided && decided !== 'reject' && decided !== 'skipped-docs-only'
    && (!delivery || retry && !history.some(r => r.batch === q.batch && (r.reason === 'approval-retry' || r.recovery === 'retry')));
  let pending = !decided, late = false, answered = false, deadlineEdge = '', dueMs = 0;
  if (pending && card) {
    const { DecisionLedger } = require('../decisions/decision-ledger.js') as typeof import('../decisions/decision-ledger.js');
    const entry = new DecisionLedger({ stateDir: root }).show(card);
    answered = entry.status !== 'open';
    const deadline = dueMs = Date.parse(entry.dueAt!), overdue = +now >= deadline;
    pending = answered || overdue;
    late = answered && overdue; // an answer after the deadline is a new event: the deadline already fired once
    if (!answered && q.risks.includes('security4') && overdue)
      deadlineEdge = '/deadline-' + (Math.floor((+now - deadline) / (p.council.deadline_min * minute)) + 1);
  }
  // RAIL-NEVER-LEFT-WAITING: past the deadline and its wait, the card without a green canary fires once more, for the release seat to decide.
  if (pending && dueMs && +now >= dueMs + p.council.release_after_min * minute) deadlineEdge ||= '/release';
  // RAIL-WAITS-FOR-GREEN-CANARY: while the canary runs nothing is decided or delivered, or the finished canary would find its event already spent.
  // A security range needs an answer whatever the canary says, so its card comes out meanwhile (CANARY-GIVES-WAY: two waits at once).
  const { installedCanary } = require('../worker/fleet-canary-ledger.js') as typeof import('../worker/fleet-canary-ledger.js');
  const waiting = !asked && !answered && !undelivered && !q.risks.includes('security4') && installedCanary(root, l.pair.split('..')[0]!, +now) === 'running';
  // The SLO begins when this urgent request is authorized and delivered, not while its card awaits an answer.
  // Preserve the first authorization even if a newer batch is awaiting council; an unreadable timestamp is not a deadline.
  const authorization = urgent && history.find(r => r.urgent === urgent.sha && r.delivered && r.authorized);
  const authorizedAt = Date.parse(authorization?.at ?? '');
  const recovery = urgent && Number.isFinite(authorizedAt)
    ? recoveryFacts(root, { ...urgent, at: Math.max(urgent.at, due, authorizedAt) }, history, +now, p.install_slo_min * minute, repo) : {};
  const held = ahead ? newHeld(root, l, +now, history, lastAt) : null;
  const edge = l.pair + '/' + (card ?? 'initial') + (rejection && (!rejection.held || asked?.sha) ? '/after-reject-' + rejection.until : '') + (undelivered ? retry ? '/deliver-retry' : '/deliver' : pending && late ? '/answered' : waiting ? '/canary' : '') + deadlineEdge + (held ? '/held' + held.key.slice(held.key.indexOf('/')) : '');
  const reported = history.some(r => (r.batch === l.batch && r.urgent) || (r.pair === q.pair && r.lag));
  return { ...facts, ...recovery, 'rail.dueWhy': why, 'rail.urgent': urgent?.sha, 'rail.edge': edge + (recovery['rail.recovery'] ?? ''),
    'rail.askSpacing': !!asked && (!!asked.sha || due > +now), // an ask without a commit waits behind an open one that names its commit, too
    'rail.approvalRetry': !!undelivered && retry, 'rail.installPending': (pending || !!undelivered) && ahead && !waiting, 'rail.docsOnly': pending && l.docs, 'rail.heldDue': !!held,
    'rail.lagDue': ahead && !reported && lag >= p.lag_card_min && (+now > due || p.lag_card_min < p.spacing_min) };
}

export function landingRefusalOwner(): string {
  try { return landingPolicy().owner; }
  catch {
    // The landing policy itself may be unreadable. Ask the supervising graph's owner.
    return readGraphFile(join(policies, '../triggers/rail-on-condition.yaml')).loop.owner;
  }
}

export class LandingDecisionRefusal extends Error {
  override name = 'LandingDecisionRefusal';
  constructor(readonly base: string, main: string, reason: string) {
    super(`LandingDecisionRefusal: ${reason} for ${base}..${main}. Check rail-on-condition and rail-on-landing.jsonl.`);
  }
}

/** This commit itself was measured well, or fast landings link it to one that was (land-graph/train/main-status.ts recordFastMain). */
export function measuredGreen(root: string): (sha: string) => boolean {
  const passed = new Set(readJson<{ passed?: string[] }>(join(root, 'land-rail/installable-main.json'))?.passed);
  return sha => [...fastAncestors(root, sha)].some(c => passed.has(c));
}
/** The newest commit an install may use: its own always-ratchet run passed, or failed only on names known for longer than a repair takes
 *  (land-graph/train/main-red-state.ts is the only writer). While main is RED or being repaired this is the last such commit · null = none on file. */
export function verifiedGreenMain(root: string, repo?: string): string | null {
  const newest = newestGreenMain(root);
  if (!repo || !newest || !screenBroken(root, repo, newest)) return newest;
  const passed = readJson<{ passed?: string[] }>(join(root, 'land-rail/installable-main.json'))?.passed ?? [];
  // From the newest one back, and stop at the first that fits: each question is several git calls, and asking all 200 took more than the two minutes of a round (12-26 21:24-21:36).
  return [...passed].reverse().find(sha => /^[a-f0-9]{40}$/.test(sha) && !screenBroken(root, repo, sha)) ?? null;
}
const olderIn = (repo: string) => (older: string, newer: string) => {
  try { git(repo, 'merge-base', '--is-ancestor', older, newer); return true; } catch { return false; }
};
const screenBroken = (root: string, repo: string, sha: string) => {
  const ancestor = olderIn(repo);
  if (webScreenBroken(root, sha, ancestor)) return true;
  const row = readJson<WebBuildRow>(webBuildPath(root, 'start'));
  // No answer for this long means the check itself does not run: only the commit it saw fail stays out, and a repair that nobody measured goes on.
  if (row && Date.now() - Date.parse(row.at) > opsNumber('main-red.yaml#start_silent_min', root) * 60_000) return !row.ok && row.commit === sha;
  if (webScreenBroken(root, sha, ancestor, 'start')) return true;
  if (!row || row.commit === sha || !ancestor(row.commit, sha)) return false;
  try { return !!git(repo, 'diff', '--name-only', row.commit, sha, '--', 'src/').trim(); }
  catch { return true; }
};
/** CUT-TAKES-THE-MEASURED-COMMIT: the newest commit an install may use, whose desktop program was also built: a release ships both. */
export function cuttableMain(root: string, repo: string): string | null {
  const passed = readJson<{ passed?: string[] }>(join(root, 'land-rail/installable-main.json'))?.passed ?? [];
  for (const sha of [newestGreenMain(root), ...passed.reverse()])
    if (sha && /^[a-f0-9]{40}$/.test(sha) && appsBuild(root, repo, sha)) return sha;
  return null;
}
/** The web screen and the desktop program of `sha` are known to build. */
export const appsBuild = (root: string, repo: string, sha: string): boolean => !screenBroken(root, repo, sha) && desktopBuilt(root, sha, olderIn(repo));
export function measuredInstallableMain(root: string, repo: string, sha: string): boolean {
  if (!measuredGreen(root)(sha)) return false;
  return !screenBroken(root, repo, sha);
}
export function newestGreenMain(root: string): string | null {
  // A merged repair writes green without a measurement and leaves checkedAt absent (closeRatchetIncident).
  const row = readJson<{ status?: string; head?: string; checkedAt?: string; failingChecks?: unknown[] }>(mainRedStatePath(root));
  if (row?.status === 'green' && Number.isFinite(Date.parse(row.checkedAt ?? '')) && !row.failingChecks?.length && /^[a-f0-9]{40}$/.test(row.head ?? '')) return row.head!;
  const last = readJson<{ head?: string }>(join(root, 'land-rail/installable-main.json'))?.head;
  return last && /^[a-f0-9]{40}$/.test(last) ? last : null;
}

/** A decision authorizes its measured base and head only. Order by main, never by receipt time.
 * A fresh safe decision may include new arrivals. Risky tails stay behind the approved prefix. */
export function decidedMain(root: string, repo: string, installed: string, main: string, urgentMerge?: string, batchRun = false, now = Date.now(), measuredCandidate?: string): string {
  if (!/^[a-f0-9]{7,40}$/i.test(installed)) throw new Error('Unknown installed SHA');
  const base = git(repo, 'rev-parse', '--verify', installed).trim();
  git(repo, 'merge-base', '--is-ancestor', base, main);
  if (base === main) return base;
  let history: ReturnType<typeof rows>;
  try { history = rows(decisions(root)); }
  catch { throw new LandingDecisionRefusal(base, main, 'unreadable landing ledger'); }
  // RAIL-WAITS-FOR-GREEN-CANARY: while the installed build has no green mandatory canary, only an answered card may bring the next build.
  const { installedCanary } = require('../worker/fleet-canary-ledger.js') as typeof import('../worker/fleet-canary-ledger.js');
  const canary = installedCanary(root, base, now);
  // An ask by name does not wait for a canary that still runs. One that ended without green still needs an answer.
  let waits = canary === 'not-green';
  if (canary === 'running') {
    try { waits = !askedNow(root, base, now); }
    catch { throw new LandingDecisionRefusal(base, main, 'unmeasured landing range'); }
  }
  const missing = waits ? `the mandatory canary of the installed build is ${canary}, the next build needs a card` : 'missing landing decision';
  const byHead = new Map<string, { batch: string; decision: string; at: string; reason?: string; card?: string }>();
  let heldBatch: string | undefined;
  for (const row of history) {
    if (typeof row?.pair !== 'string' || typeof row.batch !== 'string'
      || !row.pair.startsWith(base + '..') || !row.batch.startsWith(base + '..')) continue;
    if (!['auto', 'council-approve', 'council-timeout-default', 'release-decided', 'reject', 'skipped-docs-only', 'superseded'].includes(row.decision ?? '')) continue;
    byHead.set(row.pair.slice(base.length + 2), { batch: row.batch, decision: row.decision!, at: row.at, reason: row.reason, card: row.card });
  }
  // The immediate PR event arrives before the scheduled landing decision. Recheck
  // first-parent membership after fetch and keep council holds and risky ranges intact.
  const freshDecision = (target = main) => {
    if (waits && !urgentMerge) return false; // a landing marked CEO-urgent or main-RED was already asked for by name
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
  }
  // Only a commit whose own ratchet run passed. Urgent requests do not replace the main measurement.
  // RAIL-APPROVAL-IS-NOT-A-CHECK: «older than a GREEN commit» is no measurement. On 12-23 51d47879 and on 12-24 a6d7b81075d5 were approved
  // seconds after they landed, and a later GREEN commit let them through unmeasured. The approval now brings the newest measured part.
  let verified: string[] = [];
  const measured = measuredGreen(root);
  let pin: string | undefined;
  const noGreen = () => new LandingDecisionRefusal(base, main, pin ? `the asked commit ${pin} is not measured GREEN on this range` : 'no GREEN main check (the main verifier in `eln land train serve` writes land-rail/main-status.json)');
  try {
    pin = askedNow(root, base, now)?.sha;
    const green = measuredCandidate === undefined ? installableNow(root, repo, base, now)
      : measuredInstallableMain(root, repo, measuredCandidate) ? measuredCandidate : null;
    const path = git(repo, 'rev-list', '--first-parent', base + '..' + main).trim().split('\n');
    if (green && path.includes(green)) verified = pin ? [green] : path.slice(path.indexOf(green)).filter(sha => (sha === green || measured(sha)) && !screenBroken(root, repo, sha));
  } catch { throw new LandingDecisionRefusal(base, main, 'unmeasured landing range'); }
  const green = verified[0];
  try {
    const current = inspectLanding(repo, base, main);
    const lastEnd = lastRailEnd(root);
    const hold = rejectedInstall(root, current, now, lastEnd === null ? undefined : new Date(lastEnd).toISOString(), green);
    if (hold?.held) return base;
  } catch { throw new LandingDecisionRefusal(base, main, 'unmeasured rejection hold'); }
  if (!byHead.size) {
    // RAIL-DECIDES-AT-RUN: rail-on-condition decides only spacing_min after the last install, and every install starts a new base. With an
    // install each hour no base was ever decided: 45 rail runs refused in 36 h (12-20 15:22Z on). The rail has its own clock and
    // cooldown, so a running rail records the same `auto` a safe range would get. Risky and docs-only ranges still wait.
    if (!green) throw noGreen();
    let fresh = false;
    try { fresh = freshDecision(green); } catch { throw new LandingDecisionRefusal(base, main, 'unmeasured landing range'); }
    if (fresh) return green;
    throw new LandingDecisionRefusal(base, main, missing);
  }
  // OLD-APPROVAL-ENDS-WITH-CARD: a question asked for this base ends what the rail approved by itself before it. 12-23 18:40: a request from
  // the fleet took such an old part off the shelf and installed it while the question about the whole range was still open.
  const cards = rows(receipts(root)).filter(row => row.card && row.pair?.startsWith(base + '..'));
  const card = cards.at(-1)?.card, askedAt = Date.parse(cards.find(row => row.card === card)?.at ?? '');
  let ended = false, unverified = false;
  try {
    const commits = git(repo, 'rev-list', '--first-parent', base + '..' + main).trim().split('\n');
    for (const sha of commits) {
      const receipt = byHead.get(sha);
      if (!receipt) continue;
      const range = inspectLanding(repo, base, sha);
      if (range.batch !== receipt.batch) continue;
      if (waits && ['auto', 'council-timeout-default'].includes(receipt.decision)) continue; // nobody chose it
      if (receipt.decision === 'auto' && Date.parse(receipt.at) <= askedAt
        && !(receipt.reason === 'security-safe-prefix' && !range.risks.length)) { ended = true; continue; }
      if (['council-timeout-default', 'release-decided'].includes(receipt.decision) && range.risks.includes('security4')) continue;
      if (receipt.decision === 'superseded') continue;
      if (receipt.decision === 'reject' || receipt.decision === 'skipped-docs-only') {
        if (receipt.decision === 'reject' || range.docs) heldBatch ??= range.batch;
        continue;
      }
      if (!range.risks.length || receipt.decision !== 'auto') {
        if (!green) { unverified = true; break; }
        if (verified.includes(sha)) return batchRun && sha !== green && !heldBatch && freshDecision(green) ? green : sha;
        // Decided, but its own check has not passed yet, or an ask names another commit: the verified part of the decided range, if it adds no risk of its own.
        // APPROVAL-ENDS-AT-ITS-COMMIT (12-26 09:51): a commit after the decided one needs more than the same kind of risk. A security file that came
        // later was in no question, and an ask by name for that commit would have installed it on the answer to the older card.
        const part = [green, ...verified.filter(c => c !== green && commits.indexOf(c) > commits.indexOf(sha))]
          .find(c => commits.indexOf(c) < commits.indexOf(sha) ? !inspectLanding(repo, sha, c).risks.length && !inspectLanding(repo, base, c).docs
            : (r => !r.docs && r.risks.every(risk => range.risks.includes(risk)))(inspectLanding(repo, base, c)));
        if (part) return part;
      }
    }
    if (unverified) throw noGreen();
    // A hold for an earlier batch cannot hide a missing decision on new operations.
    if (heldBatch && inspectLanding(repo, base, main).batch === heldBatch) return base;
  } catch (error) { throw error instanceof LandingDecisionRefusal ? error : new LandingDecisionRefusal(base, main, 'unmeasured landing range'); }
  throw new LandingDecisionRefusal(base, main, waits ? missing : ended ? `${card} is not answered yet, and it ended the older approval` : 'no valid landing decision');
}

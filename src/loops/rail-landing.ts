import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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
  const refs = git(repo, 'for-each-ref', '--format=%(objectname)', 'refs/heads/main', 'refs/remotes/origin/main').trim().split('\n');
  const [local, remote] = refs;
  if (!remote || local === remote) return local;
  const base = git(repo, 'merge-base', local!, remote).trim();
  if (base !== local && base !== remote) throw new Error('Divergent main refs');
  return base === local ? remote : local;
}

export interface Landing {
  pair: string; batch: string; shas: string[]; oldest: number; due: number; risks: string[]; docs: boolean;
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
  const excluded = globs(p.excluded), ops = globs(p.ops_paths);
  const { parseSecurity4Policy, security4Hits } = require('../judge-butler/done-when.js') as typeof import('../judge-butler/done-when.js');
  const security = parseSecurity4Policy(table);
  const irreversible = globs(p.risky.irreversible), migration = globs(p.risky['data-migration']);
  const risk = (path: string) => security4Hits([path], security).length ? 'security4'
    : irreversible(path) ? 'irreversible' : migration(path) ? 'data-migration' : '';
  const paths = git(repo, 'diff', '--no-renames', '--name-only', '-z', range).split('\0').filter(Boolean);
  const runtime = paths.filter(x => !excluded(x));
  const risks = [...new Set(runtime.map(risk).filter(Boolean))];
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
      shas.push(sha!); times.push(Number(time) * 1000);
    }
    if (!times.length) throw new Error('Missing operations landing time');
  }
  const pair = base + '..' + main;
  const value = { pair, batch: shas.length ? base + '..' + shas[0] : pair, shas, risks,
    docs: paths.length > 0 && !runtime.length, oldest: Math.min(...times), due: Math.max(...times) + p.debounce_min * minute };
  cache = { key, value };
  return value;
}

export const receipts = (root: string) => join(root, 'loops/rail-on-condition.jsonl');
export const decisions = (root: string) => join(root, 'loops/rail-on-landing.jsonl');
function rows(path: string): { batch: string; pair: string; decision?: string; card?: string; lag?: boolean; delivered?: boolean }[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(s => JSON.parse(s));
}
export function verdict(root: string, l: Landing) {
  return rows(decisions(root)).find(r => r.batch === l.batch)?.decision;
}
export function landingFacts(l: Landing, now: Date, root?: string): Facts {
  const ahead = !!l.shas.length;
  const lag = ahead ? Math.floor((+now - l.oldest) / minute) : 0;
  const facts: Facts = { 'rail.opsAhead': ahead, 'rail.opsDueAt': ahead ? new Date(l.due).toISOString() : undefined,
    'rail.opsLagMin': lag, 'rail.risky': !!l.risks.length };
  if (!root) return facts;
  const history = rows(receipts(root));
  const card = history.find(r => r.batch === l.batch && r.card)?.card;
  const decided = verdict(root, l);
  const undelivered = decided && decided !== 'reject' && decided !== 'skipped-docs-only'
    && !history.some(r => r.batch === l.batch && r.delivered);
  let pending = !decided;
  if (pending && card) {
    const { DecisionLedger } = require('../decisions/decision-ledger.js') as typeof import('../decisions/decision-ledger.js');
    const entry = new DecisionLedger({ stateDir: root }).show(card);
    pending = entry.status !== 'open' || +now >= Date.parse(entry.dueAt!);
  }
  return { ...facts, 'rail.edge': l.pair + '/' + (card ?? 'initial') + (undelivered ? '/deliver' : ''), 'rail.installPending': (pending || !!undelivered) && ahead,
    'rail.docsOnly': pending && l.docs, 'rail.lagDue': ahead && lag >= landingPolicy().lag_card_min && !history.some(r => r.pair === l.pair && r.lag) };
}

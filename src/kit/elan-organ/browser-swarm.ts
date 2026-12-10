import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { classifyFailureHandler } from '../../graph-runner/classify-failure-handler.js';
import type { InProcessHandlerRegistry } from '../../graph-runner/in-process-registry.js';
import { runGraph } from '../../graph-runner/runner.js';
import { organAggregateHandler, type OrganPart } from './aggregate.js';

export interface BrowserPrice {
  vendor: string;
  price: number;
  currency: string;
  source: string;
  quote?: string;
}

export interface BrowserSwarmOptions {
  ask: string;
  root?: string;
  plan(ask: string, memberCount: number): Promise<string[][]>;
  missingVendors(ask: string, rows: readonly PriceRow[]): Promise<string[]>;
  openSpace(member: number): Promise<string>;
  readPrice(space: string, vendor: string): Promise<BrowserPrice>;
  onStep?(step: string): void;
}

interface PriceRow extends Omit<BrowserPrice, 'source' | 'quote'> {
  sources: string[];
}

export interface BrowserDecisionCard {
  rows: PriceRow[];
  markdown: string;
}

const graphDir = join(import.meta.dir, '../../../graphs/browser-world');
const done = (result: unknown) => ({ ok: true, outcome: 'done', result });
const failed = (reason: string) => ({ ok: true, outcome: 'failed', result: { reason } });

function validPrice(vendor: string, quote: BrowserPrice): boolean {
  const url = URL.parse(quote.source);
  return quote.vendor === vendor && Number.isFinite(quote.price) && quote.price >= 0 &&
    /^[A-Z]{3}$/u.test(quote.currency) && !!url && ['https:', 'http:'].includes(url.protocol) &&
    !url.username && !url.password;
}

function priceCard(rows: PriceRow[]): BrowserDecisionCard {
  const cell = (value: string) => value.replace(/[\r\n]/gu, ' ').replace(/[\\|`*_\[\]<>]/gu, '\\$&');
  return {
    rows,
    markdown: [
      '## Vendor price comparison',
      '',
      '| Vendor | Price | Sources |',
      '| --- | ---: | --- |',
      ...rows.map(row => `| ${cell(URL.parse(row.vendor)?.hostname ?? row.vendor)} | ${row.currency} ${row.price} | ${row.sources.map(source => cell(source)).join(', ')} |`),
    ].join('\n'),
  };
}

/** Browser state enters through the space inbox ports. Graph ledgers record the plan, recovery and verification outcome. */
export async function runBrowserSwarm(options: BrowserSwarmOptions): Promise<BrowserDecisionCard> {
  const runId = randomUUID();
  const spaces = new Set<string>();
  let plan: string[][] = [];
  let observations: BrowserPrice[][] = [];
  let parts: OrganPart[] = [];
  const rows: PriceRow[] = [];
  let card: BrowserDecisionCard | undefined;
  let reason: string | undefined;
  let memberRetry = false;
  const stop = (message: string) => { reason = message; return failed(message); };

  async function runMember(path: string, vendors: string[], member: number) {
    let space: string | undefined;
    const quotes: BrowserPrice[] = [];
    let death: { kind: string; cls: string; ref: string; text: string } | undefined;
    const memberRunId = `${runId}-${member}`;
    const handlers: InProcessHandlerRegistry = {
      'browser-swarm-read': async () => {
        try {
          if (death) options.onStep?.('retry');
          if (space === undefined) {
            const opened = await options.openSpace(member);
            if (!opened || spaces.has(opened)) throw new Error('Expected a distinct member space');
            spaces.add(opened);
            space = opened;
          }
          for (const vendor of vendors.slice(quotes.length)) {
            const quote = await options.readPrice(space, vendor);
            if (!validPrice(vendor, quote)) throw new Error(`Invalid price evidence for ${vendor}`);
            quotes.push(quote);
          }
          return done(quotes);
        } catch (error) {
          death = { kind: 'run-died', cls: 'browser-inbox', ref: memberRunId, text: String(error) };
          return { ok: true, outcome: 'failed', result: { death } };
        }
      },
      'classify-failure': async context => {
        options.onStep?.('autopsy');
        return classifyFailureHandler(context);
      },
    };
    const state = await runGraph(path, {
      runId: memberRunId, quiet: true, input: { ask: options.ask, context: { member, vendors }, prior: {} },
      deps: { root: options.root, inProcessHandlers: handlers },
    });
    return { outcome: state.status, quotes, lastFailure: death?.text };
  }

  const handlers: InProcessHandlerRegistry = {
    'browser-swarm-captain': async ({ nodeInput }) => {
      const { member_count } = nodeInput as { member_count: number };
      plan = await options.plan(options.ask, member_count);
      if (!Array.isArray(plan) || plan.length !== member_count || plan.some(vendors =>
        !Array.isArray(vendors) || !vendors.length || vendors.some(v => typeof v !== 'string' || !v.trim()) ||
        new Set(vendors).size !== vendors.length)) return stop('Invalid captain plan');
      const vendors = [...new Set(plan.flat())];
      if (vendors.some(vendor => plan.filter(group => group.includes(vendor)).length < 2)) {
        return stop('Each vendor needs two member observations for cross-check');
      }
      return done({ plan, units: vendors });
    },
    'browser-swarm-members': async ({ nodeInput }) => {
      const { member_graph } = nodeInput as { member_graph: string };
      const runs = await Promise.allSettled(plan.map((vendors, index) => runMember(join(graphDir, member_graph), vendors, index)));
      observations = runs.map(run => run.status === 'fulfilled' ? run.value.quotes : []);
      parts = runs.map((run, index) => ({
        part: String(index), units: plan[index]!, base: null, files: [],
        outcome: run.status === 'fulfilled' ? run.value.outcome : 'failed',
        evidence: observations[index]!.map(quote => quote.source),
      }));
      const rejected = runs.find(run => run.status === 'rejected' || run.value.outcome !== 'done');
      if (rejected) {
        const detail = rejected.status === 'rejected' ? String(rejected.reason) : rejected.value.lastFailure;
        reason = detail ? `Browser member failed: ${detail}` : 'A browser member could not finish';
        // A failed member result is not a decision. Ask for one retry before the card.
        memberRetry = true;
        return failed(reason);
      }
      return done({ parts });
    },
    'organ-aggregate': organAggregateHandler,
    'browser-swarm-member-retry': async () => {
      if (!memberRetry) return stop('Member retry was requested without a failed member result');
      memberRetry = false;
      options.onStep?.('retry');
      const failedIndex = parts.findIndex(part => part.outcome !== 'done');
      if (failedIndex < 0) return stop('No failed member result to retry');
      const rerun = await runMember(join(graphDir, 'swarm-member.yaml'), plan[failedIndex]!, failedIndex);
      observations[failedIndex] = rerun.quotes;
      parts[failedIndex] = {
        part: String(failedIndex), units: plan[failedIndex]!, base: null, files: [],
        outcome: rerun.outcome, evidence: rerun.quotes.map(quote => quote.source),
      };
      if (rerun.outcome !== 'done') {
        return stop(rerun.lastFailure ? `Browser member failed: ${rerun.lastFailure}` : 'A browser member could not finish');
      }
      return done({ parts });
    },
    'browser-swarm-verify': async () => {
      if (memberRetry || parts.some(part => part.outcome !== 'done')) {
        return stop('A failed member result must be retried before a decision');
      }
      options.onStep?.('verify');
      for (const vendor of new Set(plan.flat())) {
        const quotes = observations.flatMap(group => group.filter(quote => quote.vendor === vendor));
        const first = quotes[0];
        if (!first || quotes.length < 2 || quotes.some(q => q.price !== first.price || q.currency !== first.currency || q.source !== first.source)) {
          return stop(`Price or source cross-check failed for ${vendor}`);
        }
        rows.push({ vendor, price: first.price, currency: first.currency, sources: [first.source] });
      }
      const cited = new Set(rows.flatMap(row => row.sources.map(source => new URL(source).href)));
      for (const match of options.ask.matchAll(/https?:\/\/[^\s<>"`]+/giu)) {
        // Strip prose punctuation and unmatched closing parentheses from Markdown links.
        let link = match[0].replace(/[.,;!?]+$/u, '');
        while (link.endsWith(')') && link.split(')').length > link.split('(').length) link = link.slice(0, -1);
        const url = URL.parse(link);
        if (!url || !cited.has(url.href)) return stop(`Requested link missing from verified rows: ${link}`);
      }
      try {
        const missing = await options.missingVendors(options.ask, rows);
        if (missing.length) return stop(`Requested vendors missing from verified rows: ${missing.join(', ')}`);
      } catch {
        return stop('Could not verify that the table covers the requested vendors');
      }
      return done(rows);
    },
    'browser-swarm-decision': async () => {
      card = priceCard(rows);
      options.onStep?.('decision');
      return done(card);
    },
  };
  const state = await runGraph(join(graphDir, 'swarm.yaml'), {
    runId, quiet: true, input: { ask: options.ask, context: {}, prior: {} },
    deps: { root: options.root, inProcessHandlers: handlers },
  });
  if (state.status !== 'done' || !card) {
    throw new Error(reason ?? `Browser swarm stopped at ${state.path.at(-1) ?? state.status} (run ${runId})`);
  }
  return card;
}

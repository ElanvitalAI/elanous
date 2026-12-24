import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { handRuntimeNames } from '../graph-v2/hand-runtime-selection.js';
import { CHILD_HARNESS_BODY } from '../worker/child-work-graph.js';
import { loadElanWorkdirPolicy } from '../worker/workdir-contract.js';
import { shippedVerbCatalog, standaloneVerbUnit } from './verb-catalog.js';
import { listGraphRunRows } from './runner.js';

interface Count {
  runs: number;
  lastRunId: string | null;
  lastStartedAt: string | null;
}
interface Brain extends Count { provider: string | null; model: string | null }
interface Cell extends Count { verb: string; body: string; runtime: string | null; brains: Brain[] }
const empty = (): Count => ({ runs: 0, lastRunId: null, lastStartedAt: null });
const record = (x: unknown): Record<string, unknown> =>
  x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {};
const name = (x: unknown) => typeof x === 'string' ? x.trim() : '';

function count(row: Count, id: string, at: string) {
  row.runs++;
  if (!row.lastStartedAt || Date.parse(at) > Date.parse(row.lastStartedAt)
    || (Date.parse(at) === Date.parse(row.lastStartedAt) && id > row.lastRunId!)) {
    row.lastStartedAt = at;
    row.lastRunId = id;
  }
}

// Join the two existing receipt formats to the unit ledger. A launch request or
// a parent waiting for approval is not evidence that the verb actually ran.
export function verbBodyMatrix(root: string, bodyView = false) {
  const { catalog, errors } = shippedVerbCatalog();
  if (!catalog) throw new Error(errors.join('\n'));
  const runtimes = handRuntimeNames();
  const cells: Cell[] = bodyView
    ? catalog.verbs.flatMap(({ verb }) => ['main-thread', CHILD_HARNESS_BODY, 'subagent', 'mission', 'elan']
      .map(body => ({ verb, body, runtime: null, brains: [], ...empty() })))
    : catalog.verbs.flatMap(({ verb }) =>
      [...runtimes, null].map(runtime => ({
        verb, body: runtime === null ? CHILD_HARNESS_BODY : 'hand-tab', runtime, brains: [], ...empty(),
      })));
  if (!bodyView) cells.push(...catalog.verbs.map(({ verb }) => ({ verb, body: 'subagent', runtime: null, brains: [], ...empty() })));
  const ledger = listGraphRunRows(root);
  const units = new Map(ledger.runs.filter(r => !r.dryRun && r.status === 'done')
    .map(r => [JSON.stringify([r.graphId, r.runId]), r]));
  const seen = new Set<string>();
  let unreadable = ledger.unreadable;
  let rejected = 0;
  let outsideView = 0;
  function accept(receipt: Record<string, unknown>, hand: boolean, directoryId?: string) {
    const body = record(receipt.body);
    const runtime = hand ? name(receipt.runtime) : null;
    const cell = cells.find(c => c.verb === receipt.verb && c.body === body.kind && c.runtime === runtime);
    const omittedHand = bodyView && hand && body.kind === 'hand-tab' && runtimes.includes(runtime!)
      && catalog!.verbs.some(({ verb }) => verb === receipt.verb);
    const verb = cell?.verb ?? (omittedHand ? name(receipt.verb) : '');
    const id = name(hand ? receipt.childRunId : receipt.runId);
    const graph = standaloneVerbUnit(catalog!, verb)?.call.split('@')[0];
    const run = units.get(JSON.stringify([graph, id]));
    if ((!cell && !omittedHand) || !graph || !id || !run?.startedAt || !name(body.id)
      || (!hand && (receipt.graphId !== graph || body.id !== directoryId))) {
      rejected++;
      return;
    }
    const key = JSON.stringify([verb, body.kind, runtime, id]);
    if (seen.has(key)) return;
    seen.add(key);
    if (!cell) { outsideView++; return; }
    const actual = record(receipt.actualBrain);
    const provider = name(actual.provider);
    const model = name(actual.model);
    const pair = provider && model ? { provider, model } : { provider: null, model: null };
    let brain = cell.brains.find(b => b.provider === pair.provider && b.model === pair.model);
    if (!brain) cell.brains.push(brain = { ...pair, ...empty() });
    count(brain, id, run.startedAt);
    count(cell, id, run.startedAt);
  }

  for (const parent of ledger.runs) {
    if (parent.dryRun) continue;
    for (const receipt of parent.receipts) accept(record(receipt), true);
  }

  // Only the canonical artifact directory, never handoff copies or paths supplied by graph inputs.
  const { dirs } = loadElanWorkdirPolicy();
  function entries(path: string, directories: boolean): string[] {
    try {
      return readdirSync(path, { withFileTypes: true })
        .filter(e => directories ? e.isDirectory() : e.isFile()).map(e => e.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') unreadable++;
      return [];
    }
  }
  const base = join(root, dirs.runs);
  for (const run of entries(base, true)) {
    const bodies = join(base, run, 'bodies');
    for (const id of entries(bodies, true)) {
      const artifacts = join(bodies, id, dirs.artifacts);
      for (const file of entries(artifacts, false)) {
        if (!/^verb\.[a-z][a-z0-9-]*\.json$/.test(file)) continue;
        try {
          const receipt = record(JSON.parse(readFileSync(join(artifacts, file), 'utf8')));
          if (file !== `verb.${receipt.verb}.json`) rejected++;
          else accept(receipt, false, id);
        } catch { unreadable++; }
      }
    }
  }
  return { cells, unreadable, rejected, ...(bodyView ? { outsideView } : {}) };
}

export function renderVerbBodyMatrix({ cells, unreadable, rejected, outsideView }: ReturnType<typeof verbBodyMatrix>) {
  return [
    'Verb\tBody\tRuntime\tRuns\tLast run ID\tObserved brains (runs, last run ID)',
    ...cells.map(c => [c.verb, c.body, c.runtime ?? '-', c.runs, c.lastRunId ?? '-',
      c.brains.map(b => `${b.provider ? b.provider + '/' + b.model : 'unknown'} (${b.runs}, ${b.lastRunId})`).join(', ') || '-',
    ].join('\t')),
    `Unreadable records or directories: ${unreadable} · Rejected receipts: ${rejected}${outsideView === undefined ? '' : ` · Outside this view: ${outsideView}`}`,
  ].join('\n');
}

// HETERO-M1-LIVE-VERB-RUNS: the milestone asks for one completed run per verb on each of three bodies.
// A hand tab counts on any runtime, so its runtime cells fold into one. Shared IDs prove nothing twice.
export function m1VerbBodyView({ cells, unreadable, rejected }: ReturnType<typeof verbBodyMatrix>) {
  const verbs = [...new Set(cells.map(c => c.verb))];
  const m1 = verbs.flatMap(verb => (['hand-tab', CHILD_HARNESS_BODY, 'subagent'] as const).map(body => {
    const row = { verb, body, ...empty() };
    for (const c of cells.filter(x => x.verb === verb && x.body === body)) {
      row.runs += c.runs;
      if (c.lastRunId && c.lastStartedAt && (!row.lastStartedAt || Date.parse(c.lastStartedAt) > Date.parse(row.lastStartedAt)
        || (Date.parse(c.lastStartedAt) === Date.parse(row.lastStartedAt) && c.lastRunId > row.lastRunId!))) {
        row.lastStartedAt = c.lastStartedAt;
        row.lastRunId = c.lastRunId;
      }
    }
    return row;
  }));
  const ids = m1.flatMap(c => c.lastRunId ? [c.lastRunId] : []);
  const missing = m1.filter(c => !c.lastRunId).map(c => `${c.verb}/${c.body}`);
  const distinct = new Set(ids).size === ids.length;
  return { cells: m1, missing, distinct, complete: !missing.length && distinct && m1.length === verbs.length * 3, unreadable, rejected };
}

export function renderM1VerbBodyView(view: ReturnType<typeof m1VerbBodyView>) {
  return [
    'Verb\tBody\tRuns\tLast run ID',
    ...view.cells.map(c => [c.verb, c.body, c.runs, c.lastRunId ?? 'MISSING'].join('\t')),
    `M1 ${view.complete ? 'complete' : 'incomplete'}: ${view.cells.length - view.missing.length}/${view.cells.length} cells`
      + ` · distinct IDs: ${view.distinct ? 'yes' : 'no'} · missing: ${view.missing.join(', ') || '-'}`,
    `Unreadable records or directories: ${view.unreadable} · Rejected receipts: ${view.rejected}`,
  ].join('\n');
}

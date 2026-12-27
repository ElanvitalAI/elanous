import { createHash, randomUUID } from 'node:crypto';
import {
  accessSync,
  constants,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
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
export interface CaptainBody {
  verb: string;
  body: string;
  bodyId: string;
  runtime: string | null;
  brain: { provider: string | null; model: string | null };
  runId: string;
  graphId: string;
  startedAt: string;
  workKind: string | null;
}
export interface CaptainSummary {
  captain: string;
  workKind: string | null;
  bodies: CaptainBody[];
}
export interface VerbBodyMatrixResult {
  generatedAt: string;
  cells: Cell[];
  captains: CaptainSummary[];
  unreadable: number;
  rejected: number;
  outsideView?: number;
}

const BODY_KINDS = ['main-thread', CHILD_HARNESS_BODY, 'subagent', 'mission', 'elan'] as const;
const ALL_BODY_KINDS = new Set<string>(['hand-tab', ...BODY_KINDS]);
const SUMMARY_DIR = '.verb-matrix-summary';
const SUMMARY_VERSION = 1;
const summaryDigest = (payload: string) => createHash('sha256').update(payload).digest('hex');

const empty = (): Count => ({ runs: 0, lastRunId: null, lastStartedAt: null });
const record = (x: unknown): Record<string, unknown> =>
  x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {};
const name = (x: unknown) => typeof x === 'string' ? x.trim() : '';

function captainIdOf(receipt: Record<string, unknown>, fallbackRunId: string): string {
  const cap = receipt.captain;
  if (typeof cap === 'string' && cap.trim()) return cap.trim();
  const id = name(record(cap).id);
  return id || fallbackRunId;
}

function workKindOf(receipt: Record<string, unknown>, fallbackWorkKind: string | null): string | null {
  return name(receipt.workKind) || name(receipt.kind) || fallbackWorkKind || null;
}

function count(row: Count, id: string, at: string) {
  row.runs++;
  if (!row.lastStartedAt || Date.parse(at) > Date.parse(row.lastStartedAt)
    || (Date.parse(at) === Date.parse(row.lastStartedAt) && id > row.lastRunId!)) {
    row.lastStartedAt = at;
    row.lastRunId = id;
  }
}

interface DirStamp { ino: number; mtimeMs: number }
interface GraphDirStamp extends DirStamp { graphId: string }
interface CachedArtifactDir {
  run: string;
  id: string;
  ino: number;
  mtimeMs: number;
  ctimeMs: number;
  unreadable: number;
  files: { file: string; receipt: Record<string, unknown> }[];
}
interface PersistedSummary {
  version: number;
  bodyView: boolean;
  catalogKey: string;
  writtenAt: number;
  graphRunsDir: DirStamp | null;
  graphDirs: GraphDirStamp[];
  hasVolatileGraphRuns: boolean;
  runsDir: DirStamp | null;
  runsDirUnreadable: number;
  artifactDirs: CachedArtifactDir[];
  result: VerbBodyMatrixResult;
}

function statDir(path: string): { stamp: DirStamp | null; unreadable: boolean } {
  try {
    const s = statSync(path);
    return s.isDirectory() ? { stamp: { ino: s.ino, mtimeMs: s.mtimeMs }, unreadable: false } : { stamp: null, unreadable: false };
  } catch (error) {
    return { stamp: null, unreadable: (error as NodeJS.ErrnoException).code !== 'ENOENT' };
  }
}

function sameDirStamp(a: DirStamp | null, b: DirStamp | null, writtenAt: number): boolean {
  if (a === null && b === null) return true;
  if (!a || !b) return false;
  return a.ino === b.ino && a.mtimeMs === b.mtimeMs && Math.floor(b.mtimeMs) < Math.floor(writtenAt);
}

function readSummary(file: string, bodyView: boolean, catalogKey: string): PersistedSummary | undefined {
  try {
    const env = JSON.parse(readFileSync(file, 'utf8')) as { payload?: unknown; digest?: unknown };
    if (typeof env.payload !== 'string' || typeof env.digest !== 'string' || summaryDigest(env.payload) !== env.digest) return undefined;
    const parsed = JSON.parse(env.payload) as PersistedSummary;
    if (parsed.version !== SUMMARY_VERSION || parsed.bodyView !== bodyView || parsed.catalogKey !== catalogKey
      || !Number.isFinite(parsed.writtenAt) || !Array.isArray(parsed.graphDirs) || !Array.isArray(parsed.artifactDirs)
      || !parsed.result || typeof parsed.result.generatedAt !== 'string' || !Array.isArray(parsed.result.cells)
      || !Array.isArray(parsed.result.captains) || !Number.isFinite(parsed.result.unreadable) || !Number.isFinite(parsed.result.rejected)) {
      return undefined;
    }
    return parsed;
  } catch {
    return undefined;
  }
}

function currentGraphDirs(root: string): { base: DirStamp | null; dirs: GraphDirStamp[] } | null {
  const basePath = join(root, 'graph-runs');
  const baseStat = statDir(basePath);
  if (baseStat.unreadable) return null;
  if (!baseStat.stamp) return { base: null, dirs: [] };
  try {
    const dirs: GraphDirStamp[] = [];
    for (const graphId of readdirSync(basePath)) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(graphId)) continue;
      const st = statDir(join(basePath, graphId));
      if (st.unreadable) return null;
      if (st.stamp) dirs.push({ graphId, ...st.stamp });
    }
    dirs.sort((a, b) => a.graphId.localeCompare(b.graphId));
    return { base: baseStat.stamp, dirs };
  } catch {
    return null;
  }
}

// Join the two existing receipt formats to the unit ledger. A launch request or
// a parent waiting for approval is not evidence that the verb actually ran.
export function verbBodyMatrix(root: string, bodyView = false): VerbBodyMatrixResult {
  const { catalog, errors } = shippedVerbCatalog();
  if (!catalog) throw new Error(errors.join('\n'));
  const runtimes = handRuntimeNames();
  const catalogKey = `${catalog.verbs.map(v => `${v.verb}:${v.call}`).join(',')}|${runtimes.join(',')}`;
  const summaryDir = join(root, 'graph-runs', SUMMARY_DIR);
  const summaryFile = join(summaryDir, bodyView ? 'by-body.json' : 'default.json');
  const cached = readSummary(summaryFile, bodyView, catalogKey);
  const { dirs } = loadElanWorkdirPolicy();
  const runsBase = join(root, dirs.runs);

  if (cached && !cached.hasVolatileGraphRuns) {
    const gDirs = currentGraphDirs(root);
    const graphUnchanged = !!gDirs && sameDirStamp(cached.graphRunsDir, gDirs.base, cached.writtenAt)
      && gDirs.dirs.length === cached.graphDirs.length
      && gDirs.dirs.every((d, i) => d.graphId === cached.graphDirs[i]!.graphId && sameDirStamp(cached.graphDirs[i]!, d, cached.writtenAt));
    const runsBaseStat = statDir(runsBase);
    if (graphUnchanged && !runsBaseStat.unreadable && sameDirStamp(cached.runsDir, runsBaseStat.stamp, cached.writtenAt)) {
      let artifactsUnchanged = true;
      for (const entry of cached.artifactDirs) {
        try {
          const st = statSync(join(runsBase, entry.run, 'bodies', entry.id, dirs.artifacts));
          if (!st.isDirectory() || st.ino !== entry.ino || st.mtimeMs !== entry.mtimeMs || st.ctimeMs !== entry.ctimeMs
            || Math.floor(st.mtimeMs) >= Math.floor(cached.writtenAt)) {
            artifactsUnchanged = false;
            break;
          }
        } catch {
          artifactsUnchanged = false;
          break;
        }
      }
      if (artifactsUnchanged) return cached.result;
    }
  }

  const cells: Cell[] = bodyView
    ? catalog.verbs.flatMap(({ verb }) => BODY_KINDS
      .map(body => ({ verb, body, runtime: null, brains: [], ...empty() })))
    : catalog.verbs.flatMap(({ verb }) =>
      [...runtimes, null].map(runtime => ({
        verb, body: runtime === null ? CHILD_HARNESS_BODY : 'hand-tab', runtime, brains: [], ...empty(),
      })));
  if (!bodyView) cells.push(...catalog.verbs.map(({ verb }) => ({ verb, body: 'subagent', runtime: null, brains: [], ...empty() })));

  const ledger = listGraphRunRows(root);
  const units = new Map(ledger.runs.filter(r => !r.dryRun && r.status === 'done')
    .map(r => [JSON.stringify([r.graphId, r.runId]), r]));
  const parentGraphByRunId = new Map<string, string>();
  for (const r of ledger.runs) {
    if (!parentGraphByRunId.has(r.runId)) parentGraphByRunId.set(r.runId, r.graphId);
  }
  const seen = new Set<string>();
  const captainMap = new Map<string, CaptainSummary>();
  let unreadable = ledger.unreadable;
  let rejected = 0;
  let outsideView = 0;

  function accept(
    receipt: Record<string, unknown>,
    hand: boolean,
    captainFallback: string,
    workKindFallback: string | null,
    directoryId?: string,
  ) {
    const body = record(receipt.body);
    const bodyKind = name(body.kind);
    const runtime = hand ? name(receipt.runtime) : null;
    const cell = cells.find(c => c.verb === receipt.verb && c.body === bodyKind && c.runtime === runtime);
    const validVerb = catalog!.verbs.some(({ verb }) => verb === receipt.verb);
    const omittedHand = bodyView && hand && bodyKind === 'hand-tab' && runtimes.includes(runtime!) && validVerb;
    const extraBody = !bodyView && !hand && ALL_BODY_KINDS.has(bodyKind) && bodyKind !== 'hand-tab' && validVerb;
    const verb = cell?.verb ?? (omittedHand || extraBody ? name(receipt.verb) : '');
    const id = name(hand ? receipt.childRunId : receipt.runId);
    const graph = standaloneVerbUnit(catalog!, verb)?.call.split('@')[0];
    const run = units.get(JSON.stringify([graph, id]));
    if ((!cell && !omittedHand && !extraBody) || !graph || !id || !run?.startedAt || !name(body.id)
      || (!hand && (receipt.graphId !== graph || body.id !== directoryId))) {
      rejected++;
      return;
    }
    const key = JSON.stringify([verb, bodyKind, runtime, id]);
    if (seen.has(key)) return;
    seen.add(key);

    const actual = record(receipt.actualBrain);
    const provider = name(actual.provider);
    const model = name(actual.model);
    const pair = provider && model ? { provider, model } : { provider: null, model: null };

    const captain = captainIdOf(receipt, captainFallback);
    const workKind = workKindOf(receipt, workKindFallback);
    let capEntry = captainMap.get(captain);
    if (!capEntry) {
      capEntry = { captain, workKind, bodies: [] };
      captainMap.set(captain, capEntry);
    } else if (!capEntry.workKind && workKind) {
      capEntry.workKind = workKind;
    }
    capEntry.bodies.push({
      verb,
      body: bodyKind,
      bodyId: name(body.id),
      runtime,
      brain: pair,
      runId: id,
      graphId: graph,
      startedAt: run.startedAt,
      workKind,
    });

    if (!cell) {
      if (omittedHand) outsideView++;
      return;
    }
    let brain = cell.brains.find(b => b.provider === pair.provider && b.model === pair.model);
    if (!brain) cell.brains.push(brain = { ...pair, ...empty() });
    count(brain, id, run.startedAt);
    count(cell, id, run.startedAt);
  }

  for (const parent of ledger.runs) {
    if (parent.dryRun) continue;
    for (const receipt of parent.receipts) accept(record(receipt), true, parent.runId, parent.graphId);
  }

  // Only the canonical artifact directory, never handoff copies or paths supplied by graph inputs.
  let runsDirUnreadable = 0;
  function entries(path: string, directories: boolean): string[] {
    try {
      return readdirSync(path, { withFileTypes: true })
        .filter(e => directories ? e.isDirectory() : e.isFile()).map(e => e.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        unreadable++;
        runsDirUnreadable++;
      }
      return [];
    }
  }

  const cachedArtifacts = new Map<string, CachedArtifactDir>();
  if (cached) {
    for (const entry of cached.artifactDirs) cachedArtifacts.set(`${entry.run}\0${entry.id}`, entry);
  }
  const nextArtifactDirs: CachedArtifactDir[] = [];
  const runsBaseStat = statDir(runsBase);
  if (runsBaseStat.unreadable) {
    unreadable++;
    runsDirUnreadable++;
  }

  for (const run of entries(runsBase, true)) {
    const bodies = join(runsBase, run, 'bodies');
    for (const id of entries(bodies, true)) {
      const artifacts = join(bodies, id, dirs.artifacts);
      let artStat: ReturnType<typeof statSync> | undefined;
      try {
        artStat = statSync(artifacts);
        if (!artStat.isDirectory()) continue;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          unreadable++;
          runsDirUnreadable++;
        }
        continue;
      }
      const prev = cachedArtifacts.get(`${run}\0${id}`);
      if (cached && prev && prev.ino === artStat.ino && prev.mtimeMs === artStat.mtimeMs && prev.ctimeMs === artStat.ctimeMs
        && Math.floor(artStat.mtimeMs) < Math.floor(cached.writtenAt)) {
        nextArtifactDirs.push(prev);
        unreadable += prev.unreadable;
        for (const item of prev.files) {
          if (item.file !== `verb.${item.receipt.verb}.json`) rejected++;
          else accept(item.receipt, false, run, parentGraphByRunId.get(run) ?? null, id);
        }
        continue;
      }
      const scannedFiles: { file: string; receipt: Record<string, unknown> }[] = [];
      let dirUnreadable = 0;
      for (const file of entries(artifacts, false)) {
        if (!/^verb\.[a-z][a-z0-9-]*\.json$/.test(file)) continue;
        try {
          const receipt = record(JSON.parse(readFileSync(join(artifacts, file), 'utf8')));
          scannedFiles.push({ file, receipt });
          if (file !== `verb.${receipt.verb}.json`) rejected++;
          else accept(receipt, false, run, parentGraphByRunId.get(run) ?? null, id);
        } catch {
          unreadable++;
          dirUnreadable++;
        }
      }
      nextArtifactDirs.push({
        run,
        id,
        ino: artStat.ino,
        mtimeMs: artStat.mtimeMs,
        ctimeMs: artStat.ctimeMs,
        unreadable: dirUnreadable,
        files: scannedFiles,
      });
    }
  }

  const captains = [...captainMap.values()].sort((a, b) => a.captain.localeCompare(b.captain));
  const generatedAt = new Date().toISOString();
  const result: VerbBodyMatrixResult = {
    generatedAt,
    cells,
    captains,
    unreadable,
    rejected,
    ...(bodyView ? { outsideView } : {}),
  };

  // Persist summary atomically if the directory is writable.
  try {
    mkdirSync(summaryDir, { recursive: true });
    accessSync(summaryDir, constants.W_OK);
    const gDirs = currentGraphDirs(root);
    const latestMtime = Math.max(
      gDirs?.base?.mtimeMs ?? 0,
      ...(gDirs?.dirs.map(d => d.mtimeMs) ?? [0]),
      runsBaseStat.stamp?.mtimeMs ?? 0,
      ...nextArtifactDirs.map(a => a.mtimeMs),
    );
    if (latestMtime > 0 && Math.floor(latestMtime) >= Math.floor(Date.now())) {
      // Advance Date.now() past latestMtime so same-ms writes still invalidate the persisted summary cache.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
    }
    const writtenAt = Date.now();
    const hasVolatileGraphRuns = ledger.runs.some(r => !['done', 'failed', 'budget-exceeded', 'cancelled'].includes(r.status));
    const persisted: PersistedSummary = {
      version: SUMMARY_VERSION,
      bodyView,
      catalogKey,
      writtenAt,
      graphRunsDir: gDirs?.base ?? null,
      graphDirs: gDirs?.dirs ?? [],
      hasVolatileGraphRuns,
      runsDir: runsBaseStat.stamp,
      runsDirUnreadable,
      artifactDirs: nextArtifactDirs,
      result,
    };
    const payload = JSON.stringify(persisted);
    const temp = join(summaryDir, `${randomUUID()}.tmp`);
    try {
      writeFileSync(temp, JSON.stringify({ digest: summaryDigest(payload), payload }));
      renameSync(temp, summaryFile);
    } catch {
      try { unlinkSync(temp); } catch { /* absent */ }
    }
  } catch { /* unwritable root or summary dir: return live result */ }

  return result;
}

export function renderVerbBodyMatrix({ generatedAt, cells, captains, unreadable, rejected, outsideView }: VerbBodyMatrixResult) {
  const captainRows = captains.flatMap(cap => cap.bodies.map(b => [
    cap.captain,
    b.workKind ?? cap.workKind ?? '-',
    b.verb,
    b.body,
    b.bodyId,
    b.brain.provider ? `${b.brain.provider}/${b.brain.model}` : 'unknown',
    b.runId,
  ].join('\t')));
  return [
    ...(generatedAt ? [`Summary generated at: ${generatedAt}`] : []),
    'Verb\tBody\tRuntime\tRuns\tLast run ID\tLast started at\tObserved brains (runs, last run ID, last started at)',
    ...cells.map(c => [c.verb, c.body, c.runtime ?? '-', c.runs, c.lastRunId ?? '-', c.lastStartedAt ?? '-',
      c.brains.map(b => `${b.provider ? b.provider + '/' + b.model : 'unknown'} (${b.runs}, ${b.lastRunId ?? '-'}, ${b.lastStartedAt ?? '-'})`).join(', ') || '-',
    ].join('\t')),
    '',
    'Captain\tWork\tVerb\tBody\tBody ID\tBrain\tRun ID',
    ...(captainRows.length ? captainRows : ['(none)']),
    `Unreadable records or directories: ${unreadable} · Rejected receipts: ${rejected}${outsideView === undefined ? '' : ` · Outside this view: ${outsideView}`}`,
    `Generated at: ${generatedAt}`,
  ].join('\n');
}

// HETERO-M1-LIVE-VERB-RUNS: the milestone asks for one completed run per verb on each of three bodies.
// A hand tab counts on any runtime, so its runtime cells fold into one. Shared IDs prove nothing twice.
export function m1VerbBodyView({ generatedAt, cells, unreadable, rejected }: VerbBodyMatrixResult) {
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
  return { generatedAt, cells: m1, missing, distinct, complete: !missing.length && distinct && m1.length === verbs.length * 3, unreadable, rejected };
}

export function renderM1VerbBodyView(view: ReturnType<typeof m1VerbBodyView>) {
  return [
    ...(view.generatedAt ? [`Summary generated at: ${view.generatedAt}`] : []),
    'Verb\tBody\tRuns\tLast run ID',
    ...view.cells.map(c => [c.verb, c.body, c.runs, c.lastRunId ?? 'MISSING'].join('\t')),
    `M1 ${view.complete ? 'complete' : 'incomplete'}: ${view.cells.length - view.missing.length}/${view.cells.length} cells`
      + ` · distinct IDs: ${view.distinct ? 'yes' : 'no'} · missing: ${view.missing.join(', ') || '-'}`,
    `Unreadable records or directories: ${view.unreadable} · Rejected receipts: ${view.rejected}`,
    `Generated at: ${view.generatedAt}`,
  ].join('\n');
}

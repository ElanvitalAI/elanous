/**
 * HOST-SCHEDULE-INTERNAL — `eln schedule migrate --to-triggers` (dry-run): read a host crontab and say, line by line, what
 * it becomes once the host schedule lives inside elanous (내부 문서 `HOST-SCHEDULE-INTERNAL` §4).
 *
 *   outside — stays a crontab line (only the registry tick: the safety net of the daemon beat)
 *   host    — a `scope: host` trigger (every host does it for itself, lease-agnostic)
 *   hq      — a `scope: hq` trigger (the default — runs only on the lease holder; the per-line `hq-fence` goes away)
 *   retire  — a candidate to drop (exact duplicate · a judgement in graphs/policies/host-schedule.yaml)
 *
 * Nothing is registered and the crontab is not touched. With `out`, a candidate trigger YAML per hq/host line is written
 * there for review; with `--apply` (HOST-SCHEDULE-APPLY) the YAMLs go straight to their folders — the repo share to
 * the ops trigger folder too (policy folders · never committed: the YAMLs copy a real crontab), the ops share to {seatState}/OPS/triggers — host-neutral ({home} · {runtimeRoot}).
 * Registering them and commenting the crontab lines out is the operating runbook's job, not this tool's.
 *
 * 세 얼굴: 관측 = the table (line · cron · bucket · reason · folder · graph id) ⊕ one `loops.host-schedule` log line /
 *          판단 근거 = graphs/policies/host-schedule.yaml / 수복과 인계 = none — the OP reviews the table; the move itself is
 *          the next operating step (register candidates → crontab down to one line).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type { Database } from 'bun:sqlite';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { debug } from '../debug/log.js';
import { readTriggerDecl, registerTrigger, triggerDeclSha, triggerScope, type TriggerRow } from './trigger-registry.js';

export type HostScheduleBucket = 'outside' | 'host' | 'hq' | 'retire';
interface Rule { id: string; tokens: string[]; reason: string }
/** The candidate graph shape (graphs/policies/host-schedule.yaml candidate_graph) — the entry node gets the payload. */
export interface CandidateGraph {
  supervisors: unknown[]; entry_node: string; terminal_nodes: string[];
  nodes: Array<Record<string, unknown> & { node_id: string }>; edges: unknown[];
}
export interface HostSchedulePolicy {
  outside: Rule[]; host: Rule[]; retire: Rule[];
  folders: { repo: string; ops: string; opsTokens: string[] };
  /** HOST-SCHEDULE-RUN-RECIPE: what every moved line's run node gets (timeout) and the trigger's goal deadline. */
  run: { timeoutSec: number; goalDeadlineMin: number; maxAttempts: number };
  candidate: CandidateGraph;
}

export const hostSchedulePolicyPath = (root = resolve(import.meta.dir, '../..')): string => join(root, 'graphs', 'policies', 'host-schedule.yaml');

/** Pure: the pack text → policy. Throws on a malformed pack (no silent default). */
export function parseHostSchedulePolicy(text: string): HostSchedulePolicy {
  const y = (parseYaml(text) ?? {}) as Record<string, unknown>;
  if (y.version !== 1) throw new Error('host-schedule policy: version must be 1');
  const rules = (key: string): Rule[] => {
    const list = y[key];
    if (!Array.isArray(list)) throw new Error(`host-schedule policy: ${key} must be a list`);
    return list.map((r, i) => {
      const o = (r ?? {}) as Record<string, unknown>;
      if (typeof o.id !== 'string' || !o.id || typeof o.reason !== 'string' || !Array.isArray(o.tokens) || !o.tokens.length
        || !o.tokens.every(t => typeof t === 'string' && t.trim())) throw new Error(`host-schedule policy: ${key}[${i}] needs id · reason · tokens`);
      return { id: o.id, reason: o.reason, tokens: (o.tokens as string[]).map(t => t.trim().toLowerCase()) };
    });
  };
  const f = (y.folders ?? {}) as Record<string, unknown>;
  if (typeof f.repo !== 'string' || typeof f.ops !== 'string' || !Array.isArray(f.ops_tokens)) throw new Error('host-schedule policy: folders needs repo · ops · ops_tokens');
  const r = (y.run ?? {}) as Record<string, unknown>;
  const pos = (k: string): number => {
    const v = r[k];
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) throw new Error(`host-schedule policy: run.${k} must be a positive integer`);
    return v;
  };
  const run = { timeoutSec: pos('timeout_sec'), goalDeadlineMin: pos('goal_deadline_min'), maxAttempts: pos('max_attempts') };
  if (run.goalDeadlineMin * 60 <= run.timeoutSec) throw new Error('host-schedule policy: run.goal_deadline_min must outlast run.timeout_sec (the in-flight hold is 2 × the deadline)');
  const c = (y.candidate_graph ?? {}) as Record<string, unknown>;
  const nodes = Array.isArray(c.nodes) ? c.nodes as Array<Record<string, unknown>> : [];
  if (typeof c.entry_node !== 'string' || !Array.isArray(c.terminal_nodes) || !Array.isArray(c.supervisors) || !Array.isArray(c.edges)
    || !nodes.every(n => typeof n?.node_id === 'string') || !nodes.some(n => n.node_id === c.entry_node)) {
    throw new Error('host-schedule policy: candidate_graph needs supervisors · entry_node (one of nodes) · terminal_nodes · nodes · edges');
  }
  return { outside: rules('outside'), host: rules('host'), retire: rules('retire'),
    folders: { repo: f.repo, ops: f.ops, opsTokens: (f.ops_tokens as unknown[]).map(t => String(t).toLowerCase()) }, run,
    candidate: { supervisors: c.supervisors, entry_node: c.entry_node, terminal_nodes: (c.terminal_nodes as unknown[]).map(String),
      nodes: nodes as CandidateGraph['nodes'], edges: c.edges } };
}

export function loadHostSchedulePolicy(root?: string): HostSchedulePolicy {
  return parseHostSchedulePolicy(readFileSync(hostSchedulePolicyPath(root), 'utf8'));
}

export interface HostScheduleRow {
  line: number;
  cron: string;
  timeZone?: string;
  bucket: HostScheduleBucket;
  rule: string;
  reason: string;
  /** The fence role the line carried today (`hq-fence <role>` / `hq fence --role <role>`), if any. */
  fenceRole?: string;
  payload: string;
  folder: 'repo' | 'ops' | null;
  graphId: string | null;
}

export interface HostScheduleReport {
  rows: HostScheduleRow[];
  summary: Record<HostScheduleBucket, number> & { lines: number; repo: number; ops: number };
}

/** Read one single-quoted shell word starting at `i` (handles the `'"'"'` escape). Returns the text and the index after it. */
function singleQuoted(text: string, i: number): { value: string; end: number } | null {
  if (text[i] !== "'") return null;
  let out = ''; let j = i + 1;
  for (;;) {
    const close = text.indexOf("'", j);
    if (close < 0) return null;
    out += text.slice(j, close);
    if (text.startsWith(`'"'"'`, close)) { out += "'"; j = close + 5; continue; }
    return { value: out, end: close + 1 };
  }
}

/** Pure: strip today's per-line fence → { payload, fenceRole }. The payload is what the trigger would run. */
export function unwrapFence(command: string): { payload: string; fenceRole?: string } {
  const wrapper = /(?:^|\s)(?:\S*\/)?hq-fence\s+([\w-]+)\s+(?='|")/u.exec(command);
  if (wrapper) {
    const start = wrapper.index + wrapper[0].length;
    const q = singleQuoted(command, start);
    if (q) {
      const prefix = command.slice(0, wrapper.index).trim();
      const rest = command.slice(q.end).trim();
      return { payload: [prefix, q.value, rest].filter(Boolean).join(' '), fenceRole: wrapper[1]! };
    }
  }
  const cli = /(?:^|\s)(?:\S*\/)?(?:eln|elanous|elanous\.mjs)\s+hq\s+fence\s+--role\s+([\w-]+)\s+--\s+/u.exec(command);
  if (cli) {
    let payload = command.slice(cli.index + cli[0].length).trim();
    const sh = /^(?:\S*\/)?(?:sh|bash|zsh)\s+-c\s+/u.exec(payload);
    if (sh) { const q = singleQuoted(payload, sh[0].length); if (q) payload = [q.value, payload.slice(q.end).trim()].filter(Boolean).join(' '); }
    return { payload, fenceRole: cli[1]! };
  }
  return { payload: command };
}

const SKIP_SCRIPTS = new Set(['cron-run.ts', 'elanous.mjs']);
/** Pure: a stable, readable graph id for a payload (`cron-<what>-<hash4>`). */
export function candidateGraphId(payload: string, raw: string): string {
  const words = payload.replace(/^cd\s+\S+\s*&&\s*/u, '').split(/\s+/u).filter(w => !/^[A-Z_][A-Z0-9_]*=/u.test(w));
  let label = '';
  for (let i = 0; i < words.length; i++) {
    const base = words[i]!.split('/').pop() ?? '';
    const script = /^([\w.-]+)\.(?:sh|py|ts|mjs)$/u.exec(base);
    if (!script || SKIP_SCRIPTS.has(base)) continue;
    const next = words[i + 1] ?? '';
    label = `${script[1]}${next && !next.startsWith('-') && !/[>&|/'"]/u.test(next) && next.length <= 16 ? `-${next}` : ''}`;
  }
  if (!label) {
    const at = words.findIndex(w => /(?:^|\/)(?:elanous\.mjs|eln|elanous)$/u.test(w));
    if (at >= 0) {
      const sub: string[] = [];
      for (let i = at + 1; i < words.length && sub.length < 3; i++) {
        const w = words[i]!;
        if (w === '--config-dir' || w === '--state-root') { i++; continue; }
        if (w.startsWith('-') || /[>&|/'"]/u.test(w)) break;
        sub.push(w);
      }
      label = sub.join('-');
    }
  }
  const slug = (label || 'job').toLowerCase().replace(/[^a-z0-9-]+/gu, '-').replace(/-+/gu, '-').replace(/^-|-$/gu, '').slice(0, 36) || 'job';
  return `cron-${slug}-${createHash('sha256').update(raw).digest('hex').slice(0, 4)}`;
}

const CRON_FIELD = /^[\d*,\-/]+$/u;

/** Pure: classify a crontab text. `registeredIds` = graph ids already in the trigger registry (their crontab copy retires). */
/**
 * Pure: make a crontab line host-neutral — the installed package path becomes `{runtimeRoot}` (the package that runs the
 * graph) and the home directory `{home}`; host-schedule-run expands both on whichever host holds the trigger.
 */
export function neutralizeLine(line: string, home: string): string {
  const h = home.replace(/\/+$/u, '');
  if (!h || h === '/') return line;
  return line.replaceAll(`${h}/.local/share/elanous/current/node_modules/elanous`, '{runtimeRoot}').replaceAll(`${h}/`, '{home}/')
    .replace(new RegExp(`${h.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?=[\\s'";&|)]|$)`, 'gu'), '{home}');
}

export function classifyCrontab(text: string, policy: HostSchedulePolicy, opts: { registeredIds?: ReadonlySet<string>; home?: string } = {}): HostScheduleReport {
  const rows: HostScheduleRow[] = [];
  const seen = new Set<string>();
  let timeZone: string | undefined;
  text.split(/\r?\n/u).forEach((rawLine, index) => {
    const line = opts.home ? neutralizeLine(rawLine.trim(), opts.home) : rawLine.trim();
    if (!line || line.startsWith('#')) return;
    const env = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/u.exec(line);
    if (env) { if (env[1] === 'CRON_TZ' || env[1] === 'TZ') timeZone = env[2]!.replace(/^['"]|['"]$/gu, '') || undefined; return; }
    const parts = line.split(/\s+/u);
    if (parts.length < 6 || !parts.slice(0, 5).every(p => CRON_FIELD.test(p))) return;
    const cron = parts.slice(0, 5).join(' ');
    const command = parts.slice(5).join(' ');
    const { payload, fenceRole } = unwrapFence(command);
    const hay = `${payload} ${command}`.toLowerCase();
    const match = (rules: Rule[]) => rules.find(r => r.tokens.some(t => hay.includes(t)));
    const dupKey = `${cron}\u0000${payload}`;
    const loopId = /\bloop\s+cron\s+([\w.-]+)/u.exec(payload)?.[1];
    let bucket: HostScheduleBucket; let rule: string; let reason: string;
    const out = match(policy.outside); const host = match(policy.host); const retire = match(policy.retire);
    if (out) { bucket = 'outside'; rule = out.id; reason = out.reason; }
    else if (seen.has(dupKey)) { bucket = 'retire'; rule = 'duplicate'; reason = 'the same cron and payload already appear above'; }
    else if (loopId && opts.registeredIds?.has(loopId)) { bucket = 'retire'; rule = 'registered'; reason = `graph ${loopId} is already a registry trigger`; }
    else if (host) { bucket = 'host'; rule = host.id; reason = host.reason; }
    else if (retire) { bucket = 'retire'; rule = retire.id; reason = retire.reason; }
    else { bucket = 'hq'; rule = 'default'; reason = fenceRole ? `fenced today (${fenceRole}) — HQ share, fenced once by the tick` : 'HQ share (default scope)'; }
    seen.add(dupKey);
    const movable = bucket === 'hq' || bucket === 'host';
    const folder = movable ? (policy.folders.opsTokens.some(t => hay.includes(t)) ? 'ops' : 'repo') : null;
    rows.push({ line: index + 1, cron, ...(timeZone ? { timeZone } : {}), bucket, rule, reason, ...(fenceRole ? { fenceRole } : {}), payload,
      folder, graphId: movable ? candidateGraphId(payload, line) : null });
  });
  const count = (b: HostScheduleBucket) => rows.filter(r => r.bucket === b).length;
  return { rows, summary: { lines: rows.length, outside: count('outside'), host: count('host'), hq: count('hq'), retire: count('retire'),
    repo: rows.filter(r => r.folder === 'repo').length, ops: rows.filter(r => r.folder === 'ops').length } };
}

/** Pure: the trigger YAML for one movable row — the policy's candidate graph (one `run` node · recipe `cmd:host-schedule-run`) around the payload. */
export function candidateTriggerYaml(row: HostScheduleRow, policy: HostSchedulePolicy = loadHostSchedulePolicy()): string {
  const run = policy.run;
  if (!row.graphId || (row.bucket !== 'hq' && row.bucket !== 'host')) throw new Error(`line ${row.line} is not a trigger candidate (${row.bucket})`);
  const stamp = `{stateRoot}/loops/host-schedule/${row.graphId}.stamp`;
  const tpl = policy.candidate;
  const doc = {
    graph_id: row.graphId,
    version: 1,
    supervisors: tpl.supervisors,
    loop: {
      title: `host schedule: ${row.graphId}`,
      managed_by: 'trigger-registry',
      // OP-SENDERS-REROUTE (12-09): a moved crontab line is run-supervised by the guardian (candidate supervisors) — its
      // graph-outcome alarms page the guardian, not OP's box
      owner: 'GUARDIAN',
      description: `Moved from crontab line ${row.line} (HOST-SCHEDULE-INTERNAL · ${row.rule}: ${row.reason}).`,
      scope: row.bucket,
      trigger: { cron: row.cron, ...(row.timeZone ? { time_zone: row.timeZone } : {}) },
      goal: { kind: 'file-mtime', path: stamp },
      failure: { goal_deadline_min: run.goalDeadlineMin, max_attempts: run.maxAttempts },
    },
    entry_node: tpl.entry_node,
    terminal_nodes: tpl.terminal_nodes,
    nodes: tpl.nodes.map(n => n.node_id === tpl.entry_node
      ? { ...n, input: { command: row.payload, timeout_sec: run.timeoutSec, stamp, log: `{stateRoot}/loops/host-schedule/${row.graphId}.log` } } : n),
    // the edge map lives in graphs/policies/host-schedule.yaml candidate_graph (fail and error both route to failed)
    edges: tpl.edges,
  };
  return `# HOST-SCHEDULE-APPLY — generated by \`eln schedule migrate --to-triggers\` from crontab line ${row.line}. Regenerate, do not hand-edit.\n${stringifyYaml(doc)}`;
}

/** The recipes.yaml that sits beside every folder of moved triggers (the runner reads recipes from the graph's own folder). */
export const HOST_SCHEDULE_RECIPES_YAML = `# HOST-SCHEDULE-RUN-RECIPE — the one recipe of moved crontab lines (src/loops/host-schedule-run.ts). Generated; the same
# text sits beside every folder the moved triggers are written to (the ops trigger folder {seatState}/OPS/triggers).
host-schedule-run:
  command: 'bun "$ELANOUS_RUNTIME_ROOT/src/loops/host-schedule-run.ts"'
  dry_run_command: 'bun "$ELANOUS_RUNTIME_ROOT/src/loops/host-schedule-run.ts" --dry-run'
  timeout_ms: 7500000 # Outer cap only: the node stops its own command at input.timeout_sec (policy run.timeout_sec · 3600 s) + 5 s grace.
`;

/**
 * Entry: classify, and write the trigger YAMLs. `out` = review copy (`<out>/repo` · `<out>/ops`); `dirs` = HOST-SCHEDULE-APPLY —
 * the repo share into `dirs.repo` and the ops share into `dirs.ops` (the policy points both at {seatState}/OPS/triggers: the
 * YAMLs copy a real crontab and are never committed). Each folder also gets the recipes.yaml its graphs read.
 */
export function migrateCrontabToTriggers(o: { crontab: string; policy?: HostSchedulePolicy; registeredIds?: ReadonlySet<string>; out?: string;
  dirs?: { repo: string; ops: string }; home?: string }): HostScheduleReport & { written: string[] } {
  const policy = o.policy ?? loadHostSchedulePolicy();
  const report = classifyCrontab(o.crontab, policy, { ...(o.registeredIds ? { registeredIds: o.registeredIds } : {}), ...(o.home ? { home: o.home } : {}) });
  const written: string[] = [];
  const target = (folder: 'repo' | 'ops'): string | null => o.dirs ? o.dirs[folder] : o.out ? join(o.out, folder) : null;
  const touched = new Set<string>();
  for (const row of report.rows) {
    if (!row.graphId) continue;
    const dir = target(row.folder ?? 'repo');
    if (!dir) continue;
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${row.graphId}.yaml`);
    writeFileSync(file, candidateTriggerYaml(row, policy));
    written.push(file); touched.add(dir);
  }
  for (const dir of touched) writeFileSync(join(dir, 'recipes.yaml'), HOST_SCHEDULE_RECIPES_YAML);
  try { debug.log('loops.host-schedule', o.dirs ? 'migrate-apply' : 'migrate-dry-run', { ...report.summary, written: written.length }); } catch { /* observation is fail-soft */ }
  return { ...report, written };
}

export interface HostScheduleReconcileUpdate {
  graphId: string;
  file: string;
  fromScope: 'hq' | 'host';
  toScope: 'hq' | 'host';
  row: TriggerRow;
  supervisor?: string;
}

export interface HostScheduleReconcileRefusal {
  file: string;
  graphId: string;
  declaredSha: string | null;
  registrySha: string | null;
  refused: string;
}

/**
 * Re-evaluate already-registered host-schedule triggers against `graphs/policies/host-schedule.yaml`.
 * When policy changes move a trigger between `scope: host` and `scope: hq`, updates the trigger YAML's `loop.scope`
 * if stale and re-registers with `update: true` so the registry row reflects the new scope.
 */
export function reconcileHostScheduleTriggers(
  db: Database,
  rows: readonly TriggerRow[],
  opts: { root: string; now?: Date },
): { updated: HostScheduleReconcileUpdate[]; refused: HostScheduleReconcileRefusal[] } {
  const hostScheduleRows = rows.filter(
    r => r.stage !== 'retired'
      && r.supervisor === 'guardian'
      && r.goal.kind === 'file-mtime'
      && r.goal.path === `{stateRoot}/loops/host-schedule/${r.graphId}.stamp`,
  );
  if (!hostScheduleRows.length) return { updated: [], refused: [] };

  const policy = loadHostSchedulePolicy(opts.root);
  const updated: HostScheduleReconcileUpdate[] = [];
  const refused: HostScheduleReconcileRefusal[] = [];

  for (const row of hostScheduleRows) {
    const filePath = isAbsolute(row.file) ? row.file : resolve(opts.root, row.file);
    try {
      const rawText = readFileSync(filePath, 'utf8');
      const doc = parseYaml(rawText) as Record<string, unknown> | null;
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
        throw new Error(`damaged host-schedule trigger YAML: ${row.file}`);
      }
      const entryId = typeof doc.entry_node === 'string' ? doc.entry_node : 'run';
      const nodes = Array.isArray(doc.nodes) ? doc.nodes as Array<Record<string, unknown>> : [];
      const entry = nodes.find(n => n?.node_id === entryId);
      const recipe = typeof entry?.recipe === 'string' ? entry.recipe : '';
      if (recipe !== 'cmd:host-schedule-run' && !row.graphId.startsWith('cron-')) continue;
      const input = (entry?.input ?? {}) as Record<string, unknown>;
      const command = typeof input.command === 'string' ? input.command : '';
      if (!command.trim()) {
        throw new Error(`host-schedule trigger ${row.graphId} is missing entry node command`);
      }

      const hay = command.toLowerCase();
      const expectedScope: 'host' | 'hq' = policy.host.some(r => r.tokens.some(t => hay.includes(t))) ? 'host' : 'hq';

      const loop = (doc.loop ?? {}) as Record<string, unknown>;
      if (!loop || typeof loop !== 'object' || Array.isArray(loop)) {
        throw new Error(`host-schedule trigger ${row.graphId} is missing loop block`);
      }
      const yamlScope = loop.scope === 'host' ? 'host' : 'hq';
      if (yamlScope !== expectedScope) {
        const header = rawText.startsWith('#') ? `${rawText.split(/\r?\n/u, 1)[0]}\n` : '';
        const nextDoc = { ...doc, loop: { ...loop, scope: expectedScope } };
        writeFileSync(filePath, `${header}${stringifyYaml(nextDoc)}`);
      }

      const decl = readTriggerDecl(filePath, opts.root);
      const declaredSha = triggerDeclSha(decl);
      if (declaredSha !== row.declSha) {
        const res = registerTrigger(db, decl, {
          update: true,
          packageRoot: opts.root,
          ...(opts.now ? { now: opts.now } : {}),
        });
        updated.push({
          graphId: row.graphId,
          file: row.file,
          fromScope: triggerScope(row),
          toScope: triggerScope(res.row),
          row: res.row,
          ...(decl.supervisor ? { supervisor: decl.supervisor } : {}),
        });
      }
    } catch (error) {
      refused.push({
        file: row.file,
        graphId: row.graphId,
        declaredSha: null,
        registrySha: row.declSha,
        refused: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { updated, refused };
}

// RTCU-DESKTOP-SCENARIO-SUITE (0.4.23 · P1) — the ten first-class desktop flows × every declared OS, run for every release
// candidate, folded into ONE gate table.
//
// S: real-machine checks (win-scenario-runner · fanout) drive one scene at a time; the desktop's first-class flows (first run ·
//    login · chat turn · right browser · Atelier 3D card · auto update A→B · WSL add/return · two-level menu) had no fixed list that
//    ran on Windows AND macOS per cut, so a release gate read hand-run receipts side by side.
// C: a flow that fails must not hide the others, an absent test host must never read as a pass, a login must never put a credential on
//    screen, and a menu item that exists on one OS only must be judged against that OS's own expectation.
// Q: how does one cut sha become 16 per-flow receipts and one table the release gate can read?
// A: graphs/policies/desktop-scenarios/suite.yaml declares flows per OS (UIA / AX selectors · model 0). `runDesktopScenarioSuite` replays
//    each (OS × flow) through the `Screen` port (a recording in the test universe; the real hosts in production), every flow isolated
//    from the others, and appends one receipt row per flow plus one gate-table row to an append-only ledger (a re-run of the same cut
//    adds new rows — it never overwrites). The caller maps host tags to the hosts that are up; a tag with no host = `missing`.
//
// 세 얼굴 — 관측: ledger `desktop-scenario-receipts.jsonl` (flow-receipt ⊕ gate-table rows) · 판단 근거: verdict = pass only when all
//   rows pass (fail > needs-human > missing) ⊕ the last frame hash of a failed flow · 수복과 인계: needs-human names the flow whose
//   vault injection failed; missing names the OS whose host was absent. No secret, user name or host name is ever written.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { elanousStateDir } from '../instance/cli-bin.js';

const SUITE_FILE = resolve(import.meta.dir, '../../graphs/policies/desktop-scenarios/suite.yaml');
const REPO_ROOT = resolve(import.meta.dir, '../..');
export const DESKTOP_SCENARIO_LEDGER = 'desktop-scenario-receipts.jsonl';
export const FLOW_IDS = ['first-run', 'first-run-korean-name', 'press-icon-while-open', 'login', 'chat-turn', 'right-browser', 'atelier-3d-card', 'auto-update', 'wsl', 'menu-two-level'] as const;

const ACTIONS = ['launch', 'wait', 'click', 'expect', 'absent', 'menu', 'vault_login'] as const;
const FORBIDDEN_KEYS = ['text', 'password', 'username', 'secret', 'token', 'user'];

export type FlowResult = 'pass' | 'fail' | 'missing' | 'needs-human';
export type SuiteStep = { id: string; do: (typeof ACTIONS)[number]; selector?: string; accountRef?: string; present?: string[]; absent?: string[] };
export type SuiteFlow = { id: string; title: string; credential?: 'vault'; steps: Record<string, SuiteStep[]> };
export type Suite = { timeoutMs: number; os: string[]; backends: Record<string, string>; hosts: Record<string, string>; menuFile: string; flows: SuiteFlow[] };

const rec = (v: unknown, where: string): Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw Error(`desktop-scenarios: ${where} must be a mapping`);
  return v as Record<string, unknown>;
};
const str = (v: unknown, where: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw Error(`desktop-scenarios: ${where} must be a non-empty string`);
  return v;
};
const strList = (v: unknown, where: string): string[] => {
  if (!Array.isArray(v)) throw Error(`desktop-scenarios: ${where} must be a list`);
  return v.map((x, i) => str(x, `${where}[${i}]`));
};

/** Pure: raw YAML document → a checked suite. Anything off the declaration rules throws with the field path. */
export function parseSuite(raw: unknown): Suite {
  const root = rec(raw, 'the file');
  if (root.schema !== 1) throw Error('desktop-scenarios: schema must be 1');
  const os = strList(root.os, 'os');
  if (os.length !== 2 || new Set(os).size !== os.length) throw Error('desktop-scenarios: os must list distinct ids');
  const backends = rec(root.backends, 'backends');
  const hosts = rec(root.hosts, 'hosts');
  for (const o of os) { str(backends[o], `backends.${o}`); str(hosts[o], `hosts.${o}`); }
  if (new Set(os.map(o => hosts[o])).size !== os.length || new Set(os.map(o => backends[o])).size !== os.length)
    throw Error('desktop-scenarios: distinct host tags and backends required');
  if (!Array.isArray(root.flows) || !root.flows.length) throw Error('desktop-scenarios: flows must be a non-empty list');
  const seen = new Set<string>();
  const flows = root.flows.map((rawFlow, fi): SuiteFlow => {
    const where = `flows[${fi}]`;
    const f = rec(rawFlow, where);
    const id = str(f.id, `${where}.id`);
    if (seen.has(id)) throw Error(`desktop-scenarios: duplicate flow id ${id}`);
    seen.add(id);
    if (f.credential !== undefined && f.credential !== 'vault') throw Error(`desktop-scenarios: ${where}.credential may only be «vault»`);
    const steps: Record<string, SuiteStep[]> = {};
    for (const o of os) {
      const list = f[o];
      if (!Array.isArray(list) || !list.length) throw Error(`desktop-scenarios: ${where}.${o} must be a non-empty step list`);
      const ids = new Set<string>();
      steps[o] = list.map((rawStep, si): SuiteStep => {
        const sw = `${where}.${o}[${si}]`;
        const s = rec(rawStep, sw);
        for (const key of Object.keys(s)) if (FORBIDDEN_KEYS.includes(key.toLowerCase())) throw Error(`desktop-scenarios: ${sw}.${key} is refused — credentials go through the vault only`);
        const sid = str(s.id, `${sw}.id`);
        if (ids.has(sid)) throw Error(`desktop-scenarios: ${sw}.id ${sid} repeats in this flow`);
        ids.add(sid);
        const action = str(s.do, `${sw}.do`) as SuiteStep['do'];
        if (!ACTIONS.includes(action)) throw Error(`desktop-scenarios: ${sw}.do «${action}» is not one of ${ACTIONS.join(' · ')}`);
        if (action === 'vault_login' && f.credential !== 'vault') throw Error(`desktop-scenarios: ${sw} uses vault_login — the flow must say credential: vault`);
        if (action === 'menu') return { id: sid, do: action, present: strList(s.present ?? [], `${sw}.present`), absent: strList(s.absent ?? [], `${sw}.absent`) };
        if (action === 'vault_login') return { id: sid, do: action, accountRef: str(s.account_ref, `${sw}.account_ref`) };
        return { id: sid, do: action, selector: str(s.selector, `${sw}.selector`) };
      });
    }
    for (const o of os) {
      const injections = steps[o]!.filter(s => s.do === 'vault_login');
      if (injections.length !== (id === 'login' ? 1 : 0)) throw Error('desktop-scenarios: only login must inject once');
      if (id === 'menu-two-level' && !steps[o]!.some(s => s.do === 'menu' && s.present?.length))
        throw Error('desktop-scenarios: missing menu expectations');
    }
    return { id, title: str(f.title, `${where}.title`), ...(f.credential === 'vault' ? { credential: 'vault' as const } : {}), steps };
  });
  if (seen.size !== FLOW_IDS.length || FLOW_IDS.some(id => !seen.has(id))) throw Error('desktop-scenarios: incomplete flow set');
  if (!Number.isSafeInteger(root.step_timeout_ms)) throw Error('desktop-scenarios: invalid timeout');
  const timeoutMs = Math.max(1000, Math.min(60000, Number(root.step_timeout_ms)));
  return { timeoutMs, os, backends: Object.fromEntries(os.map(o => [o, String(backends[o])])), hosts: Object.fromEntries(os.map(o => [o, String(hosts[o])])), menuFile: str(root.menu_file, 'menu_file'), flows };
}

export const loadSuite = (file = SUITE_FILE): Suite => parseSuite(parse(readFileSync(file, 'utf8')));

type MenuDoc = { menus?: Array<{ label?: string; items?: Array<Record<string, unknown>> }> };

/** Pure: the labelled entries a menu declaration shows on `os` («Menu > Item» · «Menu > Submenu» · «Menu > Submenu > Item»).
 *  An action item with `platforms:` shows only there; a submenu with no visible child is hidden. */
export function menuEntriesFor(os: string, doc: unknown): string[] {
  const shows = (item: Record<string, unknown>) => !Array.isArray(item.platforms) || item.platforms.includes(os);
  const out: string[] = [];
  for (const menu of (doc as MenuDoc).menus ?? []) {
    if (!menu.label) continue;
    for (const item of menu.items ?? []) {
      if (!shows(item)) continue;
      if (Array.isArray(item.items)) {
        const kids = (item.items as Array<Record<string, unknown>>).filter(k => shows(k) && typeof k.label === 'string');
        if (!kids.length || typeof item.label !== 'string') continue;
        out.push(`${menu.label} > ${item.label}`, ...kids.map(k => `${menu.label} > ${item.label} > ${k.label}`));
      } else if (typeof item.action === 'string' && typeof item.label === 'string' && shows(item)) out.push(`${menu.label} > ${item.label}`);
    }
  }
  return out;
}

/** The screen boundary: one declared step → result and frame. Menu steps must return
 *  the complete visible labelled paths in `menuEntries` or `menu` (Menu > Submenu > Item),
 *  not policy-derived expectations. Missing observations are missing evidence. */
export interface Screen { play(os: string, flow: string, step: SuiteStep): Promise<{ ok: boolean; frame: string; menuEntries?: string[]; menu?: string[] } | undefined> }
/** The vault boundary: sign the test account in by reference — the credential never crosses into the scenario. */
export interface Vault { inject(accountRef: string, os: string): Promise<boolean> }

export type FlowReceipt = { kind: 'flow-receipt'; runId: number; seq: number; cut: string; slot: number; flow: string; os: string; backend: string; result: FlowResult;
  steps: string; failedStep?: string; lastFrameHash?: string; reason?: string; at: string };
export type GateRow = { slot: number; flow: string; os: string; result: FlowResult; failedStep?: string; lastFrameHash?: string };
export type GateTable = { kind: 'gate-table'; runId: number; seq: number; cut: string; verdict: FlowResult; counts: Record<FlowResult, number>; rows: GateRow[]; at: string };

type Machine = { screen: Screen; vault: Vault; online?: () => boolean };
type Targets = Record<string, Array<Machine | undefined>>;
export type SuiteDeps = ({ targets: Targets } | (Machine & {
  hosts: Readonly<Record<string, string | undefined>>;
})) & {
  cut: string;
  /** Ledger directory (default: <state dir>/desktop-scenario-suite). */
  dir?: string;
  suite?: Suite;
  /** Menu declaration (default: the file the suite names). */
  menuDoc?: unknown;
  now?: () => Date;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
export const defaultSuiteDir = () => join(elanousStateDir(), 'desktop-scenario-suite');

export function readLedger(dir: string): Array<FlowReceipt | GateTable> {
  const file = join(dir, DESKTOP_SCENARIO_LEDGER);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as FlowReceipt | GateTable);
}

/** Fold flow results into the table verdict: all pass → pass; else fail > needs-human > missing. */
export function foldVerdict(results: readonly FlowResult[]): FlowResult {
  if (results.length && results.every(r => r === 'pass')) return 'pass';
  for (const r of ['fail', 'needs-human', 'missing'] as const) if (results.includes(r)) return r;
  return 'missing';
}

type FlowOutcome = { result: FlowResult; done: number; failedStep?: string; lastFrame?: string; reason?: string };

async function runFlow(flow: SuiteFlow, os: string, deps: Machine, menu: string[]): Promise<FlowOutcome> {
  const steps = flow.steps[os]!;
  let lastFrame: string | undefined;
  let done = 0;
  for (const step of steps) {
    try {
      if (step.do === 'vault_login') {
        if (!(await deps.vault.inject(step.accountRef!, os))) return { result: 'needs-human', done, failedStep: step.id, reason: 'vault injection failed', ...(lastFrame !== undefined ? { lastFrame } : {}) };
        // Keep the preceding screen frame. A vault reference is not a frame.
      } else if (step.do === 'menu') {
        const out = await deps.screen.play(os, flow.id, step);
        const observed = out?.menuEntries ?? out?.menu;
        if (!out || !Array.isArray(observed) || !observed.every(e => typeof e === 'string'))
          return { result: 'missing', done, failedStep: step.id, reason: 'no observed menu', ...(lastFrame !== undefined ? { lastFrame } : {}) };
        lastFrame = out.frame;
        const missing = [...new Set([...menu, ...(step.present ?? [])])].filter(e => !observed.includes(e));
        const extra = observed.filter(e => !menu.includes(e) || (step.absent ?? []).includes(e));
        if (!out.ok || missing.length || extra.length) {
          return { result: 'fail', done, failedStep: step.id, lastFrame,
            reason: 'observed menu differs from OS expectations' };
        }
      } else {
        const out = await deps.screen.play(os, flow.id, step);
        if (!out) return { result: 'missing', done, failedStep: step.id, reason: 'no recording or driver for this step', ...(lastFrame !== undefined ? { lastFrame } : {}) };
        lastFrame = out.frame;
        if (!out.ok) return { result: 'fail', done, failedStep: step.id, lastFrame, reason: `step ${step.id} did not hold` };
      }
      done++;
    } catch {
      const login = step.do === 'vault_login';
      return { result: login ? 'needs-human' : 'fail', done, failedStep: step.id,
        reason: login ? 'vault injection failed' : 'screen driver failed', ...(lastFrame !== undefined ? { lastFrame } : {}) };
    }
  }
  return { result: 'pass', done, ...(lastFrame !== undefined ? { lastFrame } : {}) };
}

/** One release candidate: every (OS × flow) → one receipt row each ⊕ one gate-table row, appended to the ledger.
 *  A flow's failure never stops the others · an OS without a host is `missing` (never a pass) · same cut again = new rows. */
export async function runDesktopScenarioSuite(deps: SuiteDeps): Promise<{ runId: number; receipts: FlowReceipt[]; table: GateTable }> {
  if (!/^[0-9a-f]{7,40}$/.test(deps.cut)) throw Error(`desktop-scenarios: cut must be a git sha (got «${deps.cut}»)`);
  const dir = resolve(deps.dir ?? defaultSuiteDir());
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, '.suite-lock');
  // A directory creation is atomic across processes. Never steal a lock: an
  // abandoned lock requires operator inspection rather than risking duplicate IDs.
  const deadline = Date.now() + 10 * 60_000;
  for (;;) {
    try { mkdirSync(lock); break; } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== 'EEXIST') throw e;
      if (Date.now() >= deadline) throw Error('desktop-scenarios: ledger lock timed out; inspect for an abandoned run');
      // back off briefly while another process holds .suite-lock before retrying mkdirSync
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  try { return await runLocked(deps, dir); } finally { rmdirSync(lock); }
}

async function runLocked(deps: SuiteDeps, dir: string): Promise<{ runId: number; receipts: FlowReceipt[]; table: GateTable }> {
  const suite = deps.suite ?? loadSuite();
  const menuDoc = deps.menuDoc ?? parse(readFileSync(resolve(REPO_ROOT, suite.menuFile), 'utf8'));
  const at = (deps.now?.() ?? new Date()).toISOString();
  // Serialize jobs even when different targets alias the same physical screen.
  const jobs = suite.os.flatMap(os => {
    const targets = 'targets' in deps ? deps.targets[os] ?? [] : deps.hosts[os] ? [deps] : [];
    return (targets.length ? targets : [undefined]).map((target, i) => ({ os, target, slot: i + 1 }));
  });
  const batches = [];
  for (const { os, target, slot } of jobs) {
    const rows = [];
    const menu = menuEntriesFor(os, menuDoc);
    for (const flow of suite.flows) {
      const outcome: FlowOutcome = target && target.online?.() !== false
        ? await runFlow(flow, os, target, menu)
        : { result: 'missing', done: 0, reason: 'no online test host' };
      rows.push({ os, slot, flow, outcome });
    }
    batches.push(rows);
  }
  const prior = readLedger(dir);
  const runId = prior.reduce((n, r) => r.cut === deps.cut ? Math.max(n, r.runId) : n, 0) + 1;
  let seq = prior.length;
  const receipts = batches.flat().map(({ os, slot, flow, outcome: o }): FlowReceipt => {
    return { kind: 'flow-receipt', slot, runId, seq: ++seq, cut: deps.cut, flow: flow.id, os, backend: suite.backends[os]!, result: o.result,
      steps: `${o.done}/${flow.steps[os]!.length}`, ...(o.failedStep ? { failedStep: o.failedStep } : {}),
      ...(o.result !== 'pass' && o.lastFrame !== undefined ? { lastFrameHash: sha(o.lastFrame) } : {}), ...(o.reason ? { reason: o.reason } : {}), at };
  });
  const counts: Record<FlowResult, number> = { pass: 0, fail: 0, missing: 0, 'needs-human': 0 };
  for (const r of receipts) counts[r.result]++;
  const table: GateTable = { kind: 'gate-table', runId, seq: ++seq, cut: deps.cut, verdict: foldVerdict(receipts.map(r => r.result)), counts,
    rows: receipts.map(r => ({ slot: r.slot, flow: r.flow, os: r.os, result: r.result, ...(r.failedStep ? { failedStep: r.failedStep } : {}), ...(r.lastFrameHash ? { lastFrameHash: r.lastFrameHash } : {}) })), at };
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, DESKTOP_SCENARIO_LEDGER), [...receipts, table].map(r => `${JSON.stringify(r)}\n`).join(''));
  return { runId, receipts, table };
}

/** Pure: the gate table as a markdown card (one row per flow × OS). */
export function gateTableCard(t: GateTable): string {
  const mark: Record<FlowResult, string> = { pass: '✅ pass', fail: '❌ fail', missing: '⚪ missing', 'needs-human': '🙋 needs-human' };
  return [`# Desktop scenario gate — ${mark[t.verdict]} · cut ${t.cut} · run ${t.runId}`, '',
    '| flow | os | result | failed step | last frame |', '|---|---|---|---|---|',
    ...t.rows.map(r => `| ${r.flow} | ${r.os} #${r.slot} | ${mark[r.result]} | ${r.failedStep ?? ''} | ${r.lastFrameHash?.slice(0, 12) ?? ''} |`)].join('\n');
}

type TestHost = Pick<import('../kit/resource-facts/types.js').HostFact,
  'host' | 'tags' | 'health' | 'registryHealth' | 'hq' | 'paid' | 'paidApproved'>;
type Request = { cut: string; os: string; backend: string; flow: string; step: SuiteStep };
type Exchange = (host: string, request: Request, timeout: number) => Promise<{ ok: boolean; frame: string; menuEntries?: string[]; menu?: string[] } | undefined>;

// The opt-in host subsystem owns the UIA/AX session and local vault. Only JSON goes
// over stdin, never a shell command or credential. Transport loss is missing evidence.
const exchange: Exchange = async (host, request, timeout) => {
  const { execFile } = await import('node:child_process');
  const { leaseSshArgs } = await import('../kit/win-ps/lease-ssh.js');
  if (!/^[a-zA-Z0-9][\w.-]*$/.test(host)) return undefined;
  return new Promise(resolve => {
    const child = execFile('ssh', [...leaseSshArgs(host), '-T', '-oBatchMode=yes', '-oStrictHostKeyChecking=yes',
      '-s', host, 'desktop-scenario'], { timeout, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(undefined);
      try {
        const reply = JSON.parse(stdout);
        const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((item: unknown) => typeof item === 'string');
        const hasMenuEntries = isStrArr(reply.menuEntries);
        const hasMenu = isStrArr(reply.menu);
        if (reply.cut !== request.cut || reply.flow !== request.flow || reply.step !== request.step.id ||
            typeof reply.ok !== 'boolean' || typeof reply.frame !== 'string' || !reply.frame ||
            (request.step.do === 'menu' && !hasMenuEntries && !hasMenu)) return resolve(undefined);
        resolve({
          ok: reply.ok,
          frame: reply.frame,
          ...(hasMenuEntries ? { menuEntries: reply.menuEntries } : {}),
          ...(hasMenu ? { menu: reply.menu } : {}),
        });
      } catch { resolve(undefined); }
    });
    child.stdin?.on('error', () => resolve(undefined)).end(JSON.stringify(request) + '\n');
  });
};

export async function desktopAtCut(cut: string, dir: string, facts: readonly TestHost[], send: Exchange = exchange) {
  const suite = loadSuite();
  const targets: Targets = {};
  for (const os of suite.os) {
    const hosts = facts.filter(h => !h.hq && (!h.paid || h.paidApproved) && h.tags?.includes(suite.hosts[os]!));
    targets[os] = hosts.map(h => {
      if (h.health !== 'healthy' || (h.registryHealth && h.registryHealth !== 'ready')) return undefined;
      let online = true;
      const request = async (flow: string, step: SuiteStep) => {
        try {
          const result = await send(h.host, { cut, os, backend: suite.backends[os]!, flow, step }, suite.timeoutMs);
          if (!result) online = false;
          return result;
        } catch {
          online = false;
          return undefined;
        }
      };
      return {
        online: () => online,
        screen: { play: (_, flow, step) => request(flow, step) },
        vault: { async inject(ref) {
          const step = suite.flows.find(f => f.id === 'login')!.steps[os]!.find(s => s.accountRef === ref)!;
          return (await send(h.host, { cut, os, backend: suite.backends[os]!, flow: 'login', step }, suite.timeoutMs))?.ok === true;
        } },
      };
    });
  }
  const { table } = await runDesktopScenarioSuite({ cut, dir, targets, suite });
  return table;
}

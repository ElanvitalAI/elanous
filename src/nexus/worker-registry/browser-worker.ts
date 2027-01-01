// BROWSER-WORKER-KIND — Aside 브라우저 일꾼 어댑터.
// 정의: seat-state/OP/evidence/20261119/WORKER-UNIFY-MAP/BROWSER-WORKER-COEVOLUTION.md
//
// 브라우저 일꾼(kind='browser')은 PTY 바이트가 0이고, 워커 계약 6 동작을 Aside 작업 위에 매핑한다:
//   spawn   = Aside 작업 시작 → Nexus WorkerRegistryStore(kind='browser', place.runtime='browser') 등록
//   observe = 스크린샷·텍스트·상태 관측(PTY 바이트 0; Aside 미응답/인증 타임아웃 시 stalled 전이)
//   send    = `aside exec` 명령 전송
//   steer   = 후속 지시 전달(watch 'steer' 사건 기록)
//   collect = 결과(이슈·근거·산출물) 회수 + 종결 상태(done/failed) 반영
//   stop    = 작업 중지(한 문) + 종결 상태(failed) 반영
//
// 독자 상태 0 원칙: 작업자 행·상태·watch 원장의 유일한 진실원은 Nexus WorkerRegistryStore 다.

export { continueAppJob } from './aside-app-continuation.js';
export type { AppContinuationInput, AppContinuationResult } from './aside-app-continuation.js';

import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { join } from 'node:path';
import { liveKrDocsEffects, runKrDocs, type KrDocsEffects } from '../../browser-world/kr-docs.js';
import type { PageContext, WorldPolicy } from '../../browser-world/policy.js';
import {
  BROWSER_WORKER_CAPABILITY,
  WORKER_TERMINAL_STATES,
  type BrowserWorkerCapability,
  type WorkerArtifact,
  type WorkerState,
} from '../../worker/contract.js';
import { classifyAsideRun, type AsideRunStatus } from '../../harness/aside-run-status.js';
import type {
  UnifiedWorker,
  UnifiedWorkerRegistry,
  WorkerCompletionOutcome,
} from '../../els/worker-registry.js';
import type { WorkerRegistryStore } from './store.js';
import type { BindingKind, WorkerRow } from './types.js';

export const BROWSER_WORKER_BINDINGS: readonly BindingKind[] = ['mcp', 'cli', 'http'];

export interface AsideTaskSpawnInput {
  readonly id: string;
  readonly goal: string;
  readonly url?: string;
  readonly host?: string;
  readonly owner?: string;
  readonly parent?: string;
  readonly fanout?: string;
  readonly budget?: string;
  readonly eventId?: string;
}

export interface AsideTaskObservation {
  readonly state?: WorkerState;
  readonly url?: string;
  readonly title?: string;
  readonly text?: string;
  readonly screenshotPath?: string;
  /** Optional raw `aside exec` exit diagnostics classified via classifyAsideRun(). */
  readonly rawRun?: {
    readonly stdout: string;
    readonly stderr: string;
    readonly exitCode: number | null;
    readonly timedOut?: boolean;
  };
}

export interface AsideTaskCollectResult {
  readonly ok: boolean;
  readonly summary: string;
  readonly issues?: readonly string[];
  readonly evidence?: readonly string[];
  readonly artifacts?: readonly (Pick<WorkerArtifact, 'path'> & Partial<Pick<WorkerArtifact, 'sha256'>>)[];
}

export interface AsideBrowserTaskRunner {
  spawn(input: AsideTaskSpawnInput): Promise<{ readonly taskRef?: string } | void>;
  registered?(workerId: string): void;
  observe(workerId: string): Promise<AsideTaskObservation>;
  send(workerId: string, command: string): Promise<{ readonly ok: boolean; readonly output?: string }>;
  steer(workerId: string, directive: string): Promise<void>;
  collect(workerId: string): Promise<AsideTaskCollectResult>;
  stop(workerId: string, reason?: string): Promise<void> | void;
}

export interface BrowserWorkerObservation {
  readonly workerId: string;
  readonly kind: 'browser';
  readonly state: WorkerState;
  readonly ptyBytes: 0;
  readonly url: string | null;
  readonly title: string | null;
  readonly text: string | null;
  readonly screenshotPath: string | null;
  readonly asideStatus: AsideRunStatus | null;
  readonly observedAt: string;
}

export interface BrowserWorkerAdapterOpts {
  readonly store: WorkerRegistryStore;
  readonly runner: AsideBrowserTaskRunner;
  /** Optional UnifiedWorkerRegistry — when supplied, browser workers also project into els tabs. */
  readonly elsRegistry?: UnifiedWorkerRegistry;
  readonly now?: () => Date;
}

export interface BrowserWorkerAdapter {
  readonly capability: Readonly<BrowserWorkerCapability>;
  spawn(input: AsideTaskSpawnInput): Promise<WorkerRow>;
  observe(workerId: string): Promise<BrowserWorkerObservation>;
  send(workerId: string, command: string): Promise<{ readonly ok: boolean; readonly output?: string }>;
  steer(workerId: string, directive: string): Promise<void>;
  collect(workerId: string): Promise<AsideTaskCollectResult>;
  stop(workerId: string, reason?: string): Promise<boolean>;
  listBrowserWorkers(): readonly WorkerRow[];
}

function isTerminal(state: WorkerState): boolean {
  return (WORKER_TERMINAL_STATES as readonly string[]).includes(state);
}

function assertBrowserWorker(store: WorkerRegistryStore, workerId: string): WorkerRow {
  const row = store.getWorker(workerId);
  if (!row) throw new Error(`unknown browser worker: ${workerId}`);
  if (row.kind !== 'browser') throw new Error(`worker ${workerId} is ${row.kind}, not browser`);
  return row;
}

/** Parse persisted browser capability from a WorkerRow's capabilitiesJson (null if absent or non-browser). */
export function parseBrowserWorkerCapability(row: WorkerRow): BrowserWorkerCapability | null {
  if (row.kind !== 'browser' || !row.capabilitiesJson) return null;
  try {
    const parsed = JSON.parse(row.capabilitiesJson) as Partial<BrowserWorkerCapability>;
    if (parsed.kind !== 'browser' || parsed.ptyBytes !== 0 || !Array.isArray(parsed.operations)) return null;
    return parsed as BrowserWorkerCapability;
  } catch {
    return null;
  }
}

/** Create the BROWSER-WORKER-KIND adapter bridging Aside tasks to Nexus WorkerRegistryStore. */
export function createBrowserWorkerAdapter(opts: BrowserWorkerAdapterOpts): BrowserWorkerAdapter {
  const { store, runner, elsRegistry } = opts;
  const now = opts.now ?? (() => new Date());
  const completionListeners = new Map<string, Set<(outcome: WorkerCompletionOutcome, reason: string | null) => void>>();

  const notifyCompletion = (workerId: string, outcome: WorkerCompletionOutcome, reason: string | null): void => {
    const listeners = completionListeners.get(workerId);
    if (!listeners) return;
    for (const cb of [...listeners]) {
      try { cb(outcome, reason); } catch { /* isolate subscriber errors */ }
    }
    completionListeners.delete(workerId);
  };

  return {
    capability: BROWSER_WORKER_CAPABILITY,

    async spawn(input) {
      if (!input.id || !input.id.trim()) throw new Error('browser worker id is required');
      if (!input.goal || !input.goal.trim()) throw new Error('browser worker goal is required');

      const place = input.host
        ? { runtime: 'browser' as const, host: input.host }
        : { runtime: 'browser' as const };

      if (input.host && !store.getHost(input.host)) {
        store.upsertHost({ name: input.host });
      }

      // Start Aside task first; fail-closed without leaving phantom worker rows on runner failure.
      await runner.spawn(input);

      const row = store.registerWorker({
        id: input.id,
        kind: 'browser',
        goal: input.goal,
        host: input.host,
        parent: input.parent,
        fanout: input.fanout,
        owner: input.owner,
        budget: input.budget,
        isolation: JSON.stringify(place),
        bindings: BROWSER_WORKER_BINDINGS,
        capabilities: BROWSER_WORKER_CAPABILITY as unknown as Readonly<Record<string, unknown>>,
        eventId: input.eventId,
      });

      if (elsRegistry) {
        const listeners = new Set<(outcome: WorkerCompletionOutcome, reason: string | null) => void>();
        completionListeners.set(input.id, listeners);
        const unified: UnifiedWorker = {
          id: input.id,
          kind: 'browser',
          title: input.goal,
          host: input.host ?? null,
          place,
          state: row.actualState,
          stop: (reason?: string) => {
            void Promise.resolve(runner.stop(input.id, reason)).catch(() => { /* best effort stop */ });
          },
          onCompletion: (cb) => {
            listeners.add(cb);
            return { dispose: () => { listeners.delete(cb); } };
          },
        };
        // When elsRegistry uses a separate internal store (not shared with opts.store), register there too.
        try {
          elsRegistry.register(unified);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!msg.includes('already registered')) throw err;
        }
      }

      runner.registered?.(input.id);
      return row;
    },

    async observe(workerId) {
      const row = assertBrowserWorker(store, workerId);
      const obs = await runner.observe(workerId);
      const asideStatus = obs.rawRun ? classifyAsideRun(obs.rawRun) : null;

      let nextState: WorkerState = obs.state ?? row.actualState;
      if (asideStatus && (asideStatus.kind === 'not-running' || asideStatus.kind === 'auth-timeout')) {
        nextState = 'stalled';
      } else if (asideStatus && asideStatus.kind === 'repl-error' && !isTerminal(row.actualState)) {
        nextState = 'failed';
      }

      if (nextState !== row.actualState) {
        store.setActualState(workerId, nextState);
      }
      store.appendEvent({ workerId, type: 'output', paneId: row.paneId, eventId: row.eventId });

      return {
        workerId,
        kind: 'browser',
        state: nextState,
        ptyBytes: 0, // 출처: BROWSER-WORKER-KIND — 브라우저 일꾼은 PTY 바이트 0
        url: obs.url ?? null,
        title: obs.title ?? null,
        text: obs.text ?? null,
        screenshotPath: obs.screenshotPath ?? null,
        asideStatus,
        observedAt: now().toISOString(),
      };
    },

    async send(workerId, command) {
      const row = assertBrowserWorker(store, workerId);
      if (isTerminal(row.actualState)) {
        throw new Error(`cannot send to terminal browser worker ${workerId} (${row.actualState})`);
      }
      if (!command.trim()) throw new Error('aside exec command must be non-empty');
      const result = await runner.send(workerId, command);
      store.appendEvent({ workerId, type: 'tool', paneId: row.paneId, eventId: row.eventId });
      return result;
    },

    async steer(workerId, directive) {
      const row = assertBrowserWorker(store, workerId);
      if (isTerminal(row.actualState)) {
        throw new Error(`cannot steer terminal browser worker ${workerId} (${row.actualState})`);
      }
      if (!directive.trim()) throw new Error('steer directive must be non-empty');
      await runner.steer(workerId, directive);
      if (row.actualState === 'idle' || row.actualState === 'stalled') {
        store.setActualState(workerId, 'working');
      }
      store.appendEvent({
        workerId,
        type: 'steer',
        fromState: row.actualState,
        toState: 'working',
        paneId: row.paneId,
        eventId: row.eventId,
      });
    },

    async collect(workerId) {
      const row = assertBrowserWorker(store, workerId);
      const result = await runner.collect(workerId);
      const terminal: WorkerState = result.ok ? 'done' : 'failed';
      if (row.actualState !== terminal) {
        store.setActualState(workerId, terminal);
      }
      store.appendEvent({
        workerId,
        type: 'result',
        fromState: row.actualState,
        toState: terminal,
        paneId: row.paneId,
        eventId: row.eventId,
      });
      notifyCompletion(workerId, result.ok ? 'done' : 'failed', result.summary);
      return result;
    },

    async stop(workerId, reason) {
      const row = store.getWorker(workerId);
      if (!row || row.kind !== 'browser') return false;
      await Promise.resolve(runner.stop(workerId, reason));
      if (!isTerminal(row.actualState)) {
        store.setActualState(workerId, 'failed');
      }
      store.appendEvent({
        workerId,
        type: 'stopped',
        fromState: row.actualState,
        toState: 'failed',
        paneId: row.paneId,
        eventId: row.eventId,
      });
      notifyCompletion(workerId, 'stopped', reason ?? null);
      return true;
    },

    listBrowserWorkers() {
      return store.listWorkers().filter((row) => row.kind === 'browser');
    },
  };
}

/** ELANOUS-BROWSER-KR-DOCS-2 — spawn a kind=browser worker that runs the kr-docs world verb
 *  (download → read → summarize → sheet) on one RFP page and collects its inline chat
 *  summary plus the checklist sheet as a hashed artifact. Failures record as failed
 *  worker state, no fallback run, no sheet on failure. */
export interface RunKrDocsWorkerOpts {
  readonly store: WorkerRegistryStore;
  readonly id: string;
  readonly goal: string;
  readonly url: string;
  readonly attachmentUrl: string;
  readonly title?: string;
  readonly page?: string;
  readonly configDir: string;
  readonly policy: WorldPolicy;
  readonly effects?: Partial<KrDocsEffects>;
  readonly now?: () => Date;
}

export interface KrDocsWorkerOutcome {
  readonly ok: boolean;
  readonly summary: string;
  readonly handoff: boolean;
  readonly issues: readonly string[];
  readonly artifacts?: readonly (Pick<WorkerArtifact, 'path'> & { sha256: string })[];
}

export async function runKrDocsWorker(opts: RunKrDocsWorkerOpts): Promise<KrDocsWorkerOutcome> {
  const { store } = opts;
  const ctx: PageContext = { url: opts.url, title: opts.title ?? '', attachmentUrl: opts.attachmentUrl, ...(opts.page ? { page: opts.page } : {}) };
  const effects = { ...liveKrDocsEffects(opts.policy, opts.configDir, ctx), ...opts.effects };

  const runner: AsideBrowserTaskRunner = {
    async spawn() { /* the kr-docs graph is the task body */ },
    async observe(workerId) {
      return { state: 'working', url: opts.url, title: opts.title ?? '' };
    },
    async send() { throw new Error('kr-docs workers run one graph; steer instead'); },
    async steer() { /* accepted, recorded by the adapter */ },
    async collect() {
      const result = await runKrDocs(ctx, opts.policy, opts.configDir, effects);
      const issues: string[] = [];
      const artifacts: (Pick<WorkerArtifact, 'path'> & { sha256: string })[] = [];
      if (result.ok) {
        const sheetRoot = join(opts.configDir, opts.policy.receipts.dir, 'kr-docs');
        const sheet = await latestChecklistSheet(sheetRoot);
        if (sheet) artifacts.push({ path: sheet.path, sha256: await sha256File(sheet.path) });
        else issues.push('The checklist sheet was not found after the run.');
      } else {
        issues.push(result.text);
      }
      return { ok: result.ok, summary: result.text, issues, evidence: artifacts.map(a => a.path), artifacts };
    },
    async stop() { /* graph run is already terminal */ },
  };

  const adapter = createBrowserWorkerAdapter({ store, runner, now: opts.now });
  const row = await adapter.spawn({ id: opts.id, goal: opts.goal, url: opts.url, owner: 'kr-docs' });
  const observed = await adapter.observe(opts.id);
  void observed;
  const collected = await adapter.collect(opts.id);
  return {
    ok: collected.ok,
    summary: collected.summary,
    handoff: collected.ok,
    issues: collected.issues ?? [],
    artifacts: (collected.artifacts ?? []).map(a => ({ path: a.path, sha256: a.sha256! })),
  };
}

async function latestChecklistSheet(root: string): Promise<{ path: string; mtime: Date } | null> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [] as Dirent[]);
  let best: { path: string; mtime: Date } | null = null;
  for (const dir of entries.filter(e => e.isDirectory())) {
    const sheet = join(root, dir.name, 'checklist.csv');
    const st = await stat(sheet).catch(() => null);
    if (st && (!best || st.mtime > best.mtime)) best = { path: sheet, mtime: st.mtime };
  }
  return best;
}

async function sha256File(path: string): Promise<string> {
  const csv = await readFile(path, 'utf8');
  return createHash('sha256').update(csv, 'utf8').digest('hex');
}

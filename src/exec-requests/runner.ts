import { guestPostersWrite, postersWish } from './guest-posters.js';
import { guestToastHandlers, toastWish } from './guest-toast.js';
import { hideTakenBack, TAKEN_BACK, wasTakenBack, type Stopped } from '../device-door/take-back.js';
import { defaultProductionInProcessHandlers } from '../graph-runner/in-process-registry.js';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { linkGraphRun, noteRun } from '../rtcu/run-surfaces.js';
import { debug } from '../debug/log.js';
import { execApprovalAnswered, notifyExecRequestTransition } from '../web-push/notify-exec-request.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { lastJsonObject, runGraph, type GraphRunState } from '../graph-runner/runner.js';
import { GUEST_NOTE, inGuestTime, type GuestTime } from './guest-time.js';
import { GuestTurns } from './guest-turns.js';
import { plainWish } from './plain-wishes.js';
import { holdForHost, preparedToast } from './guest-prepared.js';
import { askForGuest, askModel, GUEST_MANY, GUEST_TOO_LONG, type GuestRoad } from './ask-model.js';
import { deviceModel } from './device-model.js';
import { guestGraphs, guestPlan, nothingToPlan, onlyAsksAndKeeps, saidByGuest } from './guest-graphs.js';
import { HOUSE_ANSWER } from './house-answer.js';
import { installedGraphs, planExecRequest, thinkingFor, type ExecPlanItem, type InstalledGraph, type judgeExecPlan, type Thinking } from './planner.js';
import { ExecRequestStore, type ExecAttachment, type ExecRequest, type ExecResult, type ExecSeat, type SeatStatus } from './store.js';
import { answerAsSeat } from '../intake-plane/seat-answer.js';
import { redactSecrets } from '../task-cards/card-store.js';
import { forgetOutputs, recordOutput } from '../outputs/ledger.js';
import type { OutputKind } from './default-outputs.js';

function recordResult(result: ExecResult, id: string, root: string, kind: OutputKind | 'file'): void {
  recordOutput({ source: 'exec', sourceId: id, seat: result.seat, title: result.title, url: result.url, kind }, root);
}

export interface ExecRunnerDeps {
  store?: ExecRequestStore;
  graphs?: () => Promise<InstalledGraph[]>;
  plan?: (text: string, attachments?: readonly ExecAttachment[], thinking?: Thinking) => Promise<ExecPlanItem[]>;
  /** Stands in for the AI that plans; the plan is still built and checked here. */
  judge?: typeof judgeExecPlan;
  answer?: typeof answerAsSeat;
  run?: typeof runGraph;
  root?: string;
  /** What a `prompt` step of the started graph asks. Absent: the person's own model, as for a seat's answer. */
  callLLM?: (prompt: string, thinking?: Thinking, soFar?: (written: string) => void) => Promise<string>;
  /** The brains of a guest's sentence and how long each is waited for. Absent: this computer's own. */
  guestRoad?: GuestRoad;
  /** A played time of a guest's wish. */ guestTime?: GuestTime;
}

/** Somebody's answer in words. No graph made it; all of them lie in one folder beside the runs. */
const inWords = (seat: string, title: string, status: SeatStatus): ExecSeat => ({ seat, title, status, graphId: 'seat-answer', runId: randomUUID() });

/** Does the work in a conversation, when no installed graph fits it. */
export type WorkByTalking = (text: string, id: string, data?: string) => Promise<{ said: string; sessionId: string }>;

const active = new Set<string>();
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const kinds: Record<string, ExecResult['kind']> = {
  '.pdf': 'pdf', '.mp4': 'video', '.mov': 'video', '.webm': 'video', '.png': 'image', '.jpg': 'image',
  '.jpeg': 'image', '.webp': 'image', '.md': 'report', '.txt': 'text',
};

function safeFile(path: string, root: string, graphId: string, runId: string): string | null {
  if (!SEGMENT.test(graphId) || !SEGMENT.test(runId)) return null;
  // Only run-prefixed files or the run artifact directory, never a sibling run's output.
  const allowed = join(root, 'graph-runs', graphId);
  const candidate = isAbsolute(path) ? path : resolve(allowed, path);
  try {
    const real = realpathSync(candidate);
    const base = realpathSync(allowed);
    const runPrefix = `${runId}.json.`;
    const local = dirname(real) === base && basename(real).startsWith(runPrefix)
      && !/\.(?:decision\.json|tmp)$/.test(real);
    const artifactsDir = join(allowed, `${runId}.json.artifacts`);
    const realArtifactsDir = existsSync(artifactsDir) && statSync(artifactsDir).isDirectory()
      ? realpathSync(artifactsDir) : null;
    const inRunDirectory = realArtifactsDir === join(base, `${runId}.json.artifacts`)
      && real.startsWith(`${realArtifactsDir}${sep}`);
    // EXEC2 — plugin graphs (doc-draft · geo-check) write into `<graphId>/<runId>/`; that directory is this run's own too.
    const runDir = join(allowed, runId);
    const realRunDir = existsSync(runDir) && statSync(runDir).isDirectory() ? realpathSync(runDir) : null;
    const inOwnRunDir = realRunDir === join(base, runId) && real.startsWith(`${realRunDir}${sep}`);
    if ((!local && !inRunDirectory && !inOwnRunDir) || !statSync(real).isFile()) return null;
    return real;
  } catch { return null; }
}

/** Everything one run left: its state, its files, its own folder. Never a sibling's. */
export function removeRun(root: string, graphId: string, runId: string): void {
  if (!SEGMENT.test(graphId) || !SEGMENT.test(runId)) return;
  const dir = join(root, 'graph-runs', graphId);
  let names: string[];
  try { names = readdirSync(dir); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  for (const name of names) if (name === runId || name.startsWith(`${runId}.`)) rmSync(join(dir, name), { recursive: true, force: true });
}

function publicLink(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname && !url.username && !url.password ? value : null;
  } catch { return null; }
}

function fileName(path: string, runId: string): string {
  const digest = createHash('sha256').update(path).digest('hex');
  return `${runId}--${digest}--${basename(path)}`;
}

/** EXEC2 — `report` is how geo-check names its file; treat it like `file`/`path`. */
function fileCandidate(output: Record<string, unknown>): string | null {
  if (typeof output.file === 'string') return output.file;
  if (typeof output.path === 'string') return output.path;
  if (typeof output.report === 'string' && /\.(md|txt|pdf)$/i.test(output.report)) return output.report;
  return null;
}

const TEXT_RESULT_LIMIT = 200_000;
const TEXT_RESULT_NAME = 'result.md';

/** What a step made. A step of our own code hands it on one level deeper, under `result`. */
export function madeBy(output: unknown): Record<string, unknown> | undefined {
  const said = lastJsonObject(output), inner = said?.result;
  return inner && typeof inner === 'object' && !Array.isArray(inner) ? { ...said, ...inner as Record<string, unknown> } : said;
}

/** EXEC2 — a done seat whose graph only answered in text gets that text as a run artifact (redacted), so the result is viewable. */
function textResultFile(seat: ExecSeat, state: GraphRunState, root: string): string | null {
  const outputs = [...(state.nodes ?? [])].reverse().map(node => madeBy(node.output)).filter((o): o is Record<string, unknown> => !!o);
  const text = outputs.map(o => o.markdown ?? o.text).find((v): v is string => typeof v === 'string' && v.trim().length > 0);
  if (!text || !SEGMENT.test(seat.graphId) || !SEGMENT.test(seat.runId)) return null;
  const dir = join(root, 'graph-runs', seat.graphId, `${seat.runId}.json.artifacts`);
  const path = join(dir, TEXT_RESULT_NAME);
  try {
    if (!existsSync(path)) { mkdirSync(dir, { recursive: true }); writeFileSync(path, redactSecrets(text.slice(0, TEXT_RESULT_LIMIT)), { mode: 0o600 }); }
    return path;
  } catch { return null; }
}

function resultOf(output: Record<string, unknown>, seat: ExecSeat, id: string, root: string): ExecResult | null {
  const candidate = fileCandidate(output);
  let url: string;
  let kind: ExecResult['kind'];
  let name: string;
  if (candidate !== null) {
    const path = safeFile(candidate, root, seat.graphId, seat.runId);
    if (!path) return null;
    const fileKind = kinds[basename(path).slice(basename(path).lastIndexOf('.')).toLowerCase()];
    if (!fileKind) return null;
    kind = fileKind;
    name = basename(path);
    url = `/v1/exec-requests/${id}/files/${encodeURIComponent(fileName(path, seat.runId))}`;
  } else {
    const link = publicLink(output.url);
    if (!link) return null;
    kind = 'link';
    name = link;
    url = link;
  }
  const sources = Array.isArray(output.sources) ? output.sources.flatMap((source: unknown) => {
    if (!source || typeof source !== 'object') return [];
    const entry = source as { title?: unknown; url?: unknown };
    const sourceUrl = publicLink(entry.url);
    return typeof entry.title === 'string' && sourceUrl ? [{ title: entry.title, url: sourceUrl }] : [];
  }) : [];
  return { seat: seat.seat, kind, title: typeof output.title === 'string' ? output.title : name,
    url, ...(sources.length ? { sources } : {}) };
}

function syncRun(item: ExecRequest, seat: ExecSeat, state: GraphRunState, root: string): void {
  const previous = seat.status;
  seat.status = state.status === 'done' ? 'done' : state.status === 'failed' || state.status === 'budget-exceeded' ? 'failed' : 'running';
  if (previous !== seat.status) debug.log('exec-requests', 'seat-status', { id: item.id, seat: seat.seat, from: previous, to: seat.status, graphId: seat.graphId, runId: seat.runId });
  const claim = state.status === 'awaiting-approval' && state.pending
    ? `${join(root, 'graph-runs', seat.graphId, `${seat.runId}.json`)}.${state.path.length}.decision.json` : '';
  if (state.status === 'awaiting-approval' && state.pending && !state.pending.decision && !existsSync(claim)) {
    if (!item.approvals.some(a => a.graphId === seat.graphId && a.runId === seat.runId)) {
      item.approvals.push({ graphId: seat.graphId, runId: seat.runId, message: state.pending.message });
      notifyTransition(item, item.status, item.approvals.length);
    }
  } else item.approvals = item.approvals.filter(a => a.graphId !== seat.graphId || a.runId !== seat.runId);
  for (const node of state.nodes ?? []) {
    const output = lastJsonObject(node.output);
    if (!output) continue;
    const entries = Array.isArray(output.artifacts) ? output.artifacts : [output];
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const result = resultOf(entry as Record<string, unknown>, seat, item.id, root);
      if (result && !item.results.some(existing => existing.seat === result.seat && existing.url === result.url)) {
        item.results.push(result);
        recordResult(result, item.id, root, seat.output ?? 'file');
      }
    }
  }
  if (seat.status === 'done' && !item.results.some(existing => existing.seat === seat.seat)) {
    const file = textResultFile(seat, state, root);
    const result = file ? resultOf({ file, title: seat.title }, seat, item.id, root) : null;
    if (result) {
      item.results.push(result);
      recordResult(result, item.id, root, seat.output ?? 'file');
    } else {
      const keys = [...new Set((state.nodes ?? []).flatMap(node => Object.keys(lastJsonObject(node.output) ?? {})))];
      debug.log('exec.result', 'none', { seat: seat.seat, graphId: seat.graphId, keys });
    }
  }
  const summary = [...(state.nodes ?? [])].reverse().map(node => madeBy(node.output)?.summary).find(value => typeof value === 'string');
  if (typeof summary === 'string') item.summary = summary;
  if (seat.status === 'failed') seat.reason = failureReason(state);
}

/** EXEC2 — the failing node's own error (e.g. doc-draft `check` {outcome:'fail', error}) beats the terminal gate's empty one. */
function failureReason(state: GraphRunState): string {
  for (const node of [...(state.nodes ?? [])].reverse()) {
    if (typeof node.error === 'string' && node.error) return node.error;
    const output = lastJsonObject(node.output);
    if (output && typeof output.error === 'string' && output.error) return redactSecrets(output.error);
  }
  return `그래프 런 ${state.status}`;
}

const PRIOR_TEXT_LIMIT = 4_000;

/** Earlier seats' outcome as plain context: the last summary and the head of a text/markdown report it wrote. */
export function withPriorResults(inputs: Record<string, unknown> | undefined, prior: Array<{ seat: ExecSeat; state: GraphRunState }>): Record<string, unknown> {
  const parts = prior.map(({ seat, state }) => {
    const outputs = [...(state.nodes ?? [])].reverse().map(node => lastJsonObject(node.output)).filter((o): o is Record<string, unknown> => !!o);
    const summary = outputs.map(o => o.summary).find((v): v is string => typeof v === 'string');
    const report = outputs.map(o => o.report).find((v): v is string => typeof v === 'string' && /\.(md|txt)$/i.test(v));
    let body = '';
    if (report && existsSync(report)) { try { body = readFileSync(report, 'utf8').slice(0, PRIOR_TEXT_LIMIT); } catch { /* summary is enough */ } }
    return [`[${seat.seat} · ${seat.title}]`, summary ?? '', body].filter(Boolean).join('\n');
  });
  const base = inputs ?? {};
  const previous = typeof base.context === 'string' && base.context.trim() ? `${base.context.trim()}\n\n` : '';
  return { ...base, context: `${previous}앞 자리 결과:\n${parts.join('\n\n')}` };
}

function notifyTransition(item: ExecRequest, from: ExecRequest['status'], pendingApprovals: number): void {
  void notifyExecRequestTransition({ id: item.id, text: item.text, from, to: item.status,
    pendingApprovals, ...(item.from === 'action' ? { pressed: true as const } : {}) }).catch(() => { /* Push never interrupts execution. */ });
}

function aggregate(item: ExecRequest): void {
  if (item.status === 'planning' || item.seats.length === 0) return;
  const previous = item.status;
  if (item.seats.some(seat => seat.status === 'waiting' || seat.status === 'running')) item.status = 'running';
  else item.status = item.seats.some(seat => seat.status === 'failed') ? 'failed' : 'done';
  // 실패면 요약은 «실패 사유»가 이긴다 — 먼저 끝난 자리의 산출 설명이 남아 있어도 덮는다(혼합 결과에서 성공처럼 보이지 않게).
  if (item.status === 'failed') {
    const reasons = item.seats.filter(seat => seat.status === 'failed').map(seat => seat.reason ?? `${seat.seat}: 그래프 실행 실패`);
    if (reasons.length > 0) item.summary = reasons.join('; ');
  }
  if (previous !== item.status && (item.status === 'done' || item.status === 'failed')) notifyTransition(item, previous, item.approvals.length);
}

const isOver = (item: ExecRequest): boolean => item.status === 'done' || item.status === 'failed';

export class ExecRequestRunner {
  readonly store: ExecRequestStore;
  private readonly root: string;
  /** What a device asked for and may still take back. An entry goes when its request is over. */
  private readonly stops = new Map<string, AbortController>();
  private readonly askedBy = new Map<string, string>();
  private takenBack(id: string): boolean { return wasTakenBack(this.store.get(id)); }
  private noMoreStop(id: string): void { const item = this.store.get(id); if (!item || isOver(item)) { this.stops.delete(id); this.askedBy.delete(id); } }
  constructor(private readonly deps: ExecRunnerDeps = {}) {
    this.store = deps.store ?? new ExecRequestStore();
    this.root = deps.root ?? effectiveInstanceRoot();
  }

  /** 데몬 «시작» 때 한 번만 부른다(`startNexusHttpServer`). 생성자에서 부르면 모듈을 import 만 한 다른 프로세스
   *  (시험·CLI·동시 서버)가 살아 있는 요청을 «재시작 중단»으로 실패 처리한다(리뷰 3라운드 must-fix). */
  reconcileInterrupted(): void {
    for (const item of this.store.list()) {
      if (item.status !== 'planning' && item.status !== 'running') continue;
      if (item.status === 'planning') {
        item.status = 'failed';
        item.summary = '데몬 재시작으로 COO 계획이 중단됐습니다';
        notifyTransition(item, 'planning', item.approvals.length);
      } else {
        if (item.seats.length === 0) {
          item.status = 'failed';
          item.summary = '데몬 재시작으로 자리 배정이 중단됐습니다';
          notifyTransition(item, 'running', item.approvals.length);
        }
        for (const seat of item.seats) {
          if (seat.status === 'done' || seat.status === 'failed') continue;
          const reason = '데몬 재시작으로 그래프 실행이 중단됐습니다';
          if (SEGMENT.test(seat.graphId) && SEGMENT.test(seat.runId)) {
            try {
              const file = join(this.root, 'graph-runs', seat.graphId, `${seat.runId}.json`);
              const state = JSON.parse(readFileSync(file, 'utf8')) as GraphRunState;
              if (state.graphId === seat.graphId && state.runId === seat.runId) {
                if (state.status === 'done' || state.status === 'failed' || state.status === 'budget-exceeded'
                  || (state.status === 'awaiting-approval' && state.pending)) {
                  syncRun(item, seat, state, this.root);
                  continue;
                }
              }
            } catch { /* No trustworthy completed or approval-pending run to recover. */ }
          }
          const previous = seat.status;
          seat.status = 'failed';
          seat.reason = reason;
          item.approvals = item.approvals.filter(a => a.graphId !== seat.graphId || a.runId !== seat.runId);
          debug.log('exec-requests', 'seat-status', { id: item.id, seat: seat.seat, from: previous, to: 'failed', reason });
        }
        aggregate(item);
        if (item.status === 'failed' && item.seats.length > 0) item.summary = item.seats.filter(seat => seat.status === 'failed')
          .map(seat => seat.reason ?? `${seat.seat}: 그래프 실행 실패`).join('; ');
      }
      this.store.save(item);
      if (item.status === 'failed') debug.log('exec-requests', 'failed', { id: item.id, reason: item.summary });
    }
  }

  submit(text: string, attachments?: ExecAttachment[], from?: ExecRequest['from'], byTalking?: WorkByTalking, /** Values from outside, marked as information. Only a conversation gets them: no plan and no graph is chosen by what they say. */ data?: string, /** The device that stands in line for it, on a day with guests. */ device?: string): ExecRequest {
    if (data && !byTalking) throw new Error('values from outside need a conversation');
    const item = this.store.create(text, attachments, from);
    if (from === 'device') { this.stops.set(item.id, new AbortController()); if (device) this.askedBy.set(item.id, device); }
    // The request's own id is its run number; the watch never makes one.
    if (from === 'watch') noteRun(this.root, { run: item.id, surface: 'watch', what: 'asked' });
    // Reading the graphs and planning may hold a busy computer for seconds. A device hears first that its sentence was taken; without that word it gives the line up after eight.
    const begin = from === 'device' ? new Promise<void>(turn => { setTimeout(turn, 0); }) : undefined; // wait-reason: the answer to the device goes out in this turn
    void (begin ? begin.then(() => this.inTurn(item.id, device ?? item.id, () => this.timed(item.id, () => this.execute(item.id, byTalking, data)))) : this.execute(item.id, byTalking, data)).catch(error => {
      const current = this.store.get(item.id);
      if (!current || wasTakenBack(current)) return;
      if (current.guest && isOver(current)) return;
      const previous = current.status;
      current.status = 'failed';
      current.summary = error instanceof Error ? error.message : String(error);
      this.store.save(current);
      if (previous !== current.status) notifyTransition(current, previous, current.approvals.length);
      debug.log('exec-requests', 'failed', { id: item.id, reason: current.summary });
    }).finally(() => this.noMoreStop(item.id));
    return item;
  }

  /** Stops only a live request of a device. The door has checked before that it is this device's own. */
  stopDevice(id: string): Stopped {
    const item = this.get(id);
    if (!item || item.from !== 'device') return 'gone';
    if (isOver(item)) return 'done';
    const stop = this.stops.get(id);
    if (!stop) return 'gone';
    if (item.approvals.length) return 'asked'; // the host is looking at it; a guest's word is not his answer
    hideTakenBack(this.root, id);
    item.status = 'failed'; item.summary = TAKEN_BACK; delete item.note;
    for (const seat of item.seats) if (seat.status !== 'done' && seat.status !== 'failed') { seat.status = 'failed'; seat.reason = TAKEN_BACK; }
    this.store.save(item); this.soFar.delete(id);
    stop.abort(new Error(TAKEN_BACK)); // after the request is over: whatever hears it must not write any more
    debug.log('exec-requests', 'taken-back', { id });
    return 'stopped';
  }

  /** The person deletes a finished request: its answer, the files it made here, and its row among the results. What it sent or published elsewhere, and
   *  the conversation it was done in, stay. false: it still goes on. */
  forget(id: string): boolean {
    const item = this.store.get(id);
    if (!item) { forgetOutputs('exec', id, this.root); return true; } // its own file is gone already: no row may lead to nothing
    if (item.status !== 'done' && item.status !== 'failed') return false;
    for (const seat of item.seats) removeRun(this.root, seat.graphId, seat.runId);
    forgetOutputs('exec', id, this.root);
    this.store.remove(id); // last: whatever stopped before it can be pressed again
    debug.log('exec-requests', 'forgotten', { id });
    return true;
  }

  /** What the running step of a request has written so far, for a graph that may be watched. In memory only: the finished text is in the run. */
  private readonly soFar = new Map<string, string>();
  written(id: string): string | undefined { return this.soFar.get(id); }

  /** The end of a guest's wish reaches every question it still asks. */
  private readonly ends = new Map<string, AbortSignal>();
  private roadOf(id: string): GuestRoad { const both = [this.ends.get(id), this.stops.get(id)?.signal].filter((one): one is AbortSignal => !!one), signal = both.length > 1 ? AbortSignal.any(both) : both[0]; return { ...this.deps.guestRoad, ...(signal ? { signal } : {}) }; }

  private readonly turns = new GuestTurns();
  /** A guest's wish waits until it is its turn. What needs no AI is answered at once. */
  private async inTurn(id: string, device: string, work: () => Promise<void>): Promise<void> {
    const item = this.store.get(id);
    if (!item || !saidByGuest(this.root, item.from)) return work();
    const plain = plainWish(item.text, { from: item.from, root: this.root }, () => true);
    if (plain && 'said' in plain) return work();
    if (postersWish(item.text)) return work(); // its ten sheets stand in line one by one
    const say = (note?: string): boolean => { const now = this.store.get(id); if (!now || isOver(now)) return false; if (note) now.note = note; else delete now.note; this.store.save(now); return true; };
    const came = await this.turns.run(device, toastWish(item.text) ? 2 : 1, (ahead) => { say(`차례를 기다리고 있어요. 앞에 부탁이 ${ahead}개 있어요.`); }, async () => { if (say()) await work(); }, this.deps.guestTime?.turn, this.stops.get(id)?.signal); // not-policy: a toast asks many voices at once
    const now = came ? null : this.store.get(id);
    if (now && !isOver(now)) { now.guest = true; now.status = 'failed'; now.summary = GUEST_MANY; this.store.save(now); debug.log('exec-requests', 'guest-turn-never-came', { id }); }
  }

  /** A wish of a guest goes on for so long and no longer. The time in which the host is asked is outside of this. */
  private async timed(id: string, work: () => Promise<void>): Promise<void> {
    const item = this.store.get(id);
    if (!item || !(item.guest || saidByGuest(this.root, item.from))) return work();
    const slow = (): void => { const now = this.store.get(id); if (now && !isOver(now)) { now.note = GUEST_NOTE; this.store.save(now); } };
    const over = (): void => {
      const now = this.get(id); if (!now || isOver(now)) return;
      // A worker who waits for the host keeps waiting: that has an end of its own (device-door/patience.ts).
      for (const seat of now.seats) if ((seat.status === 'waiting' || seat.status === 'running') && !now.approvals.some(a => a.runId === seat.runId)) { seat.status = 'failed'; seat.reason = GUEST_TOO_LONG; }
      if (!now.seats.length) { now.status = 'failed'; now.summary = GUEST_TOO_LONG; } else { now.status = 'running'; aggregate(now); }
      this.store.save(now); this.soFar.delete(id);
      debug.log('exec-requests', 'guest-time-over', { id, seats: now.seats.map(seat => seat.status) });
    };
    let mine: AbortSignal | undefined;
    const stop = this.stops.get(id)?.signal, back = new Promise<void>(done => { if (stop?.aborted) done(); else stop?.addEventListener('abort', () => done(), { once: true }); });
    // Whoever takes his wish back gives his turn to the next one at once, even when an AI goes on writing.
    try { await Promise.race([inGuestTime(signal => { mine = signal; this.ends.set(id, signal); return work(); }, slow, over, this.deps.guestTime), back]); }
    finally { if (this.ends.get(id) === mine) this.ends.delete(id); }
  }

  /** Who answers a request. `until` ends one question before its wish is over. */
  private askOf(id: string, from: ExecRequest['from'], until?: AbortSignal): (prompt: string, how?: Thinking, soFar?: (written: string) => void) => Promise<string> {
    const own = (prompt: string, how?: Thinking, soFar?: (written: string) => void) => askModel(prompt, 'better', how, undefined, undefined, soFar);
    const road = until ? { ...this.roadOf(id), signal: until } : this.roadOf(id), guests = (prompt: string, how?: Thinking, soFar?: (written: string) => void) => askForGuest(prompt, 'better', how, soFar, road); // words in, words out
    // An AI that somebody hands in is not reached through this computer's network: a missing network must not speak before it. Who wants to try that says so with `isAway`.
    const isAway = this.deps.guestRoad?.isAway ?? (this.deps.callLLM ? async () => false : undefined);
    return deviceModel(from, this.deps.callLLM ?? (this.store.get(id)?.guest || saidByGuest(this.root, from) ? guests : own), isAway);
  }
  private modelFor(id: string, from: ExecRequest['from'], graph: InstalledGraph): (prompt: string) => Promise<string> {
    const ask = this.askOf(id, from), thinking = thinkingFor(from, graph);
    if (!graph.asWritten) return (prompt) => ask(prompt, thinking);
    return async (prompt) => { try { return await ask(prompt, thinking, (written) => { this.soFar.set(id, written); }); } finally { this.soFar.delete(id); } };
  }

  /** The model of a request: for a node that asks, and for a step that asks many at once. */
  private modelOf(id: string, from: ExecRequest['from'], graph: InstalledGraph) {
    const callLLM = this.modelFor(id, from, graph); return { callLLM, inProcessHandlers: { ...defaultProductionInProcessHandlers(), ...guestToastHandlers(callLLM, this.store.get(id)?.guest ? preparedToast : undefined), 'guest-posters-write': this.posters(id, from, graph) } };
  }

  /** Ten questions of one wish. Each sheet stands in the line of the guests for itself, so that the wish of another table comes in between; on an ordinary day they have a line of their own. */
  private posters(id: string, from: ExecRequest['from'], graph: InstalledGraph) {
    const guest = !!this.store.get(id)?.guest, line = guest ? this.turns : new GuestTurns(), device = `${this.askedBy.get(id) ?? id} posters`;
    return guestPostersWrite((prompt, progress, signal) => this.askOf(id, from, signal)(prompt, thinkingFor(from, graph), progress),
      async (work, signal) => { await line.run(device, 1, () => {}, work, undefined, signal); }, this.roadOf(id).signal);
  }

  /** An answer in words, kept like the result of a graph. */
  private keepAnswer(item: ExecRequest, seat: ExecSeat, title: string, text: string): void {
    const dir = join(this.root, 'graph-runs', seat.graphId), statePath = join(dir, `${seat.runId}.json`), artifactDir = `${statePath}.artifacts`, file = join(artifactDir, TEXT_RESULT_NAME);
    mkdirSync(artifactDir, { recursive: true });
    writeFileSync(file, redactSecrets(text.slice(0, TEXT_RESULT_LIMIT)), { mode: 0o600 });
    const state: GraphRunState = { graphId: seat.graphId, runId: seat.runId, status: 'done', path: [], executed: 0, dryRun: false, statePath, nodes: [] };
    writeFileSync(statePath, JSON.stringify(state), { mode: 0o600 });
    const result = resultOf({ file, title }, seat, item.id, this.root);
    if (!result) return;
    item.results.push(result);
    recordResult(result, item.id, this.root, seat.output ?? 'file');
  }

  /** The whole piece of work in one conversation. An empty answer is no result. */
  private async talk(item: ExecRequest, byTalking: WorkByTalking, data?: string): Promise<void> {
    const seat = inWords('Elanous', item.text.slice(0, 80), 'running');
    item.seats = [seat]; item.status = 'running';
    this.store.save(item);
    debug.log('exec-requests', 'by-talking', { id: item.id });
    try {
      const { said, sessionId } = await byTalking(item.text, item.id, data);
      if (this.takenBack(item.id)) return;
      item.session = sessionId;
      if (!said.trim()) throw new Error('the answer was empty');
      this.keepAnswer(item, seat, seat.title, said);
      seat.status = 'done';
    } catch (error) { if (this.takenBack(item.id)) return; seat.status = 'failed'; seat.reason = error instanceof Error ? error.message : String(error); }
    aggregate(item);
    this.store.save(item);
    debug.log('exec-requests', item.status, { id: item.id, results: item.results.length });
  }

  private async execute(id: string, byTalking?: WorkByTalking, data?: string): Promise<void> {
    const item = this.store.get(id);
    if (!item) return;
    // Asked once, before anything is chosen: a guest gets no conversation, no answer of a seat, and only the graphs that were offered.
    const guest = saidByGuest(this.root, item.from), installed = async () => await (this.deps.graphs ?? installedGraphs)();
    if (guest) { byTalking = undefined; item.guest = true; this.store.save(item); }
    if (byTalking && data) return this.talk(item, byTalking, data);
    const graphs = guest ? guestGraphs(this.root, await installed()) : await installed();
    if (this.takenBack(id)) return;
    const road = this.roadOf(id), plan = async () => await (this.deps.plan ?? ((text: string, attachments?: readonly ExecAttachment[], thinking?: Thinking) => planExecRequest(text, { graphs: async () => graphs, attachments, thinking, judge: guest && !graphs.length ? nothingToPlan : this.deps.judge, ...(guest ? { fieldFolder: () => null, ask: ((prompt, tier, how) => askForGuest(prompt, tier, how, undefined, road)) as typeof askForGuest } : {}), at: { root: this.root, ...(item.from ? { from: item.from } : {}) } })))(item.text, item.attachments, thinkingFor(item.from));
    // Whoever gave a conversation along never hears «no graph fits»: what the graphs cannot do as a whole is done there.
    const made = await (byTalking ? plan().catch((error: unknown) => { debug.log('exec-requests', 'plan-failed', { id, error: error instanceof Error ? error.message : String(error) }, { level: 'warn' }); return []; }) : plan());
    if (this.takenBack(id)) return;
    if (guest) { const now = this.store.get(id); if (!now || isOver(now)) return; if (now.note) item.note = now.note; } // its time was over while it was planned
    const plans = guest ? guestPlan(made, graphs, item.text, this.root) : made;
    const byId = new Map(graphs.map(graph => [graph.id, graph]));
    if (plans.length > 0 && plans.every(one => one.said !== undefined)) {
      for (const { seat: name, title, said, output } of plans) {
        const seat: ExecSeat = { ...inWords(name, title, 'done'), graphId: HOUSE_ANSWER, ...(output ? { output } : {}) };
        item.seats.push(seat); this.keepAnswer(item, seat, title, said!); item.summary = said!;
      }
      item.status = 'running'; aggregate(item); this.store.save(item);
      debug.log('exec-requests', 'answered-by-the-house', { id });
      return;
    }
    if (byTalking && !(plans.length && plans.every(one => byId.has(one.graphId) && !one.reason))) return this.talk(item, byTalking);
    // Every clause must be a question — «상황 알려줘? 카드 만들어줘» carries a work item (review r1).
    const clauses = [...item.text.trim().matchAll(/([^?？.!。\n]+)([?？]?)/g)].map(m => ({ body: m[1]!.trim(), asked: m[2] !== '' })).filter(c => c.body);
    const isQuestion = clauses.length > 0 && clauses.every(c => c.asked
      || /(?:알려\s*줘|알려\s*주세요|보여\s*줘|보여\s*주세요|어떻게|무엇|뭐|어떤|언제|누구|질문|인가요|나요|습니까)$/.test(c.body));
    if (!guest && isQuestion && plans.length > 0 && plans.every(plan => !plan.graphId
      && !/\s—\s.+\s필요\s*$/.test(plan.title) && !/\s—\s.+\s필요\s*$/.test(plan.reason ?? '')
      && !/(?:초안|작성|제작|생성|게시|분석|전략|메일|보고서)/.test(plan.title)) && !(item.attachments?.length)) {
      for (const plan of plans) {
        const answered = await (this.deps.answer ?? answerAsSeat)(plan.seat, item.text);
        if (this.takenBack(id)) return;
        if (!answered) {
          item.seats.push({ seat: plan.seat, title: plan.title, status: 'failed', graphId: '', runId: '',
            reason: plan.reason ?? `${plan.seat}: 요청에 맞는 설치된 실행 그래프가 없습니다` });
          continue;
        }
        const seat: ExecSeat = { ...inWords(plan.seat, plan.title, 'done'), ...(plan.output ? { output: plan.output } : {}) };
        item.seats.push(seat);
        this.keepAnswer(item, seat, answered.title, answered.text);
      }
      item.status = 'running';
      aggregate(item);
      this.store.save(item);
      return;
    }
    item.seats = plans.map(plan => ({ seat: plan.seat, title: plan.title, status: plan.reason || !byId.has(plan.graphId) ? 'failed' : 'waiting', graphId: plan.graphId,
      runId: plan.reason || !byId.has(plan.graphId) ? '' : randomUUID(), inputs: plan.inputs, ...(plan.output ? { output: plan.output } : {}), ...(plan.after?.length ? { after: plan.after } : {}),
      ...(plan.reason || !byId.has(plan.graphId) ? { reason: plan.reason ?? `${plan.seat}: 요청에 맞는 설치된 실행 그래프가 없습니다` } : {}) }));
    item.status = 'running';
    for (const seat of item.seats) if (seat.runId) linkGraphRun(this.root, id, seat.runId);
    debug.log('exec-requests', 'planned', { id, seats: item.seats.map(seat => ({ seat: seat.seat, graphId: seat.graphId, status: seat.status })) });
    this.store.save(item);
    // A5b — a seat that needs earlier results waits for them and starts with them in its `context`;
    // seats with nothing to wait for still run together.
    const states: Array<Promise<GraphRunState | null>> = [];
    item.seats.forEach((seat, index) => {
      states[index] = (async (): Promise<GraphRunState | null> => {
        const graph = byId.get(seat.graphId);
        if (!graph || seat.status === 'failed') return null;
        let inputs = seat.inputs;
        if (seat.after?.length) {
          debug.log('exec-requests', 'waiting-on', { id, seat: seat.seat, after: seat.after });
          const earlier = await Promise.all(seat.after.map(j => states[j] ?? Promise.resolve(null)));
          if (this.takenBack(id)) return null;
          const now = this.store.get(id)!;
          const missing = seat.after.filter((j, k) => !earlier[k] || now.seats[j]?.status === 'failed');
          if (missing.length) {
            now.seats[index]!.status = 'failed';
            now.seats[index]!.reason = `${seat.seat}: 앞 자리(${missing.map(j => now.seats[j]?.seat ?? j).join(', ')}) 결과가 없어 진행하지 않았습니다`;
            debug.log('exec-requests', 'seat-status', { id, seat: seat.seat, to: 'failed', reason: 'dependency-failed' });
            aggregate(now); this.store.save(now);
            return null;
          }
          inputs = withPriorResults(seat.inputs, seat.after.map((j, k) => ({ seat: now.seats[j]!, state: earlier[k]! })));
        }
        if (this.takenBack(id)) return null;
        const starting = this.store.get(id)!;
        if (starting.seats[index]!.status === 'failed') return null;
        starting.seats[index]!.status = 'running';
        this.store.save(starting);
        debug.log('exec-requests', 'started', { id, seat: seat.seat, graphId: seat.graphId, runId: seat.runId, ...(seat.after?.length ? { after: seat.after } : {}) });
        debug.log('exec-requests', 'seat-status', { id, seat: seat.seat, from: 'waiting', to: 'running' });
        try {
          const state = await (this.deps.run ?? runGraph)(graph.path, { input: inputs, runId: seat.runId, signal: this.stops.get(id)?.signal, deps: { root: this.root, ...this.modelOf(id, this.store.get(id)?.from, graph) } });
          if (this.takenBack(id)) return null;
          const current = this.store.get(id)!;
          if (current.guest && current.seats[index]!.status === 'failed') return null; // it ended before this came
          syncRun(current, current.seats[index]!, state, this.root);
          holdForHost(current);
          aggregate(current);
          this.store.save(current);
          return current.seats[index]!.status === 'failed' ? null : state;
        } catch (error) {
          if (this.takenBack(id)) return null;
          const current = this.store.get(id)!;
          if (current.guest && current.seats[index]!.status === 'failed') return null;
          current.seats[index]!.status = 'failed';
          current.seats[index]!.reason = error instanceof Error ? error.message : String(error);
          debug.log('exec-requests', 'seat-status', { id, seat: seat.seat, to: 'failed', reason: current.seats[index]!.reason });
          aggregate(current);
          this.store.save(current);
          return null;
        }
      })();
    });
    await Promise.all(states);
    if (this.takenBack(id)) return;
    const finished = this.store.get(id)!;
    aggregate(finished);
    this.store.save(finished);
    if (finished.status === 'done' || finished.status === 'failed') debug.log('exec-requests', finished.status, { id, results: finished.results.length });
  }

  get(id: string): ExecRequest | null {
    const item = this.store.get(id);
    if (!item) return null;
    if (item.status === 'planning' || item.status === 'done' || item.status === 'failed') return item;
    for (const seat of item.seats) {
      // An approved decision triggers a resume; failures are terminal and never retried on reads.
      // A terminal seat is never re-synced from a stale awaiting-approval snapshot.
      if (seat.status === 'done' || seat.status === 'failed' || !seat.runId || !SEGMENT.test(seat.graphId) || !SEGMENT.test(seat.runId)) continue;
      const file = join(this.root, 'graph-runs', seat.graphId, `${seat.runId}.json`);
      if (!existsSync(file)) continue;
      try {
        const state = JSON.parse(readFileSync(file, 'utf8')) as GraphRunState;
        if (state.graphId !== seat.graphId || state.runId !== seat.runId) continue;
        syncRun(item, seat, state, this.root);
        if (state.status === 'awaiting-approval' && state.pending && !state.pending.decision) {
          const decision = `${file}.${state.path.length}.decision.json`;
          if (existsSync(decision)) {
            item.approvals = item.approvals.filter(a => a.runId !== seat.runId);
            const key = `${seat.graphId}/${seat.runId}`;
            if (!active.has(key)) {
              active.add(key);
              const launch = async () => { await this.timed(id, async () => {
                try {
                  const graphs = await (this.deps.graphs ?? installedGraphs)();
                  const graph = graphs.find(candidate => candidate.id === seat.graphId);
                  if (!graph || (item.guest && !onlyAsksAndKeeps(graph.path))) throw new Error('설치된 그래프가 없습니다');
                  if (this.takenBack(id)) return;
                  const resumed = await (this.deps.run ?? runGraph)(graph.path, { resumeRunId: seat.runId, signal: this.stops.get(id)?.signal, deps: { root: this.root, ...this.modelOf(item.id, item.from, graph) } });
                  if (this.takenBack(id)) return;
                  const current = this.store.get(id);
                  const target = current?.seats.find(s => s.runId === seat.runId);
                  if (current && target && !(current.guest && target.status === 'failed')) { syncRun(current, target, resumed, this.root); aggregate(current); this.store.save(current); }
                } catch (error) {
                  if (this.takenBack(id)) return;
                  const reason = error instanceof Error ? error.message : String(error);
                  const current = this.store.get(id);
                  const target = current?.seats.find(s => s.graphId === seat.graphId && s.runId === seat.runId);
                  if (current && target && target.status !== 'done' && !(current.guest && target.status === 'failed')) {
                    target.status = 'failed';
                    target.reason = `그래프 재개 실패: ${reason}`;
                    current.approvals = current.approvals.filter(a => a.graphId !== seat.graphId || a.runId !== seat.runId);
                    aggregate(current);
                    this.store.save(current);
                    debug.log('exec-requests', 'seat-status', { id, seat: seat.seat, to: 'failed', reason: target.reason });
                  }
                  debug.log('exec-requests', 'failed', { id, seat: seat.seat, reason });
                } finally { active.delete(key); }
              }); this.noMoreStop(id); };
              void launch();
            }
          }
        }
      } catch (error) { debug.log('exec-requests', 'failed', { id, seat: seat.seat, reason: String(error) }); }
    }
    const current = this.store.get(id) ?? item;
    for (const seat of item.seats) {
      const target = current.seats.find(candidate => candidate.runId && candidate.runId === seat.runId);
      if (target && target.status !== 'done' && target.status !== 'failed') {
        target.status = seat.status;
        if (seat.reason) target.reason = seat.reason;
      }
    }
    const approvals = new Map(current.approvals.map(approval => [`${approval.graphId}/${approval.runId}`, approval]));
    for (const approval of item.approvals) approvals.set(`${approval.graphId}/${approval.runId}`, approval);
    current.approvals = [...approvals.values()].filter(approval => {
      const seat = current.seats.find(candidate => candidate.graphId === approval.graphId && candidate.runId === approval.runId);
      if (!seat || seat.status === 'done' || seat.status === 'failed') return false;
      const file = join(this.root, 'graph-runs', approval.graphId, `${approval.runId}.json`);
      try {
        const state = JSON.parse(readFileSync(file, 'utf8')) as GraphRunState;
        return state.status === 'awaiting-approval' && !!state.pending && !state.pending.decision
          && !existsSync(`${file}.${state.path.length}.decision.json`);
      } catch { return false; }
    });
    if (approvals.size > 0 && current.approvals.length === 0 && current.status === 'running') execApprovalAnswered(id);
    for (const result of item.results) {
      if (!current.results.some(existing => existing.url === result.url)) current.results.push(result);
    }
    if (item.summary && !current.summary) current.summary = item.summary;
    aggregate(current);
    this.store.save(current);
    return current;
  }

  file(id: string, name: string): string | null {
    // Artifact names may contain spaces and Unicode; only a single safe path component is accepted.
    if (!name || name === '.' || name === '..' || name !== basename(name) || /[\\/\x00-\x1f\x7f]/.test(name)) return null;
    const item = this.get(id);
    const result = item?.results.find(entry => entry.url === `/v1/exec-requests/${id}/files/${encodeURIComponent(name)}`);
    if (!result) return null;
    const seat = item!.seats.find(entry => name.startsWith(`${entry.runId}--`) && entry.seat === result.seat);
    if (!seat) return null;
    try {
      const state = JSON.parse(readFileSync(join(this.root, 'graph-runs', seat.graphId, `${seat.runId}.json`), 'utf8')) as GraphRunState;
      if (state.graphId !== seat.graphId || state.runId !== seat.runId) return null;
      for (const node of state.nodes ?? []) {
        const output = lastJsonObject(node.output);
        if (!output) continue;
        for (const entry of Array.isArray(output.artifacts) ? output.artifacts : [output]) {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
          const artifact = entry as Record<string, unknown>;
          const candidate = fileCandidate(artifact);
          if (typeof candidate !== 'string') continue;
          const path = safeFile(candidate, this.root, seat.graphId, seat.runId);
          if (path && fileName(path, seat.runId) === name) return path;
        }
      }
      const text = safeFile(join(this.root, 'graph-runs', seat.graphId, `${seat.runId}.json.artifacts`, TEXT_RESULT_NAME), this.root, seat.graphId, seat.runId);
      if (text && fileName(text, seat.runId) === name) return text;
    } catch { return null; }
    return null;
  }
}

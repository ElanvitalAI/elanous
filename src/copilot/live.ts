// COPILOT-GOAL-CONDUCTOR slice 2 — the live ports of graphs/work/copilot-goal.yaml (no shadow: every port acts).
//   brain      src/loop-agent/role-llm.ts roleLlm(clarify.llm_role) — the Elanous brain layer (usage rows · spend gate · fallback)
//   elanous    `eln agent --json --stream-events [--session <id>] <brief>` in the folder — the Elanous body; a retry continues its session (steer)
//   external   `eln mission run --agent codex|claude|agy --prompt-file … --out …` in the folder — the mission door drives each CLI
//              over its structured adapter (codex exec --json · claude -p stream-json · agy ACP); its worker-event ledger
//              (`agent-missions/<id>.worker-events.jsonl` · agy `<id>.hand-events.jsonl`) streams into pane messages as it grows
//   supply     `eln usage --json` — % left in each provider's subscription window (max over accounts · unknown = null)
//   card       `eln decisions raise` (category scope · options a = answer / b = wait) → `eln decisions show <id> --json` until decided
//   folder     src/copilot/folder.ts (snapshot diff · checks · previews · no git)
// The eln argv is THIS process's own entry, so a tree universe never calls the installed eln.
import { createInterface } from 'node:readline';
import { execFile } from 'node:child_process';
import { effectiveInstanceRoot, prodInstanceRoot, sameInstanceRoot } from '../instance/resolve.js';
import { elanousInvocation } from '../instance/spawn-elanous.js';
import { accessSync, appendFileSync, constants as fsConstants, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import type { AgentCliEventRow } from '../worker/agent-cli-events.js';
import type { WorkerEvent } from '../worker/contract.js';
import { debug } from '../debug/log.js';
import type { CopilotAnswerHere } from './ask-here.js';
import { COPILOT_BODIES, type CopilotBodyId } from './events.js';
import { folderPreview, folderFinishPages, folderReadText, folderRunCommand, folderSnapshot, folderWorld } from './folder.js';
import { checkOpenListHere } from '../works/open-list-check.js';
import { expandHome, type CopilotPolicy, type OutcomeRow } from './goal.js';
import type { CopilotPorts, HumanCard, PartRunRequest, PartRunResult } from './graph.js';

export function runArgv(argv: readonly string[], cwd: string, timeoutMs: number, signal?: AbortSignal, extraEnv?: Readonly<Record<string, string>>, onStdoutLine?: (line: string) => void): Promise<{ ok: boolean; code: number; out: string }> {
  return new Promise((resolve) => {
    // the child stays in THIS universe (ELANOUS_STATE_DIR stamp · config follows it): a daemon or CLI on a test universe never
    // drives its bodies, cards and usage reads in the operational one (12-04 mbp: `eln agent` in a plain folder fell to prod)
    const child = execFile(argv[0]!, argv.slice(1), { cwd, env: { ...elanousInvocation([], { cwd }).env, ...(extraEnv ?? {}) }, maxBuffer: 64 << 20, killSignal: 'SIGINT', ...(timeoutMs > 0 ? { timeout: timeoutMs } : {}), ...(signal ? { signal } : {}) }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : (err as { killed?: boolean }).killed ? 124 : 1) : 0;
      resolve({ ok: !err, code, out: `${String(stdout)}${stderr ? `\n${String(stderr)}` : ''}`.trim() });
    });
    if (onStdoutLine && child.stdout) createInterface({ input: child.stdout }).on('line', onStdoutLine);
  });
}

const lastJson = (out: string, accept: (row: Record<string, unknown>) => boolean = () => true): Record<string, unknown> | null => {
  for (const line of out.split('\n').reverse()) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try { const j = JSON.parse(t) as unknown; if (j && typeof j === 'object' && !Array.isArray(j) && accept(j as Record<string, unknown>)) return j as Record<string, unknown>; } catch { /* next */ }
  }
  try { const j = JSON.parse(out.slice(out.indexOf('{'))) as unknown; return isRec(j) && accept(j) ? j : null; } catch { return null; }
};

/** `eln usage --json` rows → % left per body (max over a provider's accounts with an available subscription window). */
const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function supplyFromUsage(report: unknown, policy: CopilotPolicy): Partial<Record<CopilotBodyId, number | null>> {
  const rows = report && typeof report === 'object' && Array.isArray((report as { rows?: unknown }).rows) ? (report as { rows: unknown[] }).rows : [];
  const out: Partial<Record<CopilotBodyId, number | null>> = {};
  for (const [body, b] of Object.entries(policy.bodies) as [CopilotBodyId, CopilotPolicy['bodies'][CopilotBodyId]][]) {
    if (!b.supply) { out[body] = null; continue; }
    const left = rows.flatMap((r) => {
      const row = r as { provider?: unknown; subscription?: { status?: unknown; remainingPercent?: unknown } };
      return row.provider === b.supply && row.subscription?.status === 'available' && typeof row.subscription.remainingPercent === 'number' ? [row.subscription.remainingPercent] : [];
    });
    out[body] = left.length ? Math.max(...left) : null;
  }
  return out;
}

/** One agy hand-event ledger row → worker events (tool calls · plan / message text as progress). */
export function agyRowEvents(row: Record<string, unknown>): WorkerEvent[] {
  const kind = typeof row.kind === 'string' ? row.kind : '';
  const p = row.payload && typeof row.payload === 'object' ? row.payload as Record<string, unknown> : {};
  const name = typeof p.title === 'string' ? p.title : typeof p.name === 'string' ? p.name : typeof p.toolName === 'string' ? p.toolName : 'tool';
  if (/^tool\./.test(kind)) return [{ kind: 'tool', name, phase: /start|call/.test(kind) ? 'start' : 'end' }];
  const text = typeof p.text === 'string' ? p.text : typeof p.message === 'string' ? p.message : '';
  return text.trim() ? [{ kind: 'output', stream: 'stdout', text }] : [];
}

function readJsonl(path: string, from: number): { rows: Record<string, unknown>[]; next: number } {
  if (!existsSync(path)) return { rows: [], next: from };
  const lines = readFileSync(path, 'utf8').split('\n').filter((l) => l.trim());
  const rows: Record<string, unknown>[] = [];
  for (const l of lines.slice(from)) { try { rows.push(JSON.parse(l) as Record<string, unknown>); } catch { /* skip */ } }
  return { rows, next: lines.length };
}

/** One line of the note for each question; a single line answers them all. */
export function answersOf(questions: readonly string[], note: string): Readonly<Record<string, string>> {
  const lines = note.split('\n').map((l) => l.replace(/^\s*\d+\)\s*/, '').trim()).filter(Boolean);
  return Object.fromEntries(questions.map((q, i) => [q, lines[i] ?? lines.join(' ')]));
}

export interface LiveCopilotOptions {
  readonly policy: CopilotPolicy;
  /** argv prefix for «eln …» (default: this process's own entry). */
  readonly eln?: readonly string[];
  /** Bodies installed here that nobody is signed in to (default: each program's own answer). */
  readonly signedOut?: (ids: readonly CopilotBodyId[]) => Promise<readonly CopilotBodyId[]>;
  /** The universe state root (mission ledger · events · previews). */
  readonly stateRoot: string;
  readonly signal?: AbortSignal;
  readonly pollMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Brain override (tests) — default roleLlm(clarify.llm_role). */
  readonly llm?: (system: string, user: string) => Promise<string>;
  /** PATH to probe for installed bodies (default process.env.PATH) */
  readonly pathEnv?: string;
  /** Where a question goes when this computer keeps no decision ledger (no headquarters): the chat that started the run. */
  readonly askHere?: CopilotAnswerHere;
}

export function selfEln(): string[] {
  const entry = process.argv[1];
  const base = entry ? [process.execPath, entry] : ['eln'];
  // A test universe is named explicitly: the bodies run in the goal folder, where a bare --test finds no git tree, and the
  // universe stamp alone is not the whole --test (12-04 mbp: `eln agent` under ELANOUS_STATE_DIR alone took the fleet's codex
  // owner mirror and failed; with --test=<root> it answered).
  const root = effectiveInstanceRoot();
  return sameInstanceRoot(root, prodInstanceRoot()) ? base : [...base, `--test=${root}`];
}

/** Bodies installed here: policy bodies.<id>.bin found executable on PATH (a body without bin counts as present). On Windows a
 *  command is a file with an extension (eln.cmd · codex.exe): the bare name alone found no body there, so no goal could start. */
export function presentBodies(policy: CopilotPolicy, pathEnv: string, win = process.platform === 'win32'): CopilotBodyId[] {
  const dirs = pathEnv.split(win ? ';' : delimiter).filter(Boolean);
  const names = (bin: string): string[] => (win ? ['.com', '.exe', '.bat', '.cmd'].map((ext) => bin + ext) : [bin]);
  const onPath = (bin: string): boolean => dirs.some((d) => names(bin).some((n) => { try { accessSync(join(d, n), fsConstants.X_OK); return true; } catch { return false; } }));
  return COPILOT_BODIES.filter((b) => { const bin = policy.bodies[b].bin; return !bin || onPath(bin); });
}

/** The AI programs here that say nobody is signed in to them: they get no work (GOAL-ONLY-SIGNED-IN-AI). «Not known» stays in — only a clear
 *  «no» takes a body out. agy is not asked: it has no such answer, only a slow one that uses the plan. */
export async function signedOutBodies(ids: readonly CopilotBodyId[], ask?: (id: 'codex' | 'claude') => Promise<boolean | null>): Promise<CopilotBodyId[]> {
  const kit = ask ? null : await import('../onboarding/subscription-sign-in.js');
  const { timeoutMs } = kit ? { timeoutMs: kit.loadSubscriptionSignInPolicy().timeouts.status } : { timeoutMs: 0 };
  const live = async (id: 'codex' | 'claude'): Promise<boolean | null> => {
    if (id !== 'codex') return (await kit!.detectVendor(id)).signedIn;
    const bin = kit!.findOnPath('codex');
    if (bin) {
      const said = await kit!.defaultCapture(bin, ['login', 'status'], timeoutMs);
      if (said.status === null) return null;
      if (said.status === 0) return true; // it ends with 1 when nobody is signed in; the words go to stderr in some versions
    }
    return (await kit!.detectVendor('codex')).signedIn; // Elanous' own ChatGPT sign-in counts too
  };
  const out = await Promise.all(ids.map(async (id) => {
    if (id !== 'codex' && id !== 'claude') return false;
    try { return await (ask ?? live)(id) === false; } catch { return false; }
  }));
  return ids.filter((_, i) => out[i]);
}

/** The ledger's fence on a computer that knows no headquarters (hq/hq.ts · msg/ledger-write-hq-guard.ts). A headquarters computer whose
 *  ledger failed for another reason is not this case: the failure is said. */
const NO_HEADQUARTERS = /본부는 unknown gen unknown/u;

export function liveCopilotPorts(o: LiveCopilotOptions): CopilotPorts {
  const { policy, stateRoot } = o;
  const eln = o.eln ?? selfEln();
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pollMs = o.pollMs ?? 3000; // not-policy: ledger poll cadence while a mission runs
  const run = (args: readonly string[], cwd: string, timeoutMs = 0, env?: Readonly<Record<string, string>>) => runArgv([...eln, ...args], cwd, timeoutMs, o.signal, env);

  const runElanous = async (req: PartRunRequest, onEvent: (e: WorkerEvent) => void): Promise<PartRunResult> => {
    const args = ['agent', '--json', '--stream-events', ...(req.session ? ['--session', req.session] : []), req.brief];
    const signal = o.signal && req.signal ? AbortSignal.any([o.signal, req.signal]) : o.signal ?? req.signal;
    const r = await runArgv([...eln, ...args], req.workdir, req.timeoutMs, signal, req.env, (line) => {
      const event = lastJson(line)?.workerEvent as AgentCliEventRow['workerEvent'] | undefined;
      if (event?.kind === 'tool' && typeof event.name === 'string' && (event.phase === 'start' || event.phase === 'end')) onEvent(event);
      if (event?.kind === 'output' && event.stream === 'stdout' && typeof event.text === 'string') onEvent(event);
    });
    const j = lastJson(r.out, (row) => !('workerEvent' in row));
    const reply = typeof j?.reply === 'string' ? j.reply
      : r.out.split('\n').filter((line) => !line.startsWith('{"workerEvent":')).join('\n').slice(-2000);
    return { ended: r.code === 124 ? 'timeout' : r.ok && j ? 'ok' : 'error', via: 'native', text: reply, turns: 1, asks: [],
      session: typeof j?.sessionId === 'string' ? j.sessionId : req.session };
  };

  const runMission = async (req: PartRunRequest, onEvent: (e: WorkerEvent) => void): Promise<PartRunResult> => {
    const scratch = join(req.workdir, '.elanous-copilot');
    mkdirSync(scratch, { recursive: true });
    const promptFile = join(scratch, `${req.part.id}-${req.body}-${req.attempt}.prompt.md`);
    const outFile = join(scratch, `${req.part.id}-${req.body}-${req.attempt}.out.md`);
    writeFileSync(promptFile, req.brief);
    const started = await run(['mission', 'run', '--agent', req.body, '--prompt-file', promptFile, '--out', outFile, '--json'], req.workdir, 120_000, req.env);
    const id = lastJson(started.out)?.missionId;
    if (typeof id !== 'string') return { ended: 'error', via: req.via, text: `mission did not start: ${started.out.slice(-400)}`, turns: 0, asks: [], session: null };
    const worker = join(stateRoot, 'agent-missions', `${id}.worker-events.jsonl`);
    const hand = join(stateRoot, 'agent-missions', `${id}.hand-events.jsonl`);
    let wAt = 0; let hAt = 0; let turns = 0;
    const drain = (): void => {
      const w = readJsonl(worker, wAt); wAt = w.next;
      for (const row of w.rows) { const ev = row.event as WorkerEvent | undefined; if (ev && typeof ev === 'object') { if (ev.kind === 'tool' && ev.phase === 'start') turns += 1; onEvent(ev); } }
      const h = readJsonl(hand, hAt); hAt = h.next;
      for (const row of h.rows) for (const ev of agyRowEvents(row)) { if (ev.kind === 'tool' && ev.phase === 'start') turns += 1; onEvent(ev); }
    };
    const deadline = Date.now() + req.timeoutMs;
    for (;;) {
      drain();
      const s = lastJson((await run(['mission', 'status', id, '--json'], req.workdir, 60_000)).out);
      // `eln mission status --json`: status done|failed|cancelled|running… ⊕ workerState.state (the worker contract) — the contract wins
      const status = typeof s?.status === 'string' ? s.status : 'unknown';
      const wsRaw = s?.workerState;
      const ws = isRec(wsRaw) && typeof wsRaw.state === 'string' ? wsRaw.state : null;
      const finished = ws ? ws === 'done' || ws === 'failed' : !['running', 'unknown', 'queued', 'starting'].includes(status);
      if (finished) {
        const ok = ws === 'done' || status === 'done' || status === 'completed';
        drain();
        const body = typeof s?.result === 'string' ? s.result : typeof s?.body === 'string' ? s.body : typeof s?.error === 'string' ? s.error : '';
        // a mission whose structured adapter was not available ran over the PTY door — the worker ledger says so
        const pty = existsSync(worker) && /"via":"pty"|agent-mission pty/.test(readFileSync(worker, 'utf8'));
        // HETERO-BODY-SIGNIN-FALLBACK: a finished part counts at least one turn (parity) · a FAILED one keeps its real tool-turn count —
        // 0 = the body CLI died at its own start (12-06 msb1: claude «session has expired» · agy «Authentication required»), which is
        // what lets handler:body read it as the body's sign-in and hand the node to the next body instead of failing it
        return { ended: ok ? 'ok' : status === 'timeout' ? 'timeout' : 'error', via: pty ? 'pty' : req.via, text: body, turns: ok ? Math.max(1, turns) : turns, asks: [], session: id };
      }
      if (Date.now() > deadline || o.signal?.aborted) {
        await run(['mission', 'cancel', id], req.workdir, 60_000);
        return { ended: 'timeout', via: req.via, text: `mission ${id} cancelled at the part timeout`, turns, asks: [], session: id };
      }
      await sleep(pollMs);
    }
  };

  const outcomesPath = expandHome(policy.assign.outcomesLedger);
  return {
    policy,
    llm: o.llm ?? (async (system, user) => {
      const { roleLlm } = await import('../loop-agent/role-llm.js');
      const llm = roleLlm(policy.clarify.llmRole, { maxTokens: policy.clarify.maxTokens, site: 'copilot-goal', timeoutMs: policy.clarify.timeoutMs });
      if (!llm) throw new Error(`no brain for role ${policy.clarify.llmRole} (user-config roles)`);
      return (await llm.complete(system, user)).text;
    }),
    world: (w) => folderWorld(w, policy),
    // the Elanous body is this process's own entry (selfEln), so it is here even when PATH has no eln yet (the app right after a first install)
    present: async () => {
      const here = presentBodies(policy, o.pathEnv ?? process.env.PATH ?? '');
      const out = await (o.signedOut ?? signedOutBodies)(here);
      if (out.length) debug.log('copilot.live', 'not-signed-in', { bodies: out });
      const found = here.filter((id) => !out.includes(id));
      return o.eln || found.includes('elanous') ? found : [...found, 'elanous'];
    },
    supply: async () => {
      const r = await run(['usage', '--json'], process.cwd(), 60_000);
      return supplyFromUsage(lastJson(r.out) ?? (() => { try { return JSON.parse(r.out) as unknown; } catch { return null; } })(), policy);
    },
    outcomes: () => {
      if (!existsSync(outcomesPath)) return [];
      return readFileSync(outcomesPath, 'utf8').split('\n').flatMap((l) => { try { const j = JSON.parse(l) as OutcomeRow; return j && typeof j.body === 'string' ? [j] : []; } catch { return []; } });
    },
    recordOutcomes: (rows) => {
      mkdirSync(dirname(outcomesPath), { recursive: true });
      const at = new Date().toISOString();
      appendFileSync(outcomesPath, rows.map((r) => JSON.stringify({ ...r, at })).join('\n') + '\n');
    },
    snapshot: (w) => folderSnapshot(w, policy),
    readText: folderReadText,
    finishPages: folderFinishPages,
    runCommand: folderRunCommand,
    preview: (w, p, runId) => folderPreview(stateRoot, w, p, runId),
    openList: checkOpenListHere,
    runPart: (req, onEvent) => (req.body === 'elanous' ? runElanous(req, onEvent) : runMission(req, onEvent)),
    askHuman: async (card: HumanCard, onRaised) => {
      const q = card.questions.map((x, i) => `${i + 1}) ${x}`).join(' ');
      const r = await run(['decisions', 'raise', '--json', '--agent', 'copilot', '--title', card.title.slice(0, 200), '--category', 'scope',
        '--s', 'a copilot goal is running', '--c', card.why, '--q', q.slice(0, 1500),
        '--a', 'answer every question in the note (one line each) → the copilot continues with it',
        '--option', 'a=Answer in the note:the copilot continues with the answers',
        '--option', 'b=Not now:the copilot stops and waits (needs-you)',
        '--recommend', 'a', '--why', 'the folder does not hold this and no body can decide it',
        '--pending-question', `근거: ${card.why}\n무엇이 바뀌나: 답이 들어가면 코파일럿이 그 답으로 이어 간다\n기본값 시 결과: 코파일럿은 멈추고 기다린다(needs-you)`,
        '--no-xcheck', 'copilot-goal graph card'], process.cwd(), 60_000);
      const id = lastJson(r.out)?.id;
      if (!r.ok && NO_HEADQUARTERS.test(r.out) && o.askHere && card.aboutTheWork) {
        debug.log('copilot.live', 'asks-in-the-chat', { why: (r.out.split('\n').at(-1) ?? '').slice(0, 200) });
        const got = await o.askHere(onRaised, o.signal, policy.human.waitMs);
        return got.note === null ? { answered: false, card: got.card, answers: {} } : { answered: true, card: got.card, answers: answersOf(card.questions, got.note) };
      }
      if (!r.ok || typeof id !== 'string') throw new Error(`decision card not raised: ${r.out.split('\n').find((l) => l.startsWith('error:')) ?? r.out.split('\n').at(-1) ?? ''}`);
      onRaised(id);
      const until = Date.now() + policy.human.waitMs;
      while (Date.now() < until && !o.signal?.aborted) {
        const s = lastJson((await run(['decisions', 'show', id, '--json'], process.cwd(), 60_000)).out);
        if (s?.status === 'decided') {
          if (s.choice !== 'a') return { answered: false, card: id, answers: {} };
          const note = typeof s.note === 'string' ? s.note : '';
          return { answered: true, card: id, answers: answersOf(card.questions, note) };
        }
        if (s?.status === 'withdrawn') break;
        await sleep(Math.max(pollMs, 10_000)); // not-policy: card poll ≥ 10 s
      }
      return { answered: false, card: id, answers: {} };
    },
  };
}

// HQ-QUESTION-DOES-NOT-HOLD — the fence question for a process that must not stand still. `hqFenceDecision` runs ssh and waits for it; in the server that held up
// every phone, page and terminal (12-30 16:02:57: 23.8 s, called before a request to the codex subscription). Here ssh is a child nobody waits for, requests that
// come together share one question, and the server asks again before its answer is old.
// What is kept is what was READ, never the decision: each use judges it again with the clock, the local state and the write freeze of that moment
// (hq.ts judgeFence, lease.ts decideFence). A reading is used for `fresh_sec` at most and never past the end of the lease in it; then no answer = no use.
// 세 얼굴: 관측 = `hq.fence` lines with `waitedMs` and `answerAgeSec` ⊕ `hq.fence asked` · 판단 근거 = lease.ts decideFence · 수복과 인계 = the next question; the arbiter promotes.
import { spawn } from 'node:child_process';
import policy from '../../graphs/policies/hq-fence-answer.yaml';
import { judgeFence, fenceQuestion, useFenceMemory, type FenceDecision, type FenceReading, type HqDeps } from './hq.js';
import type { HqFenceRole } from '../user-config/types.js';
import { SSH_ARGS, bashLine } from './lease.js';

export interface FenceAnswerPolicy { readonly fresh_sec: number; readonly renew_sec: number; readonly limit_sec: number; readonly standby_after_sec: number }
/** Runs one script on a host and never blocks. `signal` ends it. */
export type AskHost = (host: string, script: string, signal: AbortSignal) => Promise<{ status: number | null; stdout: string }>;
export interface FenceAnswerDeps { readonly hq?: HqDeps; readonly policy?: FenceAnswerPolicy; readonly ask?: AskHost }

/** The same command as lease.ts defaultSshRunner (batch mode, strict host key); `local` = the arbiter asks itself. */
export const askOverSsh: AskHost = (host, script, signal) => new Promise(done => {
  const [bin, args] = host === 'local' ? ['bash', ['-c', script]] as const : ['ssh', [...SSH_ARGS, host, bashLine(script)]] as const;
  let stdout = '';
  const child = spawn(bin, [...args], { stdio: ['ignore', 'pipe', 'ignore'], env: process.env, signal, killSignal: 'SIGKILL' });
  child.stdout.setEncoding('utf8').on('data', (part: string) => { stdout += part; });
  child.on('error', () => done({ status: null, stdout }));
  child.on('close', status => done({ status, stdout }));
});

const sleep = (sec: number): Promise<void> => new Promise(done => { (setTimeout(done, sec * 1000) as { unref?: () => void }).unref?.(); }); // not-policy: unit conversion

export function createFenceAnswer(deps: FenceAnswerDeps = {}) {
  const p = deps.policy ?? policy as FenceAnswerPolicy, ask = deps.ask ?? askOverSsh;
  let kept: FenceReading | null = null, asking: Promise<FenceReading> | null = null, keeping = false;
  const now = (role: HqFenceRole): FenceDecision => {
    const reading = fresh();
    if (!reading) void question().catch(() => null); // refused now; the next caller finds the answer after a second, not at the next upkeep
    return judgeFence(role, reading, deps.hq);
  };

  const read = async (): Promise<FenceReading> => {
    const q = fenceQuestion(deps.hq), began = performance.now(), askedAt = q.now(), all = new AbortController(), spare = new AbortController();
    const limit = setTimeout(() => all.abort(), p.limit_sec * 1000); // not-policy: unit conversion
    const stop = AbortSignal.any([all.signal, spare.signal]);
    try {
      let known = false;
      const arbiter = ask(q.arbiter, q.arbiterScript, all.signal).then(r => q.parse(r), () => 'unreachable' as const).then(r => { known = r !== 'unreachable'; return r; });
      // wait-reason: an arbiter that answers in time spares the second question (standby_after_sec)
      const standby = !q.standby ? Promise.resolve(undefined) : Promise.race([sleep(p.standby_after_sec), arbiter]).then(async () => {
        if (known) return undefined;
        const r = await ask(q.standby!, q.standbyScript, stop).catch(() => ({ status: null, stdout: '' }));
        return { up: r.status === 0, generation: q.generation(r.stdout) };
      });
      const record = await arbiter;
      if (record !== 'unreachable') spare.abort();
      const reading: FenceReading = { askedAt, record, ...(record === 'unreachable' ? { standby: await standby } : {}) };
      q.arrived(reading, Math.round(performance.now() - began));
      return reading;
    } finally { clearTimeout(limit); }
  };
  /** One question at a time; whoever comes meanwhile gets its answer. */
  const question = (): Promise<FenceReading> => asking ??= read().then(r => { kept = r; return r; }).finally(() => { asking = null; });
  const fresh = (): FenceReading | null => {
    if (!kept) return null;
    const q = fenceQuestion(deps.hq), age = q.now() - kept.askedAt;
    return age >= 0 && age < p.fresh_sec && q.stillStands(kept.record) ? kept : null;
  };

  return {
    /** The decision, without holding the process. Waits only when there is no fresh answer. */
    async decide(role: HqFenceRole): Promise<FenceDecision> {
      const began = performance.now(), reading = fresh() ?? await question();
      return judgeFence(role, reading, deps.hq, { waitedMs: Math.round(performance.now() - began) });
    },
    /** For callers that cannot wait: the fresh answer, else no use now, and one question begins behind it. */
    now,
    /** The server's upkeep: ask now and again before the answer is old, and let synchronous callers read this answer. */
    keep(): { first: Promise<unknown>; stop: () => void } {
      keeping = true; const forget = useFenceMemory(now);
      const first = question().catch(() => null);
      // wait-reason: a new question before the kept answer gets too old (renew_sec)
      void (async () => { await first; while (keeping) { await sleep(p.renew_sec); if (keeping) await question().catch(() => null); } })();
      return { first, stop: () => { keeping = false; forget(); } };
    },
  };
}

let shared: ReturnType<typeof createFenceAnswer> | null = null;
/** The one answer of this process. */
export const hqFenceAnswer = (): ReturnType<typeof createFenceAnswer> => shared ??= createFenceAnswer();

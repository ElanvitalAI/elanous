import { recordGeneratedMedia } from '../design/genjob-media-ref.js';

export type GenPhase = { state: 'queued' | 'running' } | { state: 'stopped' | 'unknown'; began?: string } | { state: 'done'; resultId: string } | { state: 'failed'; why: string };
export interface GenProvider {
  name: string;
  submit(input: Record<string, unknown>, options: Record<string, unknown>): Promise<{ jobId: string }>;
  poll(jobId: string): Promise<GenPhase>;
  fetch(resultId: string): Promise<{ bytes: Uint8Array; mime: string }>;
  cost(jobId: string): Promise<{ usd: number | null; credits: number | null; payer: string }>;
}
export interface GenPorts {
  now(): number;
  sleep(ms: number): Promise<void>;
  store(bytes: Uint8Array, mime: string): Promise<{ mediaRef: string }>;
  ledger: {
    load(key: string): { provider: string; jobId: string } | null;
    save(key: string, row: { provider: string; jobId: string }): void;
    clear(key: string): void;
  };
  log(row: { provider: string; phase: string; usd: number | null }): void;
}
export type GenOutcome =
  | { exit: 'done'; mediaRef: string; provider: string; cost: { usd: number | null; credits: number | null; payer: string } }
  /** The provider is still making it: the job number is kept, the next call asks that job again. */
  | { exit: 'still-running'; why: string; provider: string; tried: string[] }
  | { exit: 'rework' | 'needs-human' | 'failed'; why: string; tried: string[] };

/** A provider throws this from submit() only when it said no. Any other error leaves open whether the order was taken. */
export class SubmitRefused extends Error {}

export function resumeFromEvent(event: { jobId: string }, ledger: GenPorts['ledger'], key: string): boolean {
  return ledger.load(key)?.jobId === event.jobId;
}

const TIMED_OUT = 'Provider timed out';

async function pollWithin(provider: GenProvider, jobId: string, ms: number): Promise<GenPhase> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      provider.poll(jobId),
      // A poll that never answers ends at the job's own deadline.
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(TIMED_OUT)), ms); }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function runGenJob(req: { key: string; input: Record<string, unknown>; options: Record<string, unknown>; providers: readonly GenProvider[]; pollMs: number; timeoutMs: number; design?: { projectRoot: string; boardId: string; frameId: string } }, ports: GenPorts): Promise<GenOutcome> {
  if (!(req.pollMs > 0) || !(req.timeoutMs >= 0)) return { exit: 'failed', why: 'Invalid polling interval or timeout', tried: [] };
  const saved = ports.ledger.load(req.key);
  const start = saved ? req.providers.findIndex(provider => provider.name === saved.provider) : 0;
  if (start < 0) return { exit: 'needs-human', why: 'Saved provider is unavailable', tried: [saved!.provider] };
  // An order was sent and its answer never came. Ordering again could pay twice, so a person looks first.
  const unknown = (provider: string, tried: string[]): GenOutcome => ({ exit: 'needs-human', why: `${provider} may have taken the order. Check there before ordering again.`, tried });
  if (saved && !saved.jobId) return unknown(saved.provider, [saved.provider]);
  const tried: string[] = [];
  let why = 'No providers available';
  for (const provider of req.providers.slice(start)) {
    tried.push(provider.name);
    let jobId = saved?.provider === provider.name ? saved.jobId : '';
    if (!jobId) {
      ports.ledger.save(req.key, { provider: provider.name, jobId: '' });   // sent, not answered yet
      try { jobId = (await provider.submit(req.input, req.options)).jobId; }
      catch (error) {
        if (!(error instanceof SubmitRefused)) return unknown(provider.name, tried);
        why = error.message;
        ports.log({ provider: provider.name, phase: 'rework', usd: null });
        ports.ledger.clear(req.key);
        continue;
      }
      if (!jobId) return unknown(provider.name, tried);
      ports.ledger.save(req.key, { provider: provider.name, jobId });
      ports.log({ provider: provider.name, phase: 'submitted', usd: null });
    }
    const still = (): GenOutcome => ({ exit: 'still-running', why: 'The provider is still making it', provider: provider.name, tried });
    const deadline = ports.now() + req.timeoutMs;
    while (true) {
      let phase: GenPhase;
      // One unread answer is not a failed job: asking another provider now would pay twice.
      try { phase = await pollWithin(provider, jobId, Math.max(0, deadline - ports.now())); }
      catch (error) {
        if ((error instanceof Error && error.message === TIMED_OUT) || ports.now() >= deadline) return still();
        // The provider is asked again at its own pace.
        await ports.sleep(Math.min(req.pollMs, deadline - ports.now()));
        continue;
      }
      ports.log({ provider: provider.name, phase: phase.state, usd: null });
      if (phase.state === 'stopped' || phase.state === 'unknown') return { exit: 'needs-human', why: phase.state === 'stopped' ? 'Stopped. Make it again?' : 'Order status is not known.', tried };
      if (phase.state === 'failed') { why = phase.why; break; }
      if (phase.state === 'done') {
        let mediaRef: string;
        try {
          const result = await provider.fetch(phase.resultId);
          if (result.bytes.byteLength === 0) throw new Error('Provider returned an empty file');
          mediaRef = (await ports.store(result.bytes, result.mime)).mediaRef;
          if (req.design) recordGeneratedMedia(req.design.projectRoot, { boardId: req.design.boardId, frameId: req.design.frameId, mediaRef, provider: provider.name });
        }
        // The work is made and paid for. The saved job stays, so the next run fetches it and buys nothing.
        catch (error) { return { exit: 'needs-human', why: `The result is ready but could not be kept: ${error instanceof Error ? error.message : String(error)}`, tried }; }
        let cost: { usd: number | null; credits: number | null; payer: string };
        try { cost = await provider.cost(jobId); } catch { cost = { usd: null, credits: null, payer: 'unknown' }; }
        ports.log({ provider: provider.name, phase: cost.usd === null ? 'cost not told' : 'cost', usd: cost.usd });
        ports.ledger.clear(req.key);
        return { exit: 'done', mediaRef, provider: provider.name, cost };
      }
      const remaining = deadline - ports.now();
      if (remaining <= 0) return still();
      // The provider is asked again at its own pace, never past the deadline.
      await ports.sleep(Math.min(req.pollMs, remaining));
    }
    ports.log({ provider: provider.name, phase: 'rework', usd: null });
    ports.ledger.clear(req.key);
  }
  return { exit: 'needs-human', why, tried };
}

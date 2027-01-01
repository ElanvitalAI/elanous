import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';
import { pickVideoSeat, recoverVideoOnSeat, runVideoOnSeat, seatsFile } from '../../kit/compute-grant/client.js';
import { registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration, type GraphCapabilityRegistry } from '../capabilities.js';
import { runGenJob, SubmitRefused, type GenPorts, type GenProvider } from '../gen-job.js';

/** The seat's price is not available before ordering; the editor must say so. */
export function seatVideoProvider(root: string, transport?: (url: string, init?: RequestInit) => Promise<Response>): GenProvider {
  const outDir = join(root, 'video-generation', 'provider');
  const cost = { usd: null, credits: null, payer: 'seat' };
  const seatPath = seatsFile(root);
  return {
    name: 'video-seat',
    async submit(input) {
      if (typeof input.ask !== 'string' || !input.ask.trim() || typeof input.imagePath !== 'string' || !input.imagePath.trim()) throw new SubmitRefused('A video prompt and image path are required');
      if (!pickVideoSeat(seatPath).seat) throw new SubmitRefused('Connect a video compute seat');
      let imagePath: string;
      try {
        const base = realpathSync(root);
        imagePath = realpathSync(join(base, input.imagePath));
        const sub = relative(base, imagePath);
        if (!sub || sub.startsWith('..') || isAbsolute(sub) || !statSync(imagePath).isFile()) throw new Error();
      } catch { throw new SubmitRefused('Image must be a file inside the instance workspace'); }
      const result = await runVideoOnSeat({ seatsPath: seatPath, outDir, prompt: input.ask, imagePath, seconds: 5, fetch: transport });
      if (!result.ok) {
        if (result.requestId) return { jobId: `request:${result.requestId}` };
        // The relay might have taken the order even if its answer was lost.
        throw new Error(result.message);
      }
      return { jobId: `file:${result.mp4Path}` };
    },
    async poll(jobId) {
      if (jobId.startsWith('file:')) return { state: 'done', resultId: jobId };
      if (!jobId.startsWith('request:')) return { state: 'unknown' };
      const result = await recoverVideoOnSeat({ seatsPath: seatPath, outDir, requestId: jobId.slice(8), fetch: transport });
      if (result.ok) return { state: 'done', resultId: `file:${result.mp4Path}` };
      return { state: result.refusal === 'pending' ? 'running' : 'unknown' };
    },
    async fetch(resultId) {
      if (!resultId.startsWith(`file:${outDir}/`)) throw new Error('Invalid video result');
      return { bytes: readFileSync(resultId.slice(5)), mime: 'video/mp4' };
    },
    async cost() { return cost; },
  };
}

export function registerVideoGenJob(registry: GraphCapabilityRegistry, provider: GenProvider, ports: GenPorts, timing: { pollMs: number; timeoutMs: number }): GraphCapabilityRegistry {
  const contract = 'generation.video@1' as const;
  const withContract = registerGraphCapabilityContract(registry, { id: contract,
    input: { type: 'object', required: ['ask', 'imagePath'], properties: { ask: { type: 'string' }, imagePath: { type: 'string' } } }, output: { type: 'object' } });
  return registerGraphCapabilityProviderDeclaration(withContract, { id: 'video', provides: [contract], tier: 'paid',
    askBeforeOrder: 'Make this video? It costs money on the connected video account, and the price is not known before the order.',
    orderPrice: 'unknown',
    invoke: async context => {
      const input = context.nodeInput ?? context.input;
      if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, outcome: 'failed', error: 'Video request required' };
      const result = await runGenJob({ key: JSON.stringify([context.graphId, context.runId, context.nodeId]), input: input as Record<string, unknown>, options: {}, providers: [provider], ...timing }, ports);
      if (result.exit !== 'done') return { ok: false, outcome: 'failed', error: result.why, result };
      return { ok: true, outcome: 'done', result };
    } });
}

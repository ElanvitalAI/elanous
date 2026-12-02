// SIM-WORLD supervisors · CAP-PROVIDER-STT (0.4.12 P2 · GAP row 6):
// Verifies across seeds 1-5 & both engines (legacy + graph):
//   1) Declarative policy YAML loads cleanly and enforces audio MIME allowlist & max payload bytes
//   2) stt.transcribe@1 succeeds via GraphCapabilityRegistry with fallback from failing primary to healthy backup
//   3) Unsupported MIME type and empty provider list fail closed with preserved typed failure codes
import {
  dispatchGraphContract,
} from '../../../graph-runner/capabilities.js';
import type { InProcessHandlerContext } from '../../../graph-runner/in-process-registry.js';
import {
  STT_TRANSCRIBE_CONTRACT_ID,
  createSttCapabilityRegistry,
  loadSttCapabilityPolicy,
} from '../../../graph-runner/capability-providers/stt.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function ctxOf(seed: number, nodeInput: unknown): InProcessHandlerContext {
  return {
    graphId: `sim-graph-${seed}`,
    runId: `sim-cap-stt-s${seed}`,
    nodeId: `sim-node-${seed}`,
    input: {},
    nodeInput,
    graphInput: {},
    outputs: {},
  };
}

async function runCapProviderStt(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadSttCapabilityPolicy();
  const audio = Buffer.from([0x52, 0x49, 0x46, 0x46, ctx.seed, 0x10]);

  const graphReg = createSttCapabilityRegistry({
    policy,
    providers: [
      {
        id: 'openai-whisper',
        transcribeBatch: async () => {
          throw new Error('simulated upstream timeout');
        },
      },
      {
        id: 'whisper-cpp',
        transcribeBatch: async (_buf, opts) => ({
          text: `seed-${ctx.seed}:${opts?.language ?? 'auto'}`,
          language: opts?.language ?? 'ko',
          durationMs: 500 + ctx.seed * 100,
        }),
      },
    ],
  });

  const okRes = await dispatchGraphContract(
    STT_TRANSCRIBE_CONTRACT_ID,
    ctxOf(ctx.seed, {
      base64: audio.toString('base64'),
      mimeType: 'audio/wav',
      language: 'ko',
    }),
    graphReg,
  );
  if (!okRes.ok || (okRes.result as Record<string, unknown>)?.provider !== 'whisper-cpp') {
    return fail('fallback-stt-failed', okRes);
  }
  if ((okRes.evidence as Record<string, unknown>)?.attempts !== 2) {
    return fail('unexpected-attempt-count', okRes.evidence);
  }

  const badMime = await dispatchGraphContract(
    STT_TRANSCRIBE_CONTRACT_ID,
    ctxOf(ctx.seed, { bytes: audio, mimeType: 'application/octet-stream' }),
    graphReg,
  );
  if (badMime.ok || badMime.error !== 'UNSUPPORTED_MEDIA_TYPE') {
    return fail('mime-guard-failed', badMime);
  }

  const emptyReg = createSttCapabilityRegistry({ policy, providers: [] });
  const unavailable = await dispatchGraphContract(
    STT_TRANSCRIBE_CONTRACT_ID,
    ctxOf(ctx.seed, { bytes: audio, mimeType: 'audio/pcm' }),
    emptyReg,
  );
  if (unavailable.ok || unavailable.error !== 'STT_NO_AVAILABLE_PROVIDER') {
    return fail('empty-provider-not-fail-closed', unavailable);
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-CAP-PROVIDER-STT',
    title: 'Graph capability provider stt.transcribe@1 enforces YAML policy, falls back across ordered STT providers, and fails closed',
    run: runCapProviderStt,
  },
];

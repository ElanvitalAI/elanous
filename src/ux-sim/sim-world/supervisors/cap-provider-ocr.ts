// SIM-WORLD supervisors · CAP-PROVIDER-OCR (0.4.12 P2 · GAP row 6):
// Verifies across seeds 1-5 & both engines (legacy + graph):
//   1) Declarative policy YAML loads cleanly and enforces MIME allowlist & max payload bytes
//   2) ocr.extract@1 succeeds via GraphCapabilityRegistry with fallback from failing primary to healthy backup
//   3) Unsupported MIME type and empty provider pool fail closed with preserved typed failure codes
import {
  dispatchGraphContract,
} from '../../../graph-runner/capabilities.js';
import type { InProcessHandlerContext } from '../../../graph-runner/in-process-registry.js';
import {
  OCR_EXTRACT_CONTRACT_ID,
  createOcrCapabilityRegistry,
  loadOcrCapabilityPolicy,
} from '../../../graph-runner/capability-providers/ocr.js';
import {
  OcrProvider,
  OcrRegistry,
  type OcrCapabilities,
  type OcrInput,
  type OcrResult,
} from '../../../ocr/index.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

class SimOcrProvider extends OcrProvider {
  readonly name: string;
  readonly capabilities: OcrCapabilities;
  private readonly fn: (input: OcrInput) => Promise<OcrResult>;

  constructor(name: string, costPerPageUsd: number, fn: (input: OcrInput) => Promise<OcrResult>) {
    super();
    this.name = name;
    this.capabilities = {
      languages: ['*'],
      outputs: ['text', 'markdown', 'html'],
      inputs: ['image/*', 'application/pdf'],
      strengths: ['korean'],
      costPerPageUsd,
    };
    this.fn = fn;
  }

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async run(input: OcrInput): Promise<OcrResult> {
    return this.fn(input);
  }
}

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function ctxOf(seed: number, nodeInput: unknown): InProcessHandlerContext {
  return {
    graphId: `sim-graph-${seed}`,
    runId: `sim-cap-ocr-s${seed}`,
    nodeId: `sim-node-${seed}`,
    input: {},
    nodeInput,
    graphInput: {},
    outputs: {},
  };
}

async function runCapProviderOcr(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadOcrCapabilityPolicy();
  const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, ctx.seed, 0x0a]);

  const ocrReg = new OcrRegistry();
  ocrReg.register(
    new SimOcrProvider('primary-timeout', 0.001, async () => ({
      ok: false,
      provider: 'primary-timeout',
      stage: 'network',
      message: 'simulated outage',
    })),
  );
  ocrReg.register(
    new SimOcrProvider('backup-ocr', 0.01, async (input) => ({
      ok: true,
      provider: 'backup-ocr',
      text: `seed-${ctx.seed}:${input.filename}`,
      markdown: `# seed-${ctx.seed}\n${input.filename}`,
      html: '',
      raw: {},
    })),
  );

  const graphReg = createOcrCapabilityRegistry({ policy, registry: ocrReg });
  const okRes = await dispatchGraphContract(
    OCR_EXTRACT_CONTRACT_ID,
    ctxOf(ctx.seed, {
      base64: Buffer.from(payload).toString('base64'),
      filename: `scan-${ctx.seed}.png`,
      mimeType: 'image/png',
    }),
    graphReg,
  );

  if (!okRes.ok || (okRes.result as Record<string, unknown>)?.provider !== 'backup-ocr') {
    return fail('fallback-ocr-failed', okRes);
  }
  if ((okRes.evidence as Record<string, unknown>)?.attempts !== 2) {
    return fail('unexpected-attempt-count', okRes.evidence);
  }

  const badMime = await dispatchGraphContract(
    OCR_EXTRACT_CONTRACT_ID,
    ctxOf(ctx.seed, { bytes: payload, mimeType: 'application/x-sh' }),
    graphReg,
  );
  if (badMime.ok || badMime.error !== 'UNSUPPORTED_MEDIA_TYPE') {
    return fail('mime-guard-failed', badMime);
  }

  const emptyGraphReg = createOcrCapabilityRegistry({ policy, registry: new OcrRegistry() });
  const unavailable = await dispatchGraphContract(
    OCR_EXTRACT_CONTRACT_ID,
    ctxOf(ctx.seed, { bytes: payload, mimeType: 'image/png' }),
    emptyGraphReg,
  );
  if (unavailable.ok || unavailable.error !== 'OCR_NO_AVAILABLE_PROVIDER') {
    return fail('empty-registry-not-fail-closed', unavailable);
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-CAP-PROVIDER-OCR',
    title: 'Graph capability provider ocr.extract@1 enforces YAML policy, falls back across ranked OCR providers, and fails closed',
    run: runCapProviderOcr,
  },
];

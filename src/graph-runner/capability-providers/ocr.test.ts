import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  dispatchGraphCapability,
  dispatchGraphContract,
} from '../capabilities.js';
import type { InProcessHandlerContext } from '../in-process-registry.js';
import {
  OcrProvider,
  OcrRegistry,
  type OcrCapabilities,
  type OcrInput,
  type OcrResult,
} from '../../ocr/index.js';
import {
  OCR_EXTRACT_CONTRACT_ID,
  createOcrCapabilityProvider,
  createOcrCapabilityProviders,
  createOcrCapabilityRegistry,
  loadOcrCapabilityPolicy,
  parseOcrCapabilityPolicy,
} from './ocr.js';

class StubOcrProvider extends OcrProvider {
  readonly name: string;
  readonly capabilities: OcrCapabilities;
  private readonly avail: boolean;
  private readonly handler: (input: OcrInput) => Promise<OcrResult>;

  constructor(opts: {
    name: string;
    available?: boolean;
    costPerPageUsd?: number;
    handler: (input: OcrInput) => Promise<OcrResult>;
  }) {
    super();
    this.name = opts.name;
    this.avail = opts.available ?? true;
    this.capabilities = {
      languages: ['*'],
      outputs: ['text', 'markdown', 'html'],
      inputs: ['image/*', 'application/pdf'],
      strengths: ['korean', 'tables'],
      costPerPageUsd: opts.costPerPageUsd ?? 0.01,
    };
    this.handler = opts.handler;
  }

  async isAvailable(): Promise<boolean> {
    return this.avail;
  }

  async run(input: OcrInput): Promise<OcrResult> {
    return this.handler(input);
  }
}

function makeCtx(nodeInput: unknown): InProcessHandlerContext {
  return {
    graphId: 'ocr-test-graph',
    runId: 'run-ocr-test',
    nodeId: 'ocr-step',
    input: {},
    nodeInput,
    graphInput: {},
    outputs: {},
  };
}

describe('CAP-PROVIDER-OCR (ocr.extract@1)', () => {
  test('loads declarative policy from graphs/policies/cap-provider-ocr.yaml and rejects invalid policy shapes', () => {
    const policy = loadOcrCapabilityPolicy();
    expect(policy.contractId).toBe(OCR_EXTRACT_CONTRACT_ID);
    expect(policy.providerId).toBe('ocr-extract');
    expect(Number.isInteger(policy.maxPayloadBytes)).toBe(true);
    expect(policy.allowedMimeTypes).toContain('image/png');
    expect(policy.allowedMimeTypes).toContain('application/pdf');

    expect(() => parseOcrCapabilityPolicy(null)).toThrow();
    expect(() =>
      parseOcrCapabilityPolicy({
        version: 1,
        contract_id: 'ocr.extract@1',
        provider_id: 'ocr-extract',
        tier: 'byok',
        max_payload_bytes: 'not-a-number',
        allowed_mime_types: ['image/png'],
        allowed_output_formats: ['markdown'],
        default_output_format: 'markdown',
        default_mime_type: 'image/png',
        default_filename: 'doc.png',
      }),
    ).toThrow();
  });

  test('dispatches ocr.extract@1 via GraphCapabilityRegistry with base64 input and deterministic sha256 attribution', async () => {
    const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const expectedSha = createHash('sha256').update(payload).digest('hex');

    const ocrReg = new OcrRegistry();
    ocrReg.register(
      new StubOcrProvider({
        name: 'stub-primary',
        handler: async (input) => ({
          ok: true,
          provider: 'stub-primary',
          text: `OCR:${input.filename}`,
          markdown: `# ${input.filename}\n\nOCR text`,
          html: `<p>${input.filename}</p>`,
          raw: { pages: 1 },
        }),
      }),
    );

    const graphRegistry = createOcrCapabilityRegistry({ registry: ocrReg });
    const res = await dispatchGraphContract(
      OCR_EXTRACT_CONTRACT_ID,
      makeCtx({
        base64: Buffer.from(payload).toString('base64'),
        filename: 'receipt-01.png',
        mimeType: 'image/png',
        preferredOutput: 'markdown',
      }),
      graphRegistry,
    );

    expect(res.ok).toBe(true);
    expect(res.outcome).toBe('done');
    expect(res.result).toEqual({
      text: 'OCR:receipt-01.png',
      markdown: '# receipt-01.png\n\nOCR text',
      html: '<p>receipt-01.png</p>',
      provider: 'stub-primary',
      mimeType: 'image/png',
      bytes: payload.byteLength,
      sha256: expectedSha,
    });
    expect(res.evidence).toMatchObject({
      provider: 'stub-primary',
      mimeType: 'image/png',
      bytes: payload.byteLength,
      sha256: expectedSha,
      attempts: 1,
    });
  });

  test('supports legacy capability dispatch via createOcrCapabilityProviders({ registry })', async () => {
    const payload = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const ocrReg = new OcrRegistry();
    ocrReg.register(
      new StubOcrProvider({
        name: 'legacy-ocr',
        handler: async () => ({
          ok: true,
          provider: 'legacy-ocr',
          text: 'invoice total 100',
          markdown: 'invoice total 100',
          html: '',
          raw: {},
        }),
      }),
    );

    const legacy = createOcrCapabilityProviders({ registry: ocrReg });
    const res = await dispatchGraphCapability(
      'ocr',
      makeCtx({ bytes: payload, filename: 'invoice.pdf', mimeType: 'application/pdf' }),
      legacy,
    );

    expect(res.ok).toBe(true);
    expect((res.result as Record<string, unknown>).provider).toBe('legacy-ocr');
  });

  test('falls back across ranked OCR providers when primary throws or returns failure', async () => {
    const payload = new Uint8Array([1, 2, 3, 4]);
    const ocrReg = new OcrRegistry();
    ocrReg.register(
      new StubOcrProvider({
        name: 'primary-down',
        costPerPageUsd: 0.001,
        handler: async () => ({
          ok: false,
          provider: 'primary-down',
          stage: 'network',
          message: 'timeout',
        }),
      }),
    );
    ocrReg.register(
      new StubOcrProvider({
        name: 'backup-healthy',
        costPerPageUsd: 0.02,
        handler: async () => ({
          ok: true,
          provider: 'backup-healthy',
          text: 'recovered text',
          markdown: 'recovered text',
          html: '',
          raw: {},
        }),
      }),
    );

    const graphRegistry = createOcrCapabilityRegistry({ registry: ocrReg });
    const res = await dispatchGraphContract(
      OCR_EXTRACT_CONTRACT_ID,
      makeCtx({ bytes: payload, mimeType: 'image/png' }),
      graphRegistry,
    );

    expect(res.ok).toBe(true);
    expect((res.result as Record<string, unknown>).provider).toBe('backup-healthy');
    expect((res.evidence as Record<string, unknown>).attempts).toBe(2);
  });

  test('fails closed on unsupported MIME type, oversized payload, invalid input, and empty provider registry', async () => {
    const basePolicy = loadOcrCapabilityPolicy();
    const oversizedBytes = new Uint8Array([1, 2, 3, 4, 5]);
    const tightLimit = oversizedBytes.byteLength - 1;
    const tightPolicy = { ...basePolicy, maxPayloadBytes: tightLimit };
    const emptyReg = new OcrRegistry();
    const graphRegistry = createOcrCapabilityRegistry({ policy: tightPolicy, registry: emptyReg });

    const badMime = await dispatchGraphContract(
      OCR_EXTRACT_CONTRACT_ID,
      makeCtx({ bytes: new Uint8Array([1, 2]), mimeType: 'text/plain' }),
      graphRegistry,
    );
    expect(badMime.ok).toBe(false);
    expect(badMime.error).toBe('UNSUPPORTED_MEDIA_TYPE');

    const oversized = await dispatchGraphContract(
      OCR_EXTRACT_CONTRACT_ID,
      makeCtx({ bytes: new Uint8Array([1, 2, 3, 4, 5]), mimeType: 'image/png' }),
      graphRegistry,
    );
    expect(oversized.ok).toBe(false);
    expect(oversized.error).toBe('PAYLOAD_TOO_LARGE');

    const badFilename = await dispatchGraphContract(
      OCR_EXTRACT_CONTRACT_ID,
      makeCtx({ bytes: new Uint8Array([1, 2]), mimeType: 'image/png', filename: '../escape.png' }),
      graphRegistry,
    );
    expect(badFilename.ok).toBe(false);
    expect(badFilename.error).toBe('INVALID_INPUT');

    const noProvider = await dispatchGraphContract(
      OCR_EXTRACT_CONTRACT_ID,
      makeCtx({ bytes: new Uint8Array([1, 2]), mimeType: 'image/png' }),
      graphRegistry,
    );
    expect(noProvider.ok).toBe(false);
    expect(noProvider.error).toBe('OCR_NO_AVAILABLE_PROVIDER');

    const providerDirect = createOcrCapabilityProvider({
      policy: basePolicy,
      execute: async () => ({
        ok: false,
        provider: 'upstage',
        stage: 'auth',
        message: 'missing key',
      }),
    });
    const authFail = await providerDirect(makeCtx({ bytes: new Uint8Array([1, 2]), mimeType: 'image/png' }));
    expect(authFail.ok).toBe(false);
    expect(authFail.error).toBe('OCR_AUTH_FAILED');
  });
});

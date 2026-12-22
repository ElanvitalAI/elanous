// SIM-LLM-RECORD (0.4.9 P1):
// Record real LLM responses once into an isolated cassette, then replay deterministically
// with byte-identical output and zero token spend. Emits a structured `prompt-mismatch`
// warning whenever a prompt or call option drifts from the recorded cassette.

import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { LLMMessage, LLMOpts, LLMProvider, LLMStreamEvent } from '../llm/types.js';
import {
  computeLlmCassetteContentId,
  computeLlmRecordingKey,
  createSimLlmRouter,
  type SimLlmBudget,
  type SimLlmReceipt,
} from './fake-llm.js';

export interface SimLlmCallSpec {
  readonly nodeId: string;
  readonly messages: readonly LLMMessage[];
  readonly opts?: LLMOpts;
}

export interface SimLlmCassetteIndex {
  readonly version: 1;
  readonly nodes: Record<string, { readonly keys: readonly string[]; readonly updatedAt: string }>;
}

export interface SimLlmWarning {
  readonly code: 'prompt-mismatch' | 'cassette-miss' | 'cassette-expired';
  readonly nodeId: string;
  readonly actualKey: string;
  readonly expectedKeys: readonly string[];
  readonly cassettePath: string;
  readonly message: string;
}

export interface SimLlmRecordedCall extends SimLlmReceipt {
  readonly nodeId: string;
  readonly key: string;
  readonly recordingId: string;
  readonly text: string;
  readonly events: readonly LLMStreamEvent[];
  readonly eventsJson: string;
  readonly sha256: string;
}

export interface RecordLlmCassetteInput {
  readonly cassettePath: string;
  readonly provider: LLMProvider;
  readonly calls: readonly SimLlmCallSpec[];
  readonly budget?: SimLlmBudget;
  readonly wallNow?: () => Date;
  readonly recordingTtlMs?: number;
}

export interface RecordLlmCassetteReceipt {
  readonly ok: true;
  readonly mode: 'record';
  readonly cassettePath: string;
  readonly indexPath: string;
  readonly providerCalls: number;
  readonly tokensSpent: number;
  readonly results: readonly SimLlmRecordedCall[];
}

export interface ReplayLlmCassetteInput {
  readonly cassettePath: string;
  readonly calls: readonly SimLlmCallSpec[];
  readonly wallNow?: () => Date;
  readonly onWarning?: (warning: SimLlmWarning) => void;
}

export interface ReplayLlmCallResult {
  readonly source?: 'replayed';
  readonly realRunEvidence: false;
  readonly hit: boolean;
  readonly nodeId: string;
  readonly key: string;
  readonly recordingId?: string;
  readonly text: string;
  readonly events: readonly LLMStreamEvent[];
  readonly eventsJson: string;
  readonly sha256: string;
}

export interface ReplayLlmCassetteReceipt {
  readonly ok: boolean;
  readonly mode: 'replay';
  readonly cassettePath: string;
  readonly providerCalls: 0;
  readonly tokensSpent: 0;
  readonly results: readonly ReplayLlmCallResult[];
  readonly warnings: readonly SimLlmWarning[];
  readonly bundleSha256: string;
}

export function cassetteIndexPath(cassettePath: string): string {
  return `${cassettePath}.index.json`;
}

function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function writePrivateAtomic(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${randomBytes(8).toString('hex')}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600, flag: 'wx' });
  try {
    chmodSync(tmp, 0o600);
    renameSync(tmp, filePath);
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw error;
  }
}

function readCassetteIndex(cassettePath: string): SimLlmCassetteIndex {
  const path = cassetteIndexPath(cassettePath);
  if (!existsSync(path)) return { version: 1, nodes: {} };
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<SimLlmCassetteIndex>;
    if (parsed.version !== 1 || !parsed.nodes || typeof parsed.nodes !== 'object' || Array.isArray(parsed.nodes)) {
      return { version: 1, nodes: {} };
    }
    return { version: 1, nodes: parsed.nodes as SimLlmCassetteIndex['nodes'] };
  } catch {
    return { version: 1, nodes: {} };
  }
}

function extractTokensFromEvents(events: readonly LLMStreamEvent[]): number {
  let total = 0;
  for (const event of events) {
    const raw = event as unknown as Record<string, unknown>;
    const usage = (raw.usage && typeof raw.usage === 'object' ? raw.usage : raw) as Record<string, unknown>;
    const input = typeof usage.inputTokens === 'number' ? usage.inputTokens : typeof usage.input_tokens === 'number' ? usage.input_tokens : 0;
    const output = typeof usage.outputTokens === 'number' ? usage.outputTokens : typeof usage.output_tokens === 'number' ? usage.output_tokens : 0;
    const combined = typeof usage.totalTokens === 'number' ? usage.totalTokens : typeof usage.total_tokens === 'number' ? usage.total_tokens : 0;
    total += combined || (input + output);
  }
  return total;
}

function textOfEvents(events: readonly LLMStreamEvent[]): string {
  return events.filter((e): e is Extract<LLMStreamEvent, { type: 'text' }> => e.type === 'text').map((e) => e.delta).join('');
}

/**
 * Records one real/shared LLM session into a sanitized cassette + prompt-hash index (0600).
 * Never persists raw prompts, credentials, or user content in the index.
 */
export async function recordLlmCassette(input: RecordLlmCassetteInput): Promise<RecordLlmCassetteReceipt> {
  const wallNow = input.wallNow ?? (() => new Date());
  // Source: 내부 문서 `MEMORY-BUS-SIM-ARCH` (recording run budget covers requested calls cleanly)
  const defaultWallMs = 120_000;
  const budget: SimLlmBudget = input.budget ?? {
    maxCalls: input.calls.length + 1,
    maxWallMs: defaultWallMs,
  };
  const router = createSimLlmRouter({
    mode: 'real',
    recordingFile: input.cassettePath,
    outboundAllowlist: ['llm'],
    budget,
    sharedCredentialProvider: input.provider,
    wallNow,
    ...(input.recordingTtlMs !== undefined ? { recordingTtlMs: input.recordingTtlMs } : {}),
  });

  const index = readCassetteIndex(input.cassettePath);
  const nextNodes: Record<string, { readonly keys: readonly string[]; readonly updatedAt: string }> = { ...index.nodes };
  const results: SimLlmRecordedCall[] = [];
  let tokensSpent = 0;

  for (const call of input.calls) {
    const provider = router.forNode(call.nodeId);
    const events: LLMStreamEvent[] = [];
    const stream = provider.streamChat
      ? provider.streamChat([...call.messages], call.opts)
      : (async function* () { for await (const delta of provider.chat([...call.messages], call.opts)) yield { type: 'text', delta } as const; })();
    for await (const ev of stream) events.push(ev);

    const key = computeLlmRecordingKey(call.nodeId, call.messages, call.opts);
    const saved = router.recordings.get(key);
    if (!saved || router.receipts.at(-1)?.source !== 'live') throw new Error('No live recording was published');
    const recordingId = computeLlmCassetteContentId(key, saved);
    const eventsJson = JSON.stringify(saved);
    const sha256 = sha256Text(eventsJson);
    tokensSpent += extractTokensFromEvents(events);

    const prevKeys = nextNodes[call.nodeId]?.keys ?? [];
    const mergedKeys = prevKeys.includes(key) ? [...prevKeys] : [...prevKeys, key];
    nextNodes[call.nodeId] = { keys: mergedKeys, updatedAt: wallNow().toISOString() };

    results.push({
      ...router.receipts.at(-1)!,
      nodeId: call.nodeId,
      key,
      recordingId,
      text: textOfEvents(saved),
      events: saved,
      eventsJson,
      sha256,
    });
  }

  const indexPath = cassetteIndexPath(input.cassettePath);
  writePrivateAtomic(indexPath, `${JSON.stringify({ version: 1, nodes: nextNodes }, null, 2)}\n`);

  return {
    ok: true,
    mode: 'record',
    cassettePath: input.cassettePath,
    indexPath,
    providerCalls: router.budgetSnapshot().calls,
    tokensSpent,
    results,
  };
}

/**
 * Replays LLM responses deterministically from disk with ZERO provider calls and ZERO tokens spent.
 * Emits a structured `prompt-mismatch` warning if the prompt/options drifted from recorded keys for that node.
 */
export async function replayLlmCassette(input: ReplayLlmCassetteInput): Promise<ReplayLlmCassetteReceipt> {
  const wallNow = input.wallNow ?? (() => new Date());
  const router = createSimLlmRouter({
    mode: 'replay',
    recordingFile: input.cassettePath,
    wallNow,
  });
  const index = readCassetteIndex(input.cassettePath);
  const results: ReplayLlmCallResult[] = [];
  const warnings: SimLlmWarning[] = [];

  for (const call of input.calls) {
    const actualKey = computeLlmRecordingKey(call.nodeId, call.messages, call.opts);
    const provider = router.forNode(call.nodeId);
    const events: LLMStreamEvent[] = [];
    try {
      const stream = provider.streamChat
        ? provider.streamChat([...call.messages], call.opts)
        : (async function* () { for await (const delta of provider.chat([...call.messages], call.opts)) yield { type: 'text', delta } as const; })();
      for await (const ev of stream) events.push(ev);

      const eventsJson = JSON.stringify(events);
      const recordingId = computeLlmCassetteContentId(actualKey, events);
      results.push({
        hit: true, source: 'replayed', realRunEvidence: false,
        nodeId: call.nodeId,
        key: actualKey,
        recordingId,
        text: textOfEvents(events),
        events,
        eventsJson,
        sha256: sha256Text(eventsJson),
      });
    } catch {
      const recordedForNode = index.nodes[call.nodeId]?.keys ?? [];
      const hasExactExpired = router.recordings.has(actualKey);
      const code: SimLlmWarning['code'] = hasExactExpired
        ? 'cassette-expired'
        : recordedForNode.length !== 0
          ? 'prompt-mismatch'
          : 'cassette-miss';
      const message = code === 'prompt-mismatch'
        ? `LLM cassette prompt mismatch for node '${call.nodeId}': prompt or options changed since recording (got ${actualKey.slice(0, 12)}, recorded ${recordedForNode.map((k) => k.slice(0, 12)).join(', ')}) — re-record cassette`
        : code === 'cassette-expired'
          ? `LLM cassette entry expired for node '${call.nodeId}' (${actualKey.slice(0, 12)}) — re-record cassette`
          : `LLM cassette miss for node '${call.nodeId}' (${actualKey.slice(0, 12)}): no recording exists in ${input.cassettePath}`;
      const warning: SimLlmWarning = {
        code,
        nodeId: call.nodeId,
        actualKey,
        expectedKeys: recordedForNode,
        cassettePath: input.cassettePath,
        message,
      };
      warnings.push(warning);
      input.onWarning?.(warning);
      results.push({
        hit: false, realRunEvidence: false,
        nodeId: call.nodeId,
        key: actualKey,
        text: '',
        events: [],
        eventsJson: '[]',
        sha256: sha256Text('[]'),
      });
    }
  }

  const bundleSha256 = sha256Text(JSON.stringify(results.map((r) => ({ nodeId: r.nodeId, key: r.key, hit: r.hit, eventsJson: r.eventsJson }))));
  return {
    ok: warnings.length === 0 && results.every((r) => r.hit),
    mode: 'replay',
    cassettePath: input.cassettePath,
    providerCalls: 0,
    tokensSpent: 0,
    results,
    warnings,
    bundleSha256,
  };
}

export interface InspectLlmCassetteSummary {
  readonly exists: boolean;
  readonly cassettePath: string;
  readonly totalRecordings: number;
  readonly nodes: Record<string, number>;
}

/** Inspects a recorded cassette without making any LLM or network call. */
export function inspectLlmCassette(cassettePath: string): InspectLlmCassetteSummary {
  const indexPath = cassetteIndexPath(cassettePath);
  const recordsDir = `${cassettePath}.records`;
  if (!existsSync(cassettePath) && !existsSync(recordsDir) && !existsSync(indexPath)) {
    return { exists: false, cassettePath, totalRecordings: 0, nodes: {} };
  }
  const router = createSimLlmRouter({ mode: 'replay', recordingFile: cassettePath });
  const index = readCassetteIndex(cassettePath);
  const nodes: Record<string, number> = {};
  for (const [nodeId, entry] of Object.entries(index.nodes)) {
    nodes[nodeId] = entry.keys.length;
  }
  return {
    exists: true,
    cassettePath,
    totalRecordings: router.recordings.size,
    nodes,
  };
}

import { jevDecide, jevTopChoice, type JevDecideDeps, type JevDecideInput } from '../../kit/jev-decide/index.js';
import type { resolveUpstageApiKeyAsync } from '../../ocr/upstage.js';
import {
  SOLAR_DECIDE,
  createSolarDecideProvider,
  type DecideWireContract,
  type SharedUpstageTransport,
} from '../../../plugins/upstage-solar-decide/plugin.js';
import type { GraphCapabilityProvider } from '../capabilities.js';
import { createSharedSolarDecideTransport } from './upstage-solar-decide.js';

export interface SolarJudgeSharedTransportOptions {
  /** Positive integer timeout in milliseconds per request (composed with context.signal when present). */
  readonly timeoutMs: number;
  /** Positive integer maximum HTTP response body size in bytes. */
  readonly maxResponseBytes: number;
  readonly fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  readonly resolveApiKey?: typeof resolveUpstageApiKeyAsync;
}

export interface SolarJudgeOptions {
  /** Pre-built transport seam (tests / host override). Takes precedence over `sharedTransport`. */
  readonly transport?: SharedUpstageTransport;
  /** Real U-0 shared Upstage transport configuration (`/v1/systemone` · `cred:upstage.api_key` · bounded signal & bytes). */
  readonly sharedTransport?: SolarJudgeSharedTransportOptions;
  /** Verified wire contract (`owner-verified` in production, `fixture` allowed only in test universes). */
  readonly wire?: DecideWireContract;
}

/** Validate and freeze a Solar Decide wire contract fail-closed (no unverified or empty-evidence contracts). */
export function createVerifiedSolarWireContract(contract: DecideWireContract): DecideWireContract {
  if (contract.kind !== 'owner-verified' && contract.kind !== 'fixture') {
    throw new Error(`solar wire contract: unsupported kind "${String((contract as { kind?: unknown }).kind)}"`);
  }
  if (typeof contract.evidence !== 'string' || !contract.evidence.trim()) {
    throw new Error('solar wire contract: non-empty verification evidence is required');
  }
  if (typeof contract.encode !== 'function' || typeof contract.decode !== 'function') {
    throw new Error('solar wire contract: encode and decode functions are required');
  }
  return Object.freeze({
    kind: contract.kind,
    evidence: contract.evidence.trim(),
    encode: contract.encode,
    decode: contract.decode,
  });
}

function composeSignal(parent: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!parent) return timeout;
  return AbortSignal.any([parent, timeout]);
}

function validSharedTransportLimits(cfg: SolarJudgeSharedTransportOptions): boolean {
  return Number.isSafeInteger(cfg.timeoutMs) && cfg.timeoutMs > 0
    && Number.isSafeInteger(cfg.maxResponseBytes) && cfg.maxResponseBytes > 0;
}

/** Opt-in legacy cap:llm-judge adapter. Existing registrations are not replaced. */
export function createLlmJudgeProvider(options: {
  jevSite: JevDecideInput['site'];
  jev?: JevDecideDeps;
  solar?: SolarJudgeOptions;
}): GraphCapabilityProvider {
  const staticSolar = options.solar?.transport
    ? createSolarDecideProvider({ transport: options.solar.transport, wire: options.solar.wire })
    : undefined;
  return async context => {
    const input = (context.nodeInput ?? context.input) as {
      provider?: unknown;
      state?: unknown;
      question?: unknown;
      choices?: unknown;
      enableBeta?: unknown;
      consentToSend?: unknown;
    } | null;
    const handoff = (reason: string) => ({ ok: false, outcome: 'handoff', error: reason, result: { status: 'handoff', reason } });
    if (!input || typeof input.question !== 'string' || !input.question.trim() || !Array.isArray(input.choices)
      || !input.choices.length || input.choices.some(c => typeof c !== 'string' || !c.trim()) || new Set(input.choices).size !== input.choices.length)
      return handoff('invalid-input');
    const choices = input.choices as string[];
    if (input.provider === 'solar') {
      const enableBeta = input.enableBeta === true;
      const consentToSend = input.consentToSend === true;
      // Preserve explicit beta opt-in and transmission consent BEFORE constructing or touching any real transport.
      if (!enableBeta) return handoff('beta-opt-in-required');
      if (!consentToSend) return handoff('consent-required');

      let solarRunner = staticSolar;
      if (!solarRunner) {
        const shared = options.solar?.sharedTransport;
        if (shared) {
          if (!validSharedTransportLimits(shared)) return handoff('invalid-transport-limits');
          const signal = composeSignal(context.signal, shared.timeoutMs);
          const transport = createSharedSolarDecideTransport({
            signal,
            maxResponseBytes: shared.maxResponseBytes,
            ...(shared.fetchImpl ? { fetchImpl: shared.fetchImpl } : {}),
            ...(shared.resolveApiKey ? { resolveApiKey: shared.resolveApiKey } : {}),
          });
          solarRunner = createSolarDecideProvider({ transport, wire: options.solar?.wire });
        } else {
          solarRunner = createSolarDecideProvider({ wire: options.solar?.wire });
        }
      }
      const result = await solarRunner({
        state: input.state,
        question: input.question,
        choices,
        enableBeta,
        consentToSend,
      });
      return result.status === 'ok'
        ? { ok: true, outcome: 'judged', result: { provider: 'solar', model: SOLAR_DECIDE.model, choice: result.choice, probability: result.probability } }
        : handoff(result.status);
    }
    if (input.provider !== 'jev') return handoff('unknown-provider');
    try {
      const decision = await jevDecide({
        site: options.jevSite,
        state: input.state,
        signal: context.signal,
        questions: { judgment: { type: 'choice', instructions: input.question, criteria: Object.fromEntries(choices.map(c => [c, null])) } },
      }, options.jev);
      if (!decision.ok) return handoff(decision.reason);
      const answer = decision.response.answers?.judgment;
      const { word, p } = jevTopChoice(answer);
      if (answer?.type !== 'choice' || !word || !choices.includes(word) || !Number.isFinite(p) || p < 0 || p > 1) return handoff('invalid-response');
      return { ok: true, outcome: 'judged', result: { provider: 'jev', choice: word, probability: p } };
    } catch { return handoff('request-failed'); }
  };
}

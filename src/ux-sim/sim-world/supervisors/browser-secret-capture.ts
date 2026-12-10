// SIM-WORLD supervisors · BROWSER-SECRET-CAPTURE (0.4.11 P1 · OP)
// Proves captureOffer({ host, text }, rules) detects OpenAI/Anthropic/OpenRouter/GitHub key shapes,
// rejects prose, short strings, whitespace, mismatched hosts, and password-field sources,
// and never leaks canary secret values in results, errors, or scene records.
import {
  buildSecretCaptureRules,
  captureOffer,
  type SecretCaptureOffer,
  type SecretCaptureRule,
} from '../../../browser-shared/secret-capture.js';
import type {
  SimWorldRecorder,
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function countCanaryLeaks(serialized: string, canarySecrets: readonly string[]): number {
  return (
    canarySecrets.filter((c) => c.length > 0 && serialized.includes(c)).length +
    (serialized.includes('CANARY9') ? 1 : 0)
  );
}

function redactCanaries<T>(value: T, canarySecrets: readonly string[]): T {
  const json = JSON.stringify(value);
  if (json === undefined) return value;
  let sanitized = json;
  for (const secret of canarySecrets) {
    if (secret) sanitized = sanitized.split(secret).join('[REDACTED]');
  }
  sanitized = sanitized.split('CANARY9').join('[REDACTED]');
  return JSON.parse(sanitized) as T;
}

function evaluateAndRecord(
  recorder: Pick<SimWorldRecorder, 'event'>,
  seed: number,
  engine: SimWorldScenarioContext['engine'],
  offers: ReadonlyArray<SecretCaptureOffer | null>,
  rejected: ReadonlyArray<SecretCaptureOffer | null>,
  canarySecrets: readonly string[],
  want: {
    readonly offers: ReadonlyArray<SecretCaptureOffer | null>;
    readonly rejected: ReadonlyArray<SecretCaptureOffer | null>;
    readonly canaryLeaked: number;
  },
): SimWorldScenarioOutcome {
  const rawSerialized = JSON.stringify([...offers, ...rejected]);
  const canaryLeaked = countCanaryLeaks(rawSerialized, canarySecrets);
  const safeObs = redactCanaries({ offers, rejected, canaryLeaked }, canarySecrets);

  recorder.event('sup:browser-secret-capture', {
    seed,
    engine,
    ...safeObs,
  });

  if (canaryLeaked > 0) {
    return fail('browser-secret-capture-canary-leaked', safeObs);
  }
  if (JSON.stringify(safeObs) !== JSON.stringify(want)) {
    return fail('browser-secret-capture-mismatch', safeObs);
  }
  return { ok: true };
}

async function sceneBrowserSecretCapture(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const suffix = `S${seed}X9K4M2P7Q8W1Z3N5R6T0`;

  const canaries = {
    openai: `sk-proj-CANARY9OPENAI8KEY7${suffix}`,
    openaiExtended: `sk-proj-CANARY9OPENAI8KEY7${suffix}ABCD`,
    anthropic: `sk-ant-api03-CANARY9ANTHROPIC8${suffix}`,
    openrouter: `sk-or-v1-CANARY9OPENROUTER8${suffix}`,
    github: `ghp_CANARY9GITHUB8TOKEN7${suffix}`,
    invalidChar: `sk-proj-CANARY9OPENAI!KEY7${suffix}`,
  };
  const canarySecrets = [
    ...Object.values(canaries),
    canaries.openai.slice(0, -1),
  ];

  const rulesBase = buildSecretCaptureRules({
    openai: canaries.openai.length,
    anthropic: canaries.anthropic.length,
    openrouter: canaries.openrouter.length,
    github: canaries.github.length,
  });
  const rulesStricter = buildSecretCaptureRules({
    openai: canaries.openaiExtended.length,
  });

  const offerOpenAI = captureOffer({ host: 'platform.openai.com', text: canaries.openai }, rulesBase);
  const offerAnthropic = captureOffer({ host: 'console.anthropic.com', text: canaries.anthropic }, rulesBase);
  const offerOpenRouter = captureOffer({ host: 'openrouter.ai', text: canaries.openrouter }, rulesBase);
  const offerGitHub = captureOffer({ host: 'github.com', text: canaries.github }, rulesBase);
  const offerOpenAIStricter = captureOffer({ host: 'platform.openai.com', text: canaries.openaiExtended }, rulesStricter);

  const rejectProse = captureOffer(
    { host: 'platform.openai.com', text: 'Copy your API key from the dashboard' },
    rulesBase,
  );
  const rejectShort = captureOffer({ host: 'platform.openai.com', text: 'sk-short' }, rulesBase);
  const rejectPasswordField = captureOffer(
    { host: 'platform.openai.com', text: canaries.openai, source: 'password' },
    rulesBase,
  );
  const rejectPasswordFlag = captureOffer(
    { host: 'github.com', text: canaries.github, isPasswordField: true },
    rulesBase,
  );
  const rejectWhitespace = captureOffer(
    { host: 'openrouter.ai', text: `${canaries.openrouter} trailing` },
    rulesBase,
  );
  const rejectHostMismatch = captureOffer(
    { host: 'example.com', text: canaries.openai },
    rulesBase,
  );
  const unanchoredCharsetRules: readonly SecretCaptureRule[] = [
    {
      presetId: 'openai',
      hosts: ['platform.openai.com'],
      prefixes: ['sk-proj-'],
      minLength: canaries.openai.length,
      charset: /[A-Za-z0-9_-]+/,
    },
  ];
  const rejectUnanchoredCharsetInvalidChar = captureOffer(
    { host: 'platform.openai.com', text: canaries.invalidChar },
    unanchoredCharsetRules,
  );
  const rejectBoundaryBelowBase = captureOffer(
    { host: 'platform.openai.com', text: canaries.openai.slice(0, -1) },
    rulesBase,
  );
  const rejectBoundaryBelowStricter = captureOffer(
    { host: 'platform.openai.com', text: canaries.openai },
    rulesStricter,
  );

  const offers: ReadonlyArray<SecretCaptureOffer | null> = [
    offerOpenAI,
    offerAnthropic,
    offerOpenRouter,
    offerGitHub,
    offerOpenAIStricter,
  ];
  const rejected: ReadonlyArray<SecretCaptureOffer | null> = [
    rejectProse,
    rejectShort,
    rejectPasswordField,
    rejectPasswordFlag,
    rejectWhitespace,
    rejectHostMismatch,
    rejectUnanchoredCharsetInvalidChar,
    rejectBoundaryBelowBase,
    rejectBoundaryBelowStricter,
  ];

  const want = {
    offers: [
      { presetId: 'openai', confidence: 1 },
      { presetId: 'anthropic', confidence: 1 },
      { presetId: 'openrouter', confidence: 1 },
      { presetId: 'github', confidence: 1 },
      { presetId: 'openai', confidence: 1 },
    ],
    rejected: [null, null, null, null, null, null, null, null, null],
    canaryLeaked: 0,
  };

  // Verify the failure path redacts any injected canary before recording or returning diff.
  const probeEvents: Array<{ kind: string; data?: Readonly<Record<string, unknown>> }> = [];
  const probeRecorder: Pick<SimWorldRecorder, 'event'> = {
    event: (kind, data) => {
      probeEvents.push({ kind, data });
    },
  };
  const injectedLeakOffers: ReadonlyArray<SecretCaptureOffer | null> = [
    { presetId: canaries.openai, confidence: 1 },
    offerAnthropic,
    offerOpenRouter,
    offerGitHub,
  ];
  const probeOutcome = evaluateAndRecord(
    probeRecorder,
    seed,
    ctx.engine,
    injectedLeakOffers,
    rejected,
    canarySecrets,
    want,
  );
  const probeSerialized = JSON.stringify({ probeEvents, probeOutcome });
  if (probeOutcome.ok || countCanaryLeaks(probeSerialized, canarySecrets) > 0) {
    return fail('browser-secret-capture-leak-redaction-failed', {
      probeOk: probeOutcome.ok,
      leakedInProbe: countCanaryLeaks(probeSerialized, canarySecrets),
    });
  }

  return evaluateAndRecord(ctx.recorder, seed, ctx.engine, offers, rejected, canarySecrets, want);
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'BROWSER-SECRET-CAPTURE',
    title: 'BROWSER-SECRET-CAPTURE: pure key-shape detection (OpenAI/Anthropic/OpenRouter/GitHub), prose/short/password-source rejection, zero canary leakage',
    run: sceneBrowserSecretCapture,
  },
];

import higgsfield from '../../../graphs/policies/higgsfield.yaml';
import {
  directorPolicy as defaultDirectorPolicy,
  type BrainFailureStatus,
  type BrainPort,
  type DirectorPolicy,
} from './brain-codex.js';
import {
  engineSeconds,
  estimate,
  parseShotlist,
  policy as storyboardPolicy,
  shots,
  splitDurations,
  type Brief,
  type Camera,
  type Shot,
  type Shotlist,
  type Source,
} from './shotlist.js';

export interface DirectorProvider {
  readonly provider: string;
  readonly source: Source;
  readonly rate: number | null;
  readonly durations?: readonly number[];
}

export type DirectorFallbackReason =
  | Exclude<BrainFailureStatus, 'cancelled'>
  | 'invalid'
  | 'no-provider'
  | 'no-brain'
  | 'pending-brain';

export type DirectorOutcome =
  | { status: 'directed'; board: Shotlist; attempts: number }
  | { status: 'fallback'; board: Shotlist; reason: DirectorFallbackReason; attempts: number }
  | { status: 'cancelled' };

export interface DirectOptions {
  image?: string | Uint8Array | null;
  onAttempt?: (attempt: number, maxAttempts: number) => void;
}

export interface CreateDirectorOptions {
  brain: BrainPort;
  policy?: DirectorPolicy;
  fallback?: (brief: Brief, signal: AbortSignal) => Promise<Shotlist> | Shotlist;
}

/** Build a strict JSON Schema for the director's scenes/shots output from shotlist & policy bounds. */
export function buildDirectorSchema(
  brief: Brief,
  providers: readonly DirectorProvider[],
  policy: DirectorPolicy = defaultDirectorPolicy,
): Record<string, unknown> {
  const allowedProviders = [...new Set(providers.map((p) => p.provider))];
  return {
    type: 'object',
    additionalProperties: false,
    required: ['scenes'],
    properties: {
      scenes: {
        type: 'array',
        minItems: policy.scenes,
        maxItems: policy.scenes,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'shots'],
          properties: {
            id: { type: 'string' },
            shots: {
              type: 'array',
              minItems: 1,
              maxItems: policy.shots,
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['id', 'dur_s', 'camera', 'action', 'vo', 'prompt', 'pick'],
                properties: {
                  id: { type: 'string' },
                  dur_s: { type: 'number', minimum: storyboardPolicy.step, maximum: brief.seconds },
                  camera: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['move', 'lens', 'framing'],
                    properties: {
                      move: { type: 'string', enum: [...storyboardPolicy.camera.move] },
                      lens: { type: 'string', enum: [...storyboardPolicy.camera.lens] },
                      framing: { type: 'string', enum: [...storyboardPolicy.camera.framing] },
                    },
                  },
                  action: { type: 'string' },
                  vo: { type: 'string' },
                  prompt: { type: 'string' },
                  pick: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['provider'],
                    properties: {
                      provider: { type: 'string', enum: allowedProviders },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  };
}

function interpolate(template: string, fields: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.hasOwn(fields, key) ? String(fields[key]) : match,
  );
}

/** Render the director prompt strictly from policy templates and runtime context. */
export function renderDirectorPrompt(
  brief: Brief,
  providers: readonly DirectorProvider[],
  policy: DirectorPolicy = defaultDirectorPolicy,
): string {
  const brand = brief.brand
    ? interpolate(policy.brand_format, {
        primary: brief.brand.primary,
        secondary: brief.brand.secondary,
        highlight: brief.brand.highlight,
        titleFont: brief.brand.titleFont,
        bodyFont: brief.brand.bodyFont,
      })
    : policy.brand_none;
  const providerLines = providers
    .map((p) => {
      const durations = p.durations?.length ? p.durations : higgsfield.video.durations;
      return interpolate(policy.provider_format, {
        provider: p.provider,
        durations: durations.join(', '),
      });
    })
    .join('\n');

  return interpolate(policy.prompt_template, {
    scenes: policy.scenes,
    shots: policy.shots,
    goal: brief.goal,
    seconds: brief.seconds,
    step: storyboardPolicy.step,
    aspect: brief.aspect,
    locale: brief.locale,
    brand,
    moves: storyboardPolicy.camera.move.join(', '),
    lenses: storyboardPolicy.camera.lens.join(', '),
    framings: storyboardPolicy.camera.framing.join(', '),
    providers: providerLines,
  }).trim();
}

function defaultTemplateBoard(brief: Brief, providers: readonly DirectorProvider[]): Shotlist {
  // shotlist@1 requires a pick even on a template. This placeholder never authorizes a recommendation.
  const chosen = providers[0] ?? {
    provider: Object.keys(storyboardPolicy.dialects)[0],
    source: storyboardPolicy.shot_sources[0],
    rate: null,
  };
  const durations = splitDurations(
    brief.seconds,
    storyboardPolicy.template.flat().map((item) => item.weight),
  );
  let index = 0;
  return {
    shotlist: 1,
    brief,
    elements: [{ id: 'prod', kind: 'product', refs: brief.photo ? [brief.photo] : [] }],
    scenes: storyboardPolicy.template.map((items, i) => ({
      id: `s${i + 1}`,
      shots: items.map(({ move, lens, framing, action, prompt }, j) => {
        const dur_s = durations[index++]!;
        return {
          id: `s${i + 1}-${j + 1}`,
          dur_s,
          camera: { move, lens, framing },
          refs: ['prod'],
          action,
          prompt: `${brief.goal} — ${prompt}`,
          pick: {
            capability: 'video.shot',
            provider: chosen.provider,
            source: chosen.source,
            model: null,
            est_usd: estimate(chosen.source, dur_s, chosen.rate),
          },
          takes: [],
        };
      }),
    })),
  };
}

function validateCandidate(
  rawText: string,
  brief: Brief,
  providers: readonly DirectorProvider[],
  policy: DirectorPolicy,
): { ok: true; board: Shotlist } | { ok: false; errors: string[] } {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    return { ok: false, errors: ['json: invalid JSON'] };
  }
  if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
    return { ok: false, errors: ['root: expected JSON object'] };
  }
  const rawScenes = (parsedJson as Record<string, unknown>).scenes;
  if (!Array.isArray(rawScenes)) {
    return { ok: false, errors: ['scenes: expected array'] };
  }

  const providerById = new Map<string, DirectorProvider>();
  for (const p of providers) {
    if (!providerById.has(p.provider)) providerById.set(p.provider, p);
  }

  const extraErrors: string[] = [];
  if (rawScenes.length !== policy.scenes) {
    extraErrors.push(`scenes.count: expected ${policy.scenes}, got ${rawScenes.length}`);
  }

  let totalShots = 0;
  let durationSum = 0;
  const builtScenes: { id: string; shots: Shot[] }[] = [];

  for (const rawScene of rawScenes) {
    if (!rawScene || typeof rawScene !== 'object' || Array.isArray(rawScene)) {
      extraErrors.push('scene: expected object');
      continue;
    }
    const sceneObj = rawScene as Record<string, unknown>;
    const rawShots = Array.isArray(sceneObj.shots) ? sceneObj.shots : null;
    if (!rawShots || rawShots.length === 0) {
      extraErrors.push(`${String(sceneObj.id ?? 'scene')}.shots: expected non-empty array`);
      continue;
    }
    const builtShots: Shot[] = [];
    for (const rawShot of rawShots) {
      totalShots++;
      if (!rawShot || typeof rawShot !== 'object' || Array.isArray(rawShot)) {
        extraErrors.push('shot: expected object');
        continue;
      }
      const s = rawShot as Record<string, unknown>;
      const id = typeof s.id === 'string' ? s.id.trim() : '';
      const label = id || `shot_${totalShots}`;
      const dur = s.dur_s;
      if (typeof dur === 'number' && Number.isFinite(dur) && dur > 0) {
        durationSum += dur;
      }
      const cam = (s.camera && typeof s.camera === 'object' && !Array.isArray(s.camera)
        ? s.camera
        : {}) as Record<string, unknown>;
      const camera: Camera = {
        move: typeof cam.move === 'string' ? cam.move : '',
        lens: typeof cam.lens === 'string' ? cam.lens : '',
        framing: typeof cam.framing === 'string' ? cam.framing : '',
      };

      const rawPick = (s.pick && typeof s.pick === 'object' && !Array.isArray(s.pick)
        ? s.pick
        : {}) as Record<string, unknown>;
      const rawProvider = typeof rawPick.provider === 'string' ? rawPick.provider.trim() : '';
      const matched = providerById.get(rawProvider);
      if (!matched) {
        extraErrors.push(`${label}.pick.provider: unknown provider "${rawProvider}"`);
      }

      const prompt = typeof s.prompt === 'string' ? s.prompt.trim() : '';
      if (!prompt) {
        extraErrors.push(`${label}.prompt: non-empty model-dialect prompt required`);
      }
      const vo = typeof s.vo === 'string' ? s.vo.trim() : undefined;
      if (s.vo !== undefined && typeof s.vo !== 'string') {
        extraErrors.push(`${label}.vo: expected string`);
      }

      const validDur = typeof dur === 'number' && Number.isFinite(dur) && dur > 0 ? dur : 0;
      const computedEst =
        matched && validDur > 0
          ? matched.source === 'subscription'
            ? 0
            : matched.source === 'own-key' &&
                matched.rate != null &&
                Number.isFinite(matched.rate) &&
                matched.rate >= 0
              ? matched.durations?.length
                ? engineSeconds(validDur, matched.durations) * matched.rate
                : estimate(matched.source, validDur, matched.rate)
              : null
          : null;

      builtShots.push({
        id,
        dur_s: dur as number,
        camera,
        action: typeof s.action === 'string' ? s.action.trim() : '',
        ...(vo !== undefined ? { vo } : {}),
        prompt,
        refs: ['prod'],
        pick: {
          capability: 'video.shot',
          provider: matched ? matched.provider : rawProvider,
          source: matched ? matched.source : storyboardPolicy.shot_sources[0],
          model: null,
          est_usd: computedEst,
        },
        takes: [],
      });
    }
    builtScenes.push({ id: typeof sceneObj.id === 'string' ? sceneObj.id.trim() : '', shots: builtShots });
  }

  if (totalShots !== policy.shots) {
    extraErrors.push(`shots.count: expected ${policy.shots}, got ${totalShots}`);
  }
  if (Math.abs(durationSum - brief.seconds) > policy.duration_tolerance_s) {
    extraErrors.push(`brief.seconds: expected ${brief.seconds}, got ${durationSum}`);
  }

  const candidate: Shotlist = {
    shotlist: 1,
    brief,
    elements: [{ id: 'prod', kind: 'product', refs: brief.photo ? [brief.photo] : [] }],
    scenes: builtScenes,
  };

  const checked = parseShotlist(candidate);
  const allErrors = [...new Set([...(checked.ok ? [] : checked.errors), ...extraErrors])];
  if (!checked.ok || allErrors.length > 0) {
    return { ok: false, errors: allErrors };
  }
  if (checked.value.scenes.length !== policy.scenes || shots(checked.value).length !== policy.shots) {
    return { ok: false, errors: ['scenes.count'] };
  }
  return { ok: true, board: checked.value };
}

/** Create Director Elan backed by a BrainPort with strict shotlist validation, capped retries and local cost recomputation. */
export function createDirector({ brain, policy = defaultDirectorPolicy, fallback }: CreateDirectorOptions) {
  async function makeFallback(brief: Brief, providers: readonly DirectorProvider[]): Promise<Shotlist> {
    if (fallback) return await fallback(brief, new AbortController().signal);
    return defaultTemplateBoard(brief, providers);
  }

  async function direct(
    brief: Brief,
    providers: readonly DirectorProvider[],
    signal: AbortSignal,
    options: DirectOptions = {},
  ): Promise<DirectorOutcome> {
    if (signal.aborted) return { status: 'cancelled' };

    if (!providers.length) {
      return { status: 'fallback', board: await makeFallback(brief, providers), reason: 'no-provider', attempts: 0 };
    }

    const maxAttempts = Math.max(1, policy.max_attempts);
    const maxErrorLines = Math.max(1, policy.max_error_lines);
    const timeoutMs = Math.max(1, policy.timeout_s) * 1000;
    const deadline = AbortSignal.timeout(timeoutMs);
    const combined = AbortSignal.any([signal, deadline]);

    const schema = buildDirectorSchema(brief, providers, policy);
    const basePrompt = renderDirectorPrompt(brief, providers, policy);
    let prompt = basePrompt;
    let attempts = 0;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (signal.aborted) return { status: 'cancelled' };
      if (deadline.aborted) {
        return { status: 'fallback', board: await makeFallback(brief, providers), reason: 'timeout', attempts };
      }

      attempts = attempt;
      options.onAttempt?.(attempt, maxAttempts);
      const reply = await brain(prompt, schema, options.image ?? null, combined);

      if (signal.aborted) return { status: 'cancelled' };
      if (deadline.aborted || reply.status === 'timeout') {
        return { status: 'fallback', board: await makeFallback(brief, providers), reason: 'timeout', attempts };
      }
      if (reply.status === 'cancelled') return { status: 'cancelled' };
      if (reply.status !== 'ready') {
        return { status: 'fallback', board: await makeFallback(brief, providers), reason: reply.status, attempts };
      }

      const validated = validateCandidate(reply.text, brief, providers, policy);
      if (validated.ok) {
        return { status: 'directed', board: validated.board, attempts };
      }

      if (attempt < maxAttempts) {
        const errorLines = validated.errors.slice(0, maxErrorLines).join('\n');
        prompt = `${basePrompt}\n\n${interpolate(policy.retry_template, { errors: errorLines }).trim()}`;
      }
    }

    return { status: 'fallback', board: await makeFallback(brief, providers), reason: 'invalid', attempts };
  }

  return { direct };
}

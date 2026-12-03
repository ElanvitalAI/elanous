// SUB-ONBOARDING-ZERO-FRICTION (대표 12-03 18:2x «OpenRouter 지원, 대신 사용자가 쓰는 모델을 선택하게끔») — after an OpenRouter key,
// the person picks the model: the live list from OpenRouter's official models API with the price per 1M tokens and the context
// length, a short «recommended» list from policy (graphs/policies/subscription-sign-in.yaml), and a search. Nothing is ever picked
// for them — Enter on an empty answer asks again (OpenRouter is pay-as-you-go).
import { OPENROUTER_MODELS_ENDPOINT, type OpenRouterModelWire } from '../registry/discovery/sources/openrouter.js';

export interface LiveModel {
  /** OpenRouter id, e.g. `qwen/qwen3.8-coder` (saved as `openrouter/<id>`). */
  id: string;
  name: string;
  /** USD per 1M input / output tokens · undefined = OpenRouter reports a variable price. */
  inPerM?: number;
  outPerM?: number;
  context?: number;
}

const perMillion = (v: unknown): number | undefined => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) && n >= 0 ? n * 1_000_000 : undefined;
};

export function liveModelsFromWire(body: unknown): LiveModel[] {
  const data = (body as { data?: unknown })?.data;
  if (!Array.isArray(data)) return [];
  return (data as Array<OpenRouterModelWire & { id?: unknown; name?: unknown }>).flatMap((m) => {
    if (typeof m?.id !== 'string' || !m.id) return [];
    const ctx = m.context_length ?? m.top_provider?.context_length ?? undefined;
    const inPerM = perMillion(m.pricing?.prompt);
    const outPerM = perMillion(m.pricing?.completion);
    return [{
      id: m.id, name: typeof m.name === 'string' && m.name ? m.name : m.id,
      ...(inPerM !== undefined ? { inPerM } : {}), ...(outPerM !== undefined ? { outPerM } : {}),
      ...(typeof ctx === 'number' && ctx > 0 ? { context: ctx } : {}),
    }];
  });
}

export async function fetchOpenRouterModels(opts: { url?: string; fetchImpl?: typeof fetch; timeoutMs: number }): Promise<LiveModel[]> {
  const res = await (opts.fetchImpl ?? fetch)(opts.url ?? OPENROUTER_MODELS_ENDPOINT, { signal: AbortSignal.timeout(opts.timeoutMs) });
  if (!res.ok) throw new Error(`OpenRouter models list: HTTP ${res.status}`);
  return liveModelsFromWire(await res.json());
}

// Sub-cent prices keep two significant digits (review #42234: «$0.00» hid a paid model's cost).
const money = (n: number | undefined): string => (n === undefined ? '?' : n === 0 ? '$0' : n < 0.01 ? `$${Number(n.toPrecision(2))}` : `$${n.toFixed(n < 10 ? 2 : 0)}`);
const tokens = (n: number | undefined): string => (n === undefined ? '' : n >= 1_000_000 ? ` · ${Math.round(n / 1_000_000)}M context` : ` · ${Math.round(n / 1000)}K context`);

/** `qwen/qwen3.8-coder — $0.20 in / $0.80 out per 1M tokens · 262K context` */
export function modelLine(m: LiveModel): string {
  const price = m.inPerM === 0 && m.outPerM === 0 ? 'free' : `${money(m.inPerM)} in / ${money(m.outPerM)} out per 1M tokens`;
  return `${m.id} — ${price}${tokens(m.context)}`;
}

/** Case-insensitive match on the id or the name; every word must match. */
export function searchModels(models: readonly LiveModel[], query: string): LiveModel[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return models.filter((m) => words.every((w) => m.id.toLowerCase().includes(w) || m.name.toLowerCase().includes(w)));
}

export const PICK_PROMPT = 'Type a number to pick, or words to search: ';
export const PICK_AGAIN_LINE = 'Pick a model — nothing is chosen for you (OpenRouter bills per use).';

/** Show recommended (or the first `listMax`), let the person pick by number or narrow by search. Returns null only when the
 *  person types `q` (stop). An empty answer never picks. */
export async function pickLiveModel(
  models: readonly LiveModel[],
  recommended: readonly string[],
  io: { ask: (prompt: string) => Promise<string>; print: (line: string) => void },
  listMax: number,
): Promise<LiveModel | null> {
  const rec = recommended.map((id) => models.find((m) => m.id === id)).filter((m): m is LiveModel => !!m);
  let shown = (rec.length ? rec : models.slice(0, listMax));
  let heading = rec.length ? 'Recommended (good value for coding):' : 'Models:';
  for (;;) {
    io.print(heading);
    shown.forEach((m, i) => io.print(`  ${i + 1}  ${modelLine(m)}`));
    const answer = (await io.ask(PICK_PROMPT)).trim();
    if (answer.toLowerCase() === 'q') return null;
    if (!answer) { io.print(PICK_AGAIN_LINE); continue; }
    if (/^\d+$/.test(answer)) {
      const n = Number(answer);
      if (n >= 1 && n <= shown.length) return shown[n - 1]!;
      io.print(`Choose 1–${shown.length}, or type words to search.`);
      continue;
    }
    const exact = models.find((m) => m.id === answer);
    if (exact) return exact;
    const found = searchModels(models, answer);
    if (!found.length) { io.print(`No model matches «${answer}». Try other words.`); continue; }
    shown = found.slice(0, listMax);
    heading = `Matches for «${answer}» (${found.length}${found.length > listMax ? `, first ${listMax}` : ''}):`;
  }
}

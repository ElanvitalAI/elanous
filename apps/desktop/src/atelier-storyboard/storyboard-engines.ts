import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve as resolvePath } from 'node:path';
import pick from '../../../../graphs/policies/provider-pick.yaml';
import higgsfield from '../../../../graphs/policies/higgsfield.yaml';
import { parseProviderPickPolicy } from '../../../../src/kit/provider-pick/model.js';
import type { KeyStore } from '../../../../src/kit/provider-pick/key-store.js';
import { resolve, authorizeEpisodeCall, recordEpisodeCall, type CostCard, type CostLedger, type ResolveCtx } from '../../../../src/kit/provider-pick/resolve.js';
import { openEpisodeLedger } from './episode-ledger.js';
import { HiggsfieldAuth, type HiggsfieldOptions } from '../../../../src/kit/higgsfield/auth.js';
import {
  dialectPrompt,
  engineSeconds,
  estimate,
  policy,
  shots,
  type Brief,
  type Shot,
  type Source,
} from '../../../../src/kit/atelier-storyboard/shotlist.js';
import { higgsfieldTourEngine } from '../booth-studio/tour-engine.js';
import type { TourEngine } from '../booth-studio/tour-video.js';
import type { Engines, EngineRow, State } from './storyboard-model.js';
import type { ShotRunner } from './storyboard-run.js';

/** Per-board cost ledger (one JSON line per attempt) and the provenance sidecar next to every generated clip. */
export const LEDGER_FILE = 'cost-ledger.jsonl';
export const provenanceFile = (file: string) => file + '.provenance.json';
function resolveReal(path: string): string {
  const parts: string[] = [];
  let cur = resolvePath(path);
  for (;;) {
    try {
      return join(realpathSync(cur), ...parts);
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return join(cur, ...parts);
      parts.unshift(basename(cur));
      cur = parent;
    }
  }
}
/** Generated video never lives in a git work tree — any ancestor holding `.git` (including via symlinks) refuses the write. */
export function insideGit(path: string) {
  for (let p = resolveReal(path); ; p = dirname(p)) {
    if (basename(p) === '.git' || existsSync(join(p, '.git'))) return true;
    if (dirname(p) === p) return false;
  }
}
type LedgerRow = {
  board: string;
  shot: string;
  provider: string;
  source: string;
  model: null;
  est_usd: number | null;
  usd: number | null;
  outcome: 'ok' | 'failed' | 'over-budget';
  reason?: string;
  artifact: string | null;
};
function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}
function billedCost(result: { cost_usd?: number | null }): number | null {
  const cost = result.cost_usd;
  return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null;
}
/** A clip may enter the timeline only with a sidecar that names that very clip and the engine that made it. */
export function provenanceOk(dir: string, file: string) {
  const p = readJson(join(dir, provenanceFile(file))) as Record<string, unknown> | undefined;
  return !!p && p.artifact === file && p.ai_generated === true &&
    typeof p.provider === 'string' && p.provider.trim().length > 0 &&
    typeof p.source === 'string' && p.source.trim().length > 0 &&
    typeof p.prompt_sha256 === 'string' && /^[a-f0-9]{64}$/.test(p.prompt_sha256);
}
/** The cost card: what this board actually spent and which attempts fell back — read from the ledger, not from estimates. */
export function costCard(dir: string) {
  const rows: LedgerRow[] = [];
  try {
    for (const line of readFileSync(join(dir, LEDGER_FILE), 'utf8').split('\n')) if (line) rows.push(JSON.parse(line));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const ok = rows.filter((r) => r.outcome === 'ok');
  const attempted = rows.filter((r) => r.outcome !== 'over-budget');
  return {
    rows,
    budget: (() => { const row = readJson(join(dir, 'episode-budget.json')) as { limit_usd?: unknown } | undefined; return typeof row?.limit_usd === 'number' && Number.isFinite(row.limit_usd) && row.limit_usd >= 0 ? row.limit_usd : null; })(),
    spent: attempted.reduce((n, r) => n + (r.usd ?? r.est_usd ?? 0), 0),
    usd: attempted.reduce((n, r) => n + (billedCost({ cost_usd: r.usd }) ?? 0), 0),
    unknown: attempted.filter((r) => billedCost({ cost_usd: r.usd }) === null).length,
    fallbacks: ok.filter((r) => rows.some((x) => x.shot === r.shot && x.outcome !== 'ok')).length,
  };
}

const catalog = parseProviderPickPolicy(pick);
const video = catalog.capabilities.video.providers[0];
export const rate: number | null = higgsfield.video.usd_per_second;
type Engine = TourEngine<string> & { /** The test universe's price list. */ credits?: (seconds: number) => Promise<number | null> };
export function connection(
  keys?: KeyStore,
  options: Pick<HiggsfieldOptions, 'fetch' | 'policy' | 'spawnCli'> & {
    /** replaces the Higgsfield adapter for one source — the test universe's fake provider */
    engine?: (source: Source, dir: string) => Engine;
  } = {},
) {
  const { engine: injected, ...authOptions } = options;
  const given = authOptions.policy ?? higgsfield;
  const auth = (source: Source) =>
    new HiggsfieldAuth({
      ...authOptions,
      policy: { ...given, cli: { ...given.cli, video: given.cli.filmVideo } },
      mode: source === 'subscription' ? 'subscription' : 'api-key',
      keyStore: {
        get: async () => keys?.get(video.keyRef!),
        set: async () => {
          throw Error('read-only');
        },
      },
    });
  const context = (locale: Brief['locale'], seatsFile: string): ResolveCtx => {
    let subscribed: Promise<boolean> | undefined;
    return {
      policy: { ...catalog, order: policy.shot_sources },
      locale,
      seatsFile,
      keys: keys ?? {
        has: async () => false,
        get: async () => null,
        list: async () => [],
        set: async () => {
          throw Error('unavailable');
        },
        delete: async () => {
          throw Error('unavailable');
        },
      },
      subscriptions: { [video.id]: () => (subscribed ??= auth('subscription').check().then((r) => r.ok)) },
    };
  };
  /** Asked anew each time the suppliers are looked for, so a price on the card is never older than the press. */
  const creditsFor = async (seconds: number): Promise<number | null> => {
    const known = injected?.('subscription', '')?.credits;
    return known ? known(seconds) : auth('subscription').credits(seconds);
  };
  let seats = '';
  async function detect(
    locale: Brief['locale'],
    seatsFile: string,
    onChecking?: (state: Engines & { checking: true }) => void,
  ): Promise<Engines> {
    onChecking?.({ checking: true, rows: [], guidance: '', pending: policy.pending });
    seats = seatsFile;
    const ctx = context(locale, seatsFile);
    const rows: EngineRow[] = [];
    for (const source of policy.shot_sources) {
      const pinned = { provider: video.id, source };
      const match = await resolve('video', { ...ctx, pinned });
      if ('none' in match) continue;
      const credits = source === 'subscription'
        ? Object.fromEntries(await Promise.all(higgsfield.video.durations.map(async (n: number) => [n, await creditsFor(n)] as const)))
        : undefined;
      rows.push({ ...pinned, capability: 'video.shot', model: null, est_usd: null, rate, ...(credits ? { credits } : {}) });
    }
    const guidance = rows.length ? '' : await resolve('video', ctx).then((r) => ('none' in r ? r.guidance : ''));
    return { rows, guidance, pending: policy.pending };
  }
  // The picked engine first, then the next available source in policy order. A fallback never spends more than the
  // card the person approved (the pick's estimate) — a costlier source is skipped, not silently used.
  function runner(dir: string, brief: Brief, card: (reason: CostCard) => Promise<boolean> = async () => false, askBudget?: () => Promise<number | null>, maxAttempts?: number, wrapLedger?: (ledger: CostLedger) => CostLedger, askCredits: (credits: number | null) => Promise<boolean> = async () => false): ShotRunner {
    return async (shot, image, signal, note, shotApproved = false) => {
      signal.throwIfAborted();
      if (insideGit(dir)) return { reason: 'git-path' };
      const ctx = context(brief.locale, seats || join(dir, 'seats'));
      const promised = shot.pick.est_usd;
      const tried: { provider: string; source: string }[] = [];
      let pinned: { provider: string; source: string } | undefined = { provider: shot.pick.provider, source: shot.pick.source };
      for (;;) {
        signal.throwIfAborted();
        const match = await resolve('video', { ...ctx, pinned, exclude: tried });
        if ('none' in match) {
          if (!pinned) return { reason: 'failed' };
          pinned = undefined;
          continue;
        }
        const source = match.source as Source;
        tried.push({ provider: match.provider, source });
        const engine = injected?.(source, dir) ?? higgsfieldTourEngine(auth(source), dir);
        const seconds = engineSeconds(shot.dur_s, engine.durations);
        const wish = { image, seconds, prompt: dialectPrompt(shot, brief.brand, note) };
        // A clip that is already paid is only fetched: it costs nothing a second time.
        const paid = await engine.waiting?.(wish).catch(() => false) ?? false;
        const usd = paid ? 0 : estimate(source, shot.dur_s, rate);
        // Another way to pay than the one on the card: the person is told its price and asked.
        let credits = source === 'subscription' ? shot.pick.est_credits ?? null : undefined;
        if (source === 'subscription' && shot.pick.source !== 'subscription' && !paid) {
          credits = await creditsFor(seconds);
          if (credits !== 0 && !await askCredits(credits).catch(() => false)) continue;
        }
        const dearer = promised !== null && usd !== null && usd > promised ? usd : null;
        let session: ReturnType<typeof openEpisodeLedger>;
        try {
          session = openEpisodeLedger(dir, basename(dir), shot.id);
          if (maxAttempts !== undefined && session.attempts >= maxAttempts) {
            session.release();
            return { reason: 'cost' };
          }
          // A source that costs more than the approved one is never called; the ledger says so, at $0.
          if (dearer !== null) {
            try {
              session.refuse({ callId: randomUUID(), episodeId: basename(dir), provider: match.provider,
                model: source === 'subscription' ? higgsfield.cli.filmVideo.model : higgsfield.video.path, source, estimate: dearer, version: session.version });
            } finally { session.release(); }
            continue;
          }
        }
        catch { try { await card('ledger'); } catch {} return { reason: 'cost' }; }
        try {
          let budget = session.budget;
          let version = session.version;
          if (!budget && source !== 'subscription' && askBudget) {
            const limit = await askBudget();
            if (limit === null || signal.aborted) return { reason: 'cancelled' };
            try { ({ budget, version } = session.setBudget(limit)); }
            catch { try { await card('ledger'); } catch {} return { reason: 'cost' }; }
          }
          const callId = randomUUID();
          const request = { callId, episodeId: basename(dir), provider: match.provider, model: source === 'subscription' ? higgsfield.cli.filmVideo.model : higgsfield.video.path, source,
            estimate: source === 'subscription' ? 0 : promised === null && !paid ? null : usd, version, artifactId: callId,
            budget: source === 'subscription' ? { limit: 0, spent: 0 } : budget, ledger: wrapLedger ? wrapLedger(session.ledger) : session.ledger, shotApproved, card };
          const decision = await authorizeEpisodeCall(request);
          if (!decision.allowed) return { reason: decision.reason === 'budget' ? 'cancelled' : 'cost' };
          const result = await engine
            .imageToVideo(wish)
            .catch(() => ({ ok: false as const, reason: 'failed', cost_usd: null }));
          const file = result.ok ? basename(result.output) : '';
          await recordEpisodeCall({ ...request, estimate: request.estimate!, actual: billedCost(result), artifactId: file });
          // The clip is paid, or may be. Another supplier now would be a second payment.
          if (!result.ok && ['still-making', 'maybe-paid', 'not-fetched'].includes(result.reason!)) return { reason: result.reason! };
          if (!result.ok) continue;
          const attempts = tried.slice(0, -1).map((x) => x.source);
        writeFileSync(
          join(dir, provenanceFile(file)),
          JSON.stringify({
            artifact: file,
            ai_generated: true,
            generator: 'atelier-storyboard',
            provider: match.provider,
            source,
            model: null,
            shot: shot.id,
            seconds,
            prompt_sha256: createHash('sha256').update(dialectPrompt(shot, brief.brand, note)).digest('hex'),
            fallback_from: attempts,
          }) + '\n',
          { mode: 0o600 },
        );
          const billed = billedCost(result);
          return { file, seconds, source, cost_usd: billed, ...(credits == null ? {} : { credits }) };
        } finally { session.release(); }
      }
    };
  }
  return { detect, runner };
}
export function assign(shot: Shot, row: EngineRow) {
  const { rate, credits, ...pick } = row;
  shot.pick = { ...pick, est_usd: estimate(row.source, shot.dur_s, rate), ...(row.source === 'subscription' ? { est_credits: credits?.[engineSeconds(shot.dur_s)] ?? null } : {}) };
}
export function refresh(state: State, engines: Engines, fresh = false) {
  state.engines = engines;
  if (!state.board) return;
  for (const shot of shots(state.board)) {
    // The same supplier by another way (own key, subscription) goes on with the shot.
    const own = fresh ? [] : engines.rows.filter((r) => r.provider === shot.pick.provider);
    const row = own.find((r) => r.source === shot.pick.source) ?? own[0];
    // A shot that already has clips keeps them, also while its supplier is not connected.
    if (row || (engines.rows.length && (fresh || !shot.takes.length))) assign(shot, row || engines.rows[0]);
    else shot.pick.est_usd = null;
  }
}

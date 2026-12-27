// CHAT-OPENS-EVERY-SCREEN — the answer of the chat's feature_control tool → a small card (what opened, where, Close).
import { FEATURE_CLOSE_LINE, FEATURE_CLOSED_EVENT, FEATURE_OPEN_LINE, PAGE_FEATURES_GLOBAL, type FeatureClosedDetail, type FeatureRequest, type FeatureResult, type OpenFeature } from '../../../../src/maturity/desktop-features';

export interface FeatureCardData {
  readonly feature: string;
  readonly label: string;
  readonly count: number;
  /** The very terminals this answer opened: Close ends these, not ones opened before or after. */
  readonly ids?: readonly string[];
  readonly where?: OpenFeature['where'];
}

/** The tool result, however the brain's transport wrapped it (object, JSON text, MCP content list). */
function featureResult(raw: unknown, depth = 0): FeatureResult | null {
  if (depth > 5 || raw == null) return null;
  if (typeof raw === 'string') { try { return featureResult(JSON.parse(raw), depth + 1); } catch { return null; } }
  if (typeof raw !== 'object') return null;
  if (!Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    if (rec.ok === true && typeof rec.feature === 'string' && typeof rec.label === 'string' && Array.isArray(rec.open)) return rec as unknown as FeatureResult;
  }
  for (const item of Array.isArray(raw) ? raw : Object.values(raw)) { const found = featureResult(item, depth + 1); if (found) return found; }
  return null;
}

/** null = nothing to show (it was closed, asked about, or refused — the answer's own words say that). */
export function featureCardFromOutput(toolName: string, raw: unknown): FeatureCardData | null {
  if (!/(^|[._])feature_control$/.test(toolName)) return null;
  const result = featureResult(raw);
  if (!result?.ok || result.closed !== undefined || result.stopped !== undefined || !result.feature || result.feature === 'chat') return null;
  const mine = (result.open ?? []).filter((row) => row.feature === result.feature);
  if (mine.length === 0) return null;
  const opened = typeof result.opened === 'number' ? result.opened : 1;
  return { feature: result.feature, label: result.label ?? result.feature, count: opened,
    ...(Array.isArray(result.ids) ? { ids: result.ids.filter((id): id is string => typeof id === 'string') } : {}), ...(mine.at(-1)!.where ? { where: mine.at(-1)!.where } : {}) };
}

/** The main waits 1.5 s for a window to go; this is that plus the way there and back. */
const MAIN_ANSWER_MS = 5_000;
let asked = 0;

/** Ask the desktop's main (one console line) and wait for how it went. */
function askMain(page: EventTarget, line: (n: number) => string, silent: string, waitMs: number): Promise<FeatureResult> {
  const n = (asked += 1);
  return new Promise((resolve) => {
    const done = (result: FeatureResult): void => { clearTimeout(timer); page.removeEventListener(FEATURE_CLOSED_EVENT, heard); resolve(result); };
    const heard = (event: Event): void => {
      const detail = (event as CustomEvent<FeatureClosedDetail>).detail;
      if (detail?.n === n) done(detail.result);
    };
    const timer = setTimeout(() => done({ ok: false, code: 'failed', message: silent }), waitMs); // wait-reason: the app may never answer; the card then says so instead of waiting
    page.addEventListener(FEATURE_CLOSED_EVENT, heard);
    // eslint-disable-next-line no-console -- the console is the wire to the desktop main process
    console.info(line(n));
  });
}

/** Close from the card: the page closes its own views, the desktop's main closes its windows; both say how it went.
 *  null = this chat is not in the desktop app. */
export async function closeFeatureFromCard(page: EventTarget, card: FeatureCardData, confirm: boolean, waitMs = MAIN_ANSWER_MS): Promise<FeatureResult | null> {
  const handle = (page as unknown as Record<string, unknown>)[PAGE_FEATURES_GLOBAL] as ((request: FeatureRequest) => FeatureResult | Promise<FeatureResult>) | undefined;
  if (typeof handle !== 'function') return null;
  const answer = await handle({ feature: card.feature, verb: 'close', args: { ...(card.ids ? { ids: card.ids } : card.count > 1 ? { which: 'all' } : {}), ...(confirm ? { confirm: true } : {}) } });
  const native = !answer.ok && (answer.code === 'unknown-feature' || (card.where !== 'beside-chat' && answer.code === 'not-open'));
  return native ? askMain(page, (n) => `${FEATURE_CLOSE_LINE} ${card.feature} ${n}${confirm ? ' confirm' : ''}`, `${card.label} did not close.`, waitMs) : answer;
}

/** Open one of the desktop app's windows, or bring it to the front when it is open. Only inside the app: nobody else answers. */
export function openFeatureWindow(page: EventTarget, feature: string, waitMs = MAIN_ANSWER_MS): Promise<FeatureResult> {
  return askMain(page, (n) => `${FEATURE_OPEN_LINE} ${feature} ${n}`, `${feature} did not open.`, waitMs);
}

import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';

/** Process-local policy. App settings can only reduce these ceilings. */
export function parseAppLimitPolicy(text: string) {
  const policy: unknown = parse(text);
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) throw new Error('Invalid app request limits policy');
  const values = policy as Record<string, unknown>;
  if (values.version !== 1) throw new Error('Invalid app request limits policy version');
  const positiveInteger = (key: string): number => {
    const value = values[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new Error(`Invalid app request limits policy: ${key}`);
    return value;
  };
  return Object.freeze({ visitorPerMinute: positiveInteger('visitorPerMinute'), appPerMinute: positiveInteger('appPerMinute'), maxVisitors: positiveInteger('maxVisitors') });
}
export const APP_LIMIT_POLICY = parseAppLimitPolicy(readFileSync(join(policiesDir(), 'app-request-limits.yaml'), 'utf8'));
const MINUTE = 60_000;
const DAY = 86_400_000;

type Settings = { visitorPerMinute?: number; appPerMinute?: number };
type Visitor = { window: number; count: number; refused: number; blocked: boolean };
type App = { window: number; count: number; refused: number; visitors: Map<string, Visitor> };

function ceiling(value: number | undefined, maximum: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? Math.min(value, maximum) : maximum;
}

/**
 * In-memory accounting only. The caller must supply an address obtained from a
 * trusted transport, never an arbitrary forwarding header. No raw address is retained.
 * Restarting the process resets counts and blocks.
 */
export function createAppRequestLimits(now: () => number = Date.now) {
  let day = -1;
  let salt = randomBytes(32);
  const apps = new Map<string, App>();
  function rotate(time: number) {
    const current = Math.floor(time / DAY);
    if (current !== day) { day = current; salt = randomBytes(32); apps.clear(); }
  }
  function appFor(slug: string, window: number): App {
    let app = apps.get(slug);
    if (!app) { app = { window, count: 0, refused: 0, visitors: new Map() }; apps.set(slug, app); }
    if (app.window !== window) { app.window = window; app.count = 0; }
    return app;
  }
  return {
    check(slug: string, address: string, settings: Settings = {}) {
      const time = now(); rotate(time);
      const window = Math.floor(time / MINUTE);
      const app = appFor(slug, window);
      // Include the app so the same visitor cannot be correlated between apps.
      const hash = createHmac('sha256', salt).update(JSON.stringify([slug, address])).digest('hex');
      let visitor = app.visitors.get(hash);
      if (!visitor) {
        if (app.visitors.size >= APP_LIMIT_POLICY.maxVisitors) {
          app.refused++;
          return { allowed: false as const, retryAfterSeconds: Math.max(1, Math.ceil(((day + 1) * DAY - time) / 1000)) };
        }
        visitor = { window, count: 0, refused: 0, blocked: false }; app.visitors.set(hash, visitor);
      }
      if (visitor.window !== window) { visitor.window = window; visitor.count = 0; }
      const refused = visitor.blocked || visitor.count >= ceiling(settings.visitorPerMinute, APP_LIMIT_POLICY.visitorPerMinute)
        || app.count >= ceiling(settings.appPerMinute, APP_LIMIT_POLICY.appPerMinute);
      if (refused) {
        app.refused++; visitor.refused++;
        const until = visitor.blocked ? (day + 1) * DAY : (window + 1) * MINUTE;
        return { allowed: false as const, retryAfterSeconds: Math.max(1, Math.ceil((until - time) / 1000)) };
      }
      visitor.count++; app.count++;
      return { allowed: true as const };
    },
    snapshot(slug: string) {
      const time = now(); rotate(time);
      const app = apps.get(slug);
      return { refused: app?.refused ?? 0, visitors: [...(app?.visitors ?? [])]
        .map(([hash, visitor]) => ({ hash, refused: visitor.refused, blocked: visitor.blocked }))
        .sort((a, b) => b.refused - a.refused || a.hash.localeCompare(b.hash)) };
    },
    blockForDay(slug: string, hash: string): boolean {
      rotate(now());
      const visitor = apps.get(slug)?.visitors.get(hash);
      if (!visitor) return false;
      visitor.blocked = true;
      return true;
    },
  };
}

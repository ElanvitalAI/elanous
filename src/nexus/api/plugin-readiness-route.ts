/**
 * PLUGIN-READINESS-STATUS — Nexus HTTP route for installed plugin readiness & runtime signal updates.
 *
 * Serves:
 *   GET  /v1/plugins/readiness                 -> full readiness table + summary
 *   GET  /v1/plugins/readiness/:name           -> single plugin readiness entry (404 when not installed)
 *   POST /v1/plugins/readiness/:name/signals   -> record measured validation/quota/credit signals
 *
 * Values never leave the credential store; responses carry key names and status only.
 */
import {
  evaluatePluginReadiness,
  listPluginReadinessStatuses,
  recordPluginReadinessSignal,
  type PluginReadinessSignals,
} from '../../plugins/install/plugin-readiness.js';

export interface PluginReadinessRouteOptions {
  readonly root?: string;
  readonly signalsByPlugin?: Readonly<Record<string, PluginReadinessSignals>>;
}

function jsonNoStore(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function sanitizeSignalPayload(raw: unknown): Omit<PluginReadinessSignals, 'updatedAt' | 'credentialMtimeMs'> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const quotaRaw = obj.quotaBalance;
  let quotaBalance: PluginReadinessSignals['quotaBalance'];
  if (quotaRaw && typeof quotaRaw === 'object' && !Array.isArray(quotaRaw)) {
    const q = quotaRaw as Record<string, unknown>;
    quotaBalance = {
      ...(typeof q.remainingPercent === 'number' && Number.isFinite(q.remainingPercent)
        ? { remainingPercent: q.remainingPercent }
        : q.remainingPercent === null ? { remainingPercent: null } : {}),
      ...(typeof q.balanceLabel === 'string'
        ? { balanceLabel: q.balanceLabel }
        : q.balanceLabel === null ? { balanceLabel: null } : {}),
      ...(typeof q.exhausted === 'boolean'
        ? { exhausted: q.exhausted }
        : q.exhausted === null ? { exhausted: null } : {}),
    };
  }
  return {
    ...(typeof obj.keyValidationPassed === 'boolean' || obj.keyValidationPassed === null
      ? { keyValidationPassed: obj.keyValidationPassed }
      : {}),
    ...(typeof obj.creditsAvailable === 'boolean' || obj.creditsAvailable === null
      ? { creditsAvailable: obj.creditsAvailable }
      : {}),
    ...(typeof obj.keylessSupported === 'boolean' || obj.keylessSupported === null
      ? { keylessSupported: obj.keylessSupported }
      : {}),
    ...(quotaBalance ? { quotaBalance } : {}),
  };
}

export async function handlePluginReadinessRequest(
  req: Request,
  opts: PluginReadinessRouteOptions = {},
): Promise<Response | null> {
  const url = new URL(req.url);
  try {
    if (req.method === 'POST') {
      const sigMatch = /^\/v1\/plugins\/readiness\/([a-z0-9][a-z0-9-]{1,39})\/signals$/.exec(url.pathname);
      if (!sigMatch) return null;
      const name = sigMatch[1]!;
      let body: unknown;
      try {
        body = await req.json();
      } catch {
        return jsonNoStore({ ok: false, error: 'invalid-json' }, 400);
      }
      const sanitized = sanitizeSignalPayload(body);
      if (!sanitized) return jsonNoStore({ ok: false, error: 'invalid-signals-payload' }, 400);
      recordPluginReadinessSignal(name, sanitized, opts.root);
      const entry = evaluatePluginReadiness(name, {
        ...(opts.root ? { root: opts.root } : {}),
        signals: opts.signalsByPlugin?.[name],
      });
      if (!entry.installed) {
        return jsonNoStore({ ok: false, error: 'plugin-not-installed', plugin: entry }, 404);
      }
      return jsonNoStore({ ok: true, plugin: entry });
    }
    if (req.method !== 'GET') return null;
    if (url.pathname === '/v1/plugins/readiness') {
      const snapshot = listPluginReadinessStatuses({
        ...(opts.root ? { root: opts.root } : {}),
        ...(opts.signalsByPlugin ? { signalsByPlugin: opts.signalsByPlugin } : {}),
      });
      return jsonNoStore({ ok: true, ...snapshot });
    }
    const match = /^\/v1\/plugins\/readiness\/([a-z0-9][a-z0-9-]{1,39})$/.exec(url.pathname);
    if (match) {
      const name = match[1]!;
      const entry = evaluatePluginReadiness(name, {
        ...(opts.root ? { root: opts.root } : {}),
        signals: opts.signalsByPlugin?.[name],
      });
      if (!entry.installed) {
        return jsonNoStore({ ok: false, error: 'plugin-not-installed', plugin: entry }, 404);
      }
      return jsonNoStore({ ok: true, plugin: entry });
    }
    return null;
  } catch {
    return jsonNoStore({ ok: false, error: 'plugin-readiness-unavailable' }, 503);
  }
}

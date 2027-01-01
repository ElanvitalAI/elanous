// /v1/instant-apps — behind the same check as the chat (the owner of this computer), no door of its own.
import { ask, translate, wavOf, type AbilityDeps } from './abilities.js';
import type { Hearings } from './hearing.js';
import type { InstantAppStore } from './store.js';
import { debug } from '../debug/log.js';
import { dirname } from 'node:path';
import { handleAppComments } from '../app-card/acts/comments.js';
import { rollback, RollbackActError } from '../app-card/acts/rollback.js';

/** Web links of an app (nexus/api/app-link.ts): made, listed and ended by the owner of this computer only; a link cannot reach this act. */
export interface AppLinks {
  readonly list: () => readonly { readonly id: string; readonly app: string; readonly expiresAt: string }[];
  readonly make: (app: string, req: Request) => Promise<{ readonly id: string; readonly url: string; readonly qr: string; readonly expiresAt: string } | null>;
  readonly end: (id: string) => boolean;
}

export const INSTANT_APPS_PATH = '/v1/instant-apps';
export const isInstantAppsPath = (pathname: string): boolean => pathname === INSTANT_APPS_PATH || pathname.startsWith(`${INSTANT_APPS_PATH}/`);

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export async function handleInstantApps(req: Request, store: InstantAppStore, deps: AbilityDeps, hearings?: Hearings, links?: AppLinks): Promise<Response> {
  const url = new URL(req.url);
  const [slug, act] = url.pathname.slice(INSTANT_APPS_PATH.length + 1).split('/');
  if (req.method === 'GET') {
    if (!slug) return json({ apps: store.list(), links: links?.list() ?? [] });
    const app = store.read(slug);
    if (act === 'comments') {
      if (!app) return json({ error: 'no-such-app' }, 404);
      const author = req.headers.get('x-elanous-link-role') === 'invited' ? 'invited' : 'owner';
      return handleAppComments(req, { root: dirname(store.root), appSlug: slug, currentVersion: String(app.current), author });
    }
    if (!app) return json({ error: 'no-such-app' }, 404);
    const requested = url.searchParams.get('v');
    if (requested !== null && (!/^[1-9][0-9]*$/u.test(requested) || !Number.isSafeInteger(Number(requested)))) {
      return json({ error: 'version-unavailable' }, 404);
    }
    const page = store.page(slug, requested === null ? undefined : Number(requested));
    return page ? json({ app, page }) : json({ error: requested === null ? 'no-such-app' : 'version-unavailable' }, 404);
  }
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  if (act === 'comments') {
    const app = slug ? store.read(slug) : null;
    if (!app) return json({ error: 'no-such-app' }, 404);
    const author = req.headers.get('x-elanous-link-role') === 'invited' ? 'invited' : 'owner';
    return handleAppComments(req, { root: dirname(store.root), appSlug: slug!, currentVersion: String(app.current), author });
  }
  if (act === 'hear') {
    if (!slug || !store.read(slug)?.allowed?.includes('microphone')) return json({ error: 'not-allowed' }, 403);
    const id = url.searchParams.get('id');
    if (id && url.searchParams.has('stop')) { hearings?.stop(slug, id); return new Response(null, { status: 204 }); }
    if (id) return hearings?.push(slug, id, new Uint8Array(await req.arrayBuffer())) ? new Response(null, { status: 204 }) : json({ error: 'ended' }, 410);
    const language = url.searchParams.get('language');
    const heard = await hearings?.start(slug, language && /^[a-z]{2,3}$/u.test(language) ? language : undefined).catch((error: unknown) => {
      debug.log('instant-apps', 'hear.no-service', { error: String(error).slice(0, 160) }, { level: 'warn' });
      return null;
    });
    return heard ?? json({ error: 'no-live-hearing' }, 503);
  }
  const raw = await req.text();
  const sentBytes = Buffer.byteLength(raw);
  const body = (() => { try { return JSON.parse(raw) as Record<string, unknown>; } catch { return null; } })();
  if (!body) return json({ error: 'body' }, 400);
  if (!slug) {
    const saved = store.save(String(body.slug ?? ''), String(body.title ?? ''), String(body.html ?? ''));
    return saved.ok ? json({ app: saved.app, added: saved.added, version: saved.version }) : json({ error: saved.error }, 400);
  }
  if (!store.read(slug)) return json({ error: 'no-such-app' }, 404);
  if (act === 'use') {
    try {
      const result = await rollback({ appId: `page:${slug}`, versionId: typeof body.version === 'number' || typeof body.version === 'string' ? body.version : '' }, { instantApps: store });
      return json({ app: result.app });
    } catch (error) {
      if (error instanceof RollbackActError && (error.code === 'invalid-request' || error.code === 'version-not-found')) return json({ error: 'no-such-version' }, 404);
      debug.log('instant-apps', 'use.failed', { slug, error: String(error) }, { level: 'warn' });
      return json({ error: 'restore-failed' }, 502);
    }
  }
  if (act === 'allow') { const app = store.allow(slug, String(body.ability), body.on === true); return app ? json({ app }) : json({ error: 'ability' }, 400); }
  if (act === 'link') { const made = await links?.make(slug, req); return made ? json(made) : json({ error: 'no-private-network' }, 503); }
  if (act === 'unlink') { const mine = links?.list().some((one) => one.app === slug && one.id === body.id); return json({ ok: mine ? links!.end(String(body.id)) : false }); }
  // Fail closed until this surface can obtain a bound owner approval. Do not revoke
  // links or move the app before approval is available.
  if (act === 'put-away') return json({ error: 'owner-approval-required' }, 403);
  const started = Date.now();
  try {
    if (act === 'translate' || act === 'ask') {
      const measured: AbilityDeps = { ...deps, answer: async (messages, options) => {
        store.recordAiCall(slug);
        return deps.answer(messages, options);
      } };
      const out = await (act === 'translate' ? translate(measured, body) : ask(measured, body));
      debug.log('instant-apps', act, { slug, ms: Date.now() - started, ok: !!out });
      if (!out) return json({ error: 'words' }, 400);
      store.recordSent(slug, sentBytes);
      return json(out);
    }
    if (act === 'speak') {
      const text = typeof body.text === 'string' ? body.text.trim().slice(0, deps.policy.speakChars) : '';
      if (!text) return json({ error: 'words' }, 400);
      const sound = await deps.speak(text, typeof body.language === 'string' ? body.language : undefined);
      debug.log('instant-apps', 'speak', { slug, ms: Date.now() - started, ok: !!sound });
      return sound ? new Response(new Uint8Array(wavOf(sound.pcm, sound.sampleRate, sound.channels)), { headers: { 'content-type': 'audio/wav', 'cache-control': 'no-store' } }) : json({ error: 'no-voice' }, 503);
    }
  } catch (error) {
    debug.log('instant-apps', 'failed', { slug, act, ms: Date.now() - started, error: String(error).slice(0, 200) }, { level: 'warn' });
    return json({ error: 'failed' }, 502);
  }
  return json({ error: 'no-such-act' }, 404);
}

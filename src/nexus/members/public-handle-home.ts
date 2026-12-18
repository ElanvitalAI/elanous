import { HANDLE_PATTERN, STATIC_DISPATCH_HANDLE_NAMES } from './member-handle-suggest.js';
import type { MemberStore } from './member-store.js';

export const PUBLIC_HANDLE_HOME = '/v1/members/public-home';

export function isPublicHomeHandle(handle: string): boolean {
  return HANDLE_PATTERN.test(handle) && !STATIC_DISPATCH_HANDLE_NAMES.has(handle);
}

// Only a DNS label is public. Never reuse the authenticated account renderer here.
export const publicHomeHeaders = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

export function publicHandleHome(store: MemberStore, url: URL): Response {
  const handle = url.searchParams.get('handle') ?? '';
  const owner = isPublicHomeHandle(handle) && store.memberForHandle(handle);
  if (!owner || store.memberForPublicUserSlug(handle) !== owner || !store.activeForAuth(owner)) {
    return new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } });
  }
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>@${handle} · Elanous</title><main><h1>@${handle}</h1><p>Welcome to my public home on Elanous.</p></main></html>`, { headers: { ...publicHomeHeaders, 'x-elanous-public-home': handle } });
}

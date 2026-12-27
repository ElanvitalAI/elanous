/** What the relay needs to ask the member server for the public page of a handle. */
import { HANDLE_PATTERN, STATIC_DISPATCH_HANDLE_NAMES } from './handle-shape.js';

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

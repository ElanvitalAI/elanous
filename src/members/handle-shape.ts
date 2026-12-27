/** The shape of a public handle, needed by clients and the relay as well as by the member server. */
export const HANDLE_PATTERN = /^[a-z][a-z0-9]{2,19}$/;

/**
 * Bare names the relay refuses as a user label or serves from a fixed route. The first six repeat the literal list in relay-server.ts
 * (bare handle check) and public-app-auto-registration.ts; `app` and `v1` are the web app and API path roots. A test pins the relay literal.
 * 출처: src/relay/relay-server.ts bare handle check.
 */
export const STATIC_DISPATCH_HANDLE_NAMES: ReadonlySet<string> = new Set(['www', 'docs', 'api', 'admin', 'relay', 'mail', 'app', 'v1']);

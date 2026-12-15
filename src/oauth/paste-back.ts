/** Treat pasted redirects as data. Callers exchange only a code for their own pending flow. */
export function parseOAuthPasteBack(value: unknown, expected: URL): URL | undefined {
  if (typeof value !== 'string' || value.length > 8192) return;
  try {
    const url = new URL(value.trim());
    if (url.origin !== expected.origin || url.pathname !== expected.pathname ||
        url.username || url.password || url.hash ||
        url.searchParams.getAll('state').length !== 1 ||
        url.searchParams.getAll('code').length > 1) return;
    return url;
  } catch {
    return;
  }
}

/** Trusted policy, never populated from tool arguments or page text. */
export interface OAuthApp {
  authorization_url: string;
  client_id: string;
  redirect_uri: string;
  scopes: readonly string[];
}

export function parseOAuthApps(raw: unknown): readonly OAuthApp[] {
  if (!Array.isArray(raw)) throw new Error('oauth.allowed_apps must be a list');
  return raw.map((row): OAuthApp => {
    if (!row || typeof row !== 'object' ||
        !['authorization_url', 'client_id', 'redirect_uri'].every(k => typeof row[k] === 'string' && row[k].trim()) ||
        !Array.isArray(row.scopes) || !row.scopes.every((s: unknown) => typeof s === 'string' && s.trim())) {
      throw new Error('Invalid oauth.allowed_apps entry');
    }
    const endpoint = new URL(row.authorization_url);
    const redirect = new URL(row.redirect_uri);
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
        !['http:', 'https:'].includes(redirect.protocol) || redirect.username || redirect.password || redirect.hash) {
      throw new Error('Invalid OAuth app endpoint');
    }
    return { authorization_url: endpoint.href, client_id: row.client_id, redirect_uri: redirect.href, scopes: [...row.scopes] };
  });
}

export function allowsOAuthConsent(start: string, current: string, apps: readonly OAuthApp[]): boolean {
  try {
    const request = new URL(start);
    const page = new URL(current);
    if (page.origin !== request.origin || page.username || page.password) return false;
    const keys = ['client_id', 'redirect_uri', 'scope'] as const;
    if (keys.some(k => request.searchParams.getAll(k).length > 1 || page.searchParams.getAll(k).length > 1)) return false;
    // A provider may remove query parameters on its consent page, but cannot change their values.
    if (keys.some(k => page.searchParams.has(k) && page.searchParams.get(k) !== request.searchParams.get(k))) return false;
    const scopes = (request.searchParams.get('scope') ?? '').split(/\s+/).filter(Boolean);
    return apps.some(app => app.authorization_url === request.origin + request.pathname &&
      app.client_id === request.searchParams.get('client_id') && app.redirect_uri === request.searchParams.get('redirect_uri') &&
      scopes.every(scope => app.scopes.includes(scope)));
  } catch { return false; }
}

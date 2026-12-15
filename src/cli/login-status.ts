import type { Command } from 'commander';
import { isCodexStoreKey } from '../oauth/codex-account.js';
import { refreshCodexTokens as refreshCodex } from '../oauth/codex.js';
import { expiresAtFromSeconds, type listProviders, type loadTokens, type OAuthTokens } from '../oauth/store.js';
import type * as ui from '../ui.js';

interface LoginStatusDeps {
  listAuthProviders: typeof listProviders;
  loadTokens: typeof loadTokens;
  refreshCodexTokens?: typeof refreshCodex;
  saveTokens: (provider: string, tokens: OAuthTokens) => void;
  ui: Pick<typeof ui, 'info' | 'header'>;
  print?: (line: string) => void;
}

export function registerLoginStatus(loginCmd: Command, deps: LoginStatusDeps): void {
  const { listAuthProviders, loadTokens, refreshCodexTokens = refreshCodex, saveTokens, ui, print = console.log } = deps;
  loginCmd
    .command('status')
    .description('List providers that have OAuth tokens on file')
    .option('--json', 'List provider sign-in flags without account or token details')
    .option('--refresh', 'With --json, try refreshing expired Codex credentials once')
    .action(async (opts: { json?: boolean; refresh?: boolean }) => {
      const names = listAuthProviders();
      if (opts.json) {
        const rows = [];
        for (const provider of names) {
          const tokens = loadTokens(provider)?.tokens;
          const now = Date.now();
          if (typeof tokens?.accessToken !== 'string' || !tokens.accessToken.trim()) {
            rows.push({ provider, signedIn: false });
          } else if (tokens.expiresAt == null || tokens.expiresAt > now) {
            rows.push({ provider, signedIn: true });
          } else if (!(tokens.expiresAt <= now) || typeof tokens.refreshToken !== 'string' || !tokens.refreshToken.trim()) {
            rows.push({ provider, signedIn: false });
          } else if (!opts.refresh || !isCodexStoreKey(provider)) {
            rows.push({ provider, signedIn: false, refreshable: true });
          } else {
            // Automatic account rotation could attest a different provider row.
            try {
              const fresh = await refreshCodexTokens(tokens.refreshToken);
              const expiresAt = expiresAtFromSeconds(fresh.expires_in);
              if (!fresh.access_token.trim() || !fresh.refresh_token.trim() || (expiresAt != null && expiresAt <= Date.now())) {
                rows.push({ provider, signedIn: false, refreshable: false });
                continue;
              }
              saveTokens(provider, { ...tokens, accessToken: fresh.access_token, refreshToken: fresh.refresh_token,
                expiresAt, scope: fresh.scope ?? tokens.scope, tokenType: fresh.token_type ?? tokens.tokenType });
              rows.push({ provider, signedIn: true });
            } catch {
              rows.push({ provider, signedIn: false, refreshable: false });
            }
          }
        }
        print(JSON.stringify(rows));
        return;
      }
      if (names.length === 0) {
        ui.info('No OAuth tokens stored. Try `elanous login openai-codex`.');
        return;
      }
      ui.header('OAuth providers');
      for (const name of names) {
        const state = loadTokens(name);
        // CODEX-OWNER-SELF-REFRESH — a row without `tokens` (account home only) is listed, not a crash.
        if (!state?.tokens) { print(`  ${name.padEnd(14)} ${state?.authMode ?? '-'}  (no tokens on file)`); continue; }
        const exp = state.tokens.expiresAt;
        const when = exp
          ? (Date.now() > exp ? 'EXPIRED' : `~${Math.round((exp - Date.now()) / 60000)}min left`)
          : 'no expiry';
        print(`  ${name.padEnd(14)} ${state.authMode ?? '-'}  refreshed ${state.lastRefresh}  (${when})`);
      }
    });
}

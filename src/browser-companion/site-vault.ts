// ELANOUS-BROWSER-EXT-ACCOUNT — the companion hub's vault: the same `eln secret` store `eln secret set site:<host>:password`
// writes, read in the hub's own process (the hub runs inside the Elanous CLI, so it loads the vault backend directly — the
// desktop app, which is Node, goes through `elanous secret site <host>` instead). `has` reads ids only; `read` runs after the
// person allowed the fill, right before the values are set on the page. Values go nowhere else: no log line, no result.

import { credentialIds, type CredentialRules, type SiteVault } from '../browser-shared/site-credentials.js';

export function liveSiteVault(rules: CredentialRules): SiteVault {
  // Loaded on first use: `companion serve` should not pay for the vault backend until a sign-in is asked for.
  const backend = async () => {
    const secrets = await import('../nexus/config/secrets/index.js');
    secrets.selectBackendFromConfig();
    return secrets;
  };
  return {
    async has(host) {
      const ids = credentialIds(host, rules);
      const present = new Set(await (await backend()).listSecretIdsAsync());
      return { username: present.has(ids.username), password: present.has(ids.password) };
    },
    async read(host) {
      const ids = credentialIds(host, rules);
      const secrets = await backend();
      const [username, password] = await Promise.all([secrets.getSecretAsync(ids.username), secrets.getSecretAsync(ids.password)]);
      return { ...(username ? { username } : {}), ...(password ? { password } : {}) };
    },
  };
}

// ELANOUS-BROWSER-EXT-ACCOUNT — the companion hub's vault: the same `eln secret` store `eln secret set site:<host>:password`
// writes, read in the hub's own process (the hub runs inside the Elanous CLI, so it loads the vault backend directly — the
// desktop app, which is Node, goes through `elanous secret site <host>` instead). `has` reads ids only; `read` runs after the
// person allowed the fill, right before the values are set on the page. Values go nowhere else: no log line, no result.

import { randomBytes, randomUUID } from 'node:crypto';
import rotationPolicy from '../../graphs/policies/browser-password-rotation.yaml';
import { credentialIds, type CredentialRules, type SiteVault } from '../browser-shared/site-credentials.js';
import { bitwardenSiteVault } from './bitwarden-vault.js';
import { externalVaultPolicy, opSiteVault, type ExternalVaultPolicy } from './op-site-vault.js';

export function liveSiteVault(rules: CredentialRules, policy: ExternalVaultPolicy = externalVaultPolicy, env: NodeJS.ProcessEnv = process.env): SiteVault {
  if (policy.provider === 'op') return opSiteVault(policy.op, env);
  if (policy.provider === 'bw' && policy.bw) return bitwardenSiteVault(rules, policy.bw);
  if (policy.provider !== 'local') throw new Error('Unknown browser credential provider. Check browser-external-vault policy.');
  // Loaded on first use: `companion serve` should not pay for the vault backend until a sign-in is asked for.
  const backend = async () => {
    const secrets = await import('../nexus/config/secrets/index.js');
    secrets.selectBackendFromConfig();
    return secrets;
  };
  const rotating = new Set<string>();
  // One pending change per site. It names the revision slot that holds both passwords, so it survives a hub restart.
  const pendingId = (id: string) => `${id}:pending`;
  return {
    async listPendingRotations() {
      const suffix = `${rules.passwordSuffix}:pending`;
      const ids = await (await backend()).listSecretIdsAsync();
      return ids.flatMap((id) => {
        if (!id.startsWith(rules.idPrefix) || !id.endsWith(suffix)) return [];
        const site = id.slice(rules.idPrefix.length, -suffix.length);
        return /^[a-z0-9.-]+$/.test(site) && credentialIds(site, rules).password + ':pending' === id
          ? [{ site, since: '' }] : [];
      });
    },
    async rotate(host, inject) {
      const id = credentialIds(host, rules).password;
      if (rotating.has(id)) throw new Error('Password rotation is already in progress.');
      rotating.add(id);
      const revision = `${id}:revision:${randomUUID()}`;
      try {
        const secrets = await backend();
        const previous = await secrets.getSecretAsync(id);
        if (!previous) throw new Error('missing password');
        const bytes = Math.max(rotationPolicy.min_bytes, Math.min(rotationPolicy.max_bytes, Math.trunc(Number(rotationPolicy.random_bytes) || rotationPolicy.min_bytes)));
        const next = randomBytes(bytes).toString('base64url') + 'aA1!';
        if (await secrets.getSecretAsync(pendingId(id)) !== undefined) throw new Error('pending rotation');
        // Persist a recoverable version before any page mutation, including ambiguous submission failures.
        // The saved sign-in is not touched here: filling or submitting a form does not prove that the site took the password.
        await secrets.setSecretAsync(revision, JSON.stringify({ previous, next }));
        await secrets.setSecretAsync(pendingId(id), revision);
        await inject(previous, next);
        return revision;
      } catch {
        // Neither backend nor page exception text is safe to expose.
        throw new Error(`Password rotation incomplete. The saved sign-in is unchanged. Ask the person to check the site and vault recovery slot ${revision}.`);
      } finally { rotating.delete(id); }
    },
    async settleRotation(host, accepted) {
      const id = credentialIds(host, rules).password;
      if (rotating.has(id)) throw new Error('Password rotation is already in progress.');
      rotating.add(id);
      try {
        const secrets = await backend();
        const revision = await secrets.getSecretAsync(pendingId(id));
        const kept = revision?.startsWith(`${id}:revision:`) ? await secrets.getSecretAsync(revision) : undefined;
        if (!revision || !kept) throw new Error('missing revision');
        const { previous, next } = JSON.parse(kept) as { previous: string; next: string };
        const current = await secrets.getSecretAsync(id);
        // current === next: an earlier run stopped between saving the password and clearing the pending mark.
        const other = current !== previous && current !== next;
        const answered = accepted ? next : previous;
        if (!other && current !== answered) await secrets.setSecretAsync(id, answered);
        await secrets.deleteSecretAsync(pendingId(id)); // The revision slot stays, so neither password is lost.
        return { revision, outcome: other ? 'kept-other' : accepted ? 'accepted' : 'rejected' };
      } catch {
        throw new Error('The password change could not be settled. No saved password was removed. Ask the person to check the vault, then retry.');
      } finally { rotating.delete(id); }
    },
    async has(host) {
      const ids = credentialIds(host, rules);
      const present = new Set(await (await backend()).listSecretIdsAsync());
      return { username: present.has(ids.username), password: present.has(ids.password),
        ...(present.has(pendingId(ids.password)) ? { pendingRotation: true as const } : {}) };
    },
    async read(host) {
      const ids = credentialIds(host, rules);
      const secrets = await backend();
      const [username, password] = await Promise.all([secrets.getSecretAsync(ids.username), secrets.getSecretAsync(ids.password)]);
      return { ...(username ? { username } : {}), ...(password ? { password } : {}) };
    },
  };
}

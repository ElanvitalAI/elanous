// ELANOUS-BROWSER-EXT-ACCOUNT — the companion hub's vault: the same local `eln secret` store
// writes, read in the hub's own process (the hub runs inside the Elanous CLI, so it loads the vault backend directly — the
// desktop app, which is Node, goes through `elanous secret site <host>` instead). `has` reads ids only; `read` runs after the
// person allowed the fill, right before the values are set on the page. Values go nowhere else: no log line, no result.

import { randomUUID } from 'node:crypto';
import { newPassword } from '../browser-shared/new-password.js';
import { credentialIds, selectSiteCredentialIds, signUpMarkId, siteAccountTag, type CredentialRules, type SiteVault } from '../browser-shared/site-credentials.js';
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
  const pairIds = async (host: string, account?: string) => {
    const secrets = await backend();
    return selectSiteCredentialIds(host, rules, account, undefined, id => secrets.getSecretAsync(id), () => secrets.listSecretIdsAsync());
  };
  return {
    async listAccounts(host) {
      const secrets = await backend();
      const ids = await secrets.listSecretIdsAsync();
      const base = credentialIds(host, rules);
      const prefix = `${base.username}-`;
      const names = new Set<string>();
      const present = new Set(ids);
      for (const id of ids) {
        if (!id.startsWith(prefix) || !/^[0-9a-f]{16}$/.test(id.slice(prefix.length))) continue;
        if (!present.has(`${base.password}-${id.slice(prefix.length)}`)) continue;
        if (present.has(signUpMarkId(id)!)) continue; // nobody saw this sign-up succeed; the shared tab has no way to say so
        const value = await secrets.getSecretAsync(id);
        if (typeof value === 'string' && value && siteAccountTag(host, value) === id.slice(prefix.length)) names.add(value);
      }
      const [legacyUsername, legacyPassword] = await Promise.all([secrets.getSecretAsync(base.username), secrets.getSecretAsync(base.password)]);
      if (typeof legacyUsername === 'string' && legacyUsername && typeof legacyPassword === 'string' && legacyPassword) names.add(legacyUsername);
      return [...names];
    },
    async listPendingRotations() {
      const pendingSuffix = ':pending';
      const secrets = await backend();
      const ids = await secrets.listSecretIdsAsync();
      return (await Promise.all(ids.flatMap((id) => {
        if (!id.startsWith(rules.idPrefix) || !id.endsWith(pendingSuffix)) return [];
        const raw = id.slice(rules.idPrefix.length, -pendingSuffix.length);
        const marker = `${rules.passwordSuffix}-`;
        const taggedAt = raw.lastIndexOf(marker);
        const tagged = taggedAt > 0 && /^[0-9a-f]{16}$/.test(raw.slice(taggedAt + marker.length)) ? raw.slice(0, taggedAt) : undefined;
        const site = tagged ?? (raw.endsWith(rules.passwordSuffix) ? raw.slice(0, -rules.passwordSuffix.length) : undefined);
        if (!site || !/^[a-z0-9.-]+$/.test(site)) return [];
        const tag = tagged ? raw.slice(taggedAt + marker.length) : undefined;
        const expected = tag ? `${rules.idPrefix}${site}${rules.passwordSuffix}-${tag}${pendingSuffix}` : credentialIds(site, rules).password + pendingSuffix;
        if (expected !== id) return [];
        return [secrets.getSecretAsync(id).then(async revisionId => {
          const row = revisionId ? await secrets.getSecretAsync(revisionId) : undefined;
          let account: string | undefined;
          try { const parsed = row ? JSON.parse(row) as { account?: unknown } : {}; if (typeof parsed.account === 'string' && parsed.account) account = parsed.account; } catch { /* malformed recovery rows remain metadata-only */ }
          return { site, since: '', ...(account ? { account } : {}) };
        })];
      }))).filter((row): row is { site: string; since: string; account?: string } => !!row);
    },
    async rotate(host, inject, account, most) {
      const pair = await pairIds(host, account);
      const id = pair.primary.password;
      if (rotating.has(id)) throw new Error('Password rotation is already in progress.');
      rotating.add(id);
      const revision = account ? `browser-rotation:${randomUUID()}` : `${id}:revision:${randomUUID()}`;
      try {
        const secrets = await backend();
        const previous = await secrets.getSecretAsync(id);
        if (!previous) throw new Error('missing password');
        const next = newPassword(most ?? null);
        if (!next) throw new Error('password limit too short');
        if (await secrets.getSecretAsync(pendingId(id)) !== undefined) throw new Error('pending rotation');
        // Persist a recoverable version before any page mutation, including ambiguous submission failures.
        // The saved sign-in is not touched here: filling or submitting a form does not prove that the site took the password.
        await secrets.setSecretAsync(revision, JSON.stringify({ previous, next, ...(pair.secondary ? { secondary: pair.secondary.password, secondaryPrevious: await secrets.getSecretAsync(pair.secondary.password) } : {}), ...(account ? { account: account.trim().normalize('NFC').toLowerCase() } : {}) }));
        await secrets.setSecretAsync(pendingId(id), revision);
        await inject(previous, next);
        return revision;
      } catch {
        // Neither backend nor page exception text is safe to expose.
        throw new Error(`Password rotation incomplete. The saved sign-in is unchanged. Ask the person to check the site and vault recovery slot ${revision}.`);
      } finally { rotating.delete(id); }
    },
    async settleRotation(host, accepted, account) {
      const pair = await pairIds(host, account);
      const id = pair.primary.password;
      if (rotating.has(id)) throw new Error('Password rotation is already in progress.');
      rotating.add(id);
      try {
        const secrets = await backend();
        const revision = await secrets.getSecretAsync(pendingId(id));
        const kept = revision && (account ? revision.startsWith('browser-rotation:') : revision.startsWith(`${id}:revision:`)) ? await secrets.getSecretAsync(revision) : undefined;
        if (!revision || !kept) throw new Error('missing revision');
        const { previous, next, secondary, secondaryPrevious } = JSON.parse(kept) as { previous: string; next: string; secondary?: string; secondaryPrevious?: string };
        const current = await secrets.getSecretAsync(id);
        // current === next: an earlier run stopped between saving the password and clearing the pending mark.
        const other = current !== previous && current !== next;
        const answered = accepted ? next : previous;
        if (!other && current !== answered) await secrets.setSecretAsync(id, answered);
        if (!other && secondary && secondaryPrevious !== undefined) {
          const secondaryCurrent = await secrets.getSecretAsync(secondary);
          if (secondaryCurrent === secondaryPrevious) await secrets.setSecretAsync(secondary, answered);
        }
        // A conflicting saved password requires user recovery; keep the marker so restart asks again.
        if (!other) await secrets.deleteSecretAsync(pendingId(id)); // The revision slot stays, so neither password is lost.
        return { revision, outcome: other ? 'kept-other' : accepted ? 'accepted' : 'rejected' };
      } catch {
        throw new Error('The password change could not be settled. No saved password was removed. Ask the person to check the vault, then retry.');
      } finally { rotating.delete(id); }
    },
    async has(host, account) {
      const ids = (await pairIds(host, account)).primary;
      const secrets = await backend();
      const present = new Set(await secrets.listSecretIdsAsync());
      const username = present.has(ids.username), password = present.has(ids.password);
      let complete = account ? username && password : undefined;
      if (account && !complete) {
        const legacy = credentialIds(host, rules);
        const [legacyUsername, legacyPassword] = await Promise.all([secrets.getSecretAsync(legacy.username), secrets.getSecretAsync(legacy.password)]);
        complete = typeof legacyUsername === 'string' && !!legacyUsername && typeof legacyPassword === 'string' && !!legacyPassword && siteAccountTag(host, legacyUsername) === siteAccountTag(host, account);
      }
      return { username: complete ?? username, password: complete ?? password,
        ...(account && complete && ids.username === credentialIds(host, rules).username ? { legacy: true as const } : {}),
        ...(present.has(pendingId(ids.password)) ? { pendingRotation: true as const } : {}) };
    },
    async read(host, account) {
      const ids = (await pairIds(host, account)).primary;
      const secrets = await backend();
      const [username, password] = await Promise.all([secrets.getSecretAsync(ids.username), secrets.getSecretAsync(ids.password)]);
      if (account && (typeof username !== 'string' || !username || typeof password !== 'string' || !password || siteAccountTag(host, username) !== siteAccountTag(host, account))) return {};
      return { ...(username ? { username } : {}), ...(password ? { password } : {}) };
    },
  };
}

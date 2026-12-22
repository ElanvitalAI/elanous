import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { elanousConfigDir } from '../nexus/config/paths.js';
import { readVaultMeta } from '../nexus/config/secrets/vault/meta.js';

/** Read only metadata and the receipt for the current expiry generation. Never open secret envelopes. */
export function readCredentialRenewalReport(dir = join(elanousConfigDir(), 'vault'), now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const credentials = readVaultMeta(dir).items.map(item => {
    let renewal = 'not-attempted';
    let at: string | undefined;
    if (item.expiresAt) {
      const key = createHash('sha256').update(JSON.stringify([item.id, item.expiresAt])).digest('hex');
      let raw: string | undefined;
      try { raw = readFileSync(join(dir, 'renewals', key + '.json'), 'utf8'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      if (raw !== undefined) {
        const receipt = JSON.parse(raw);
        if (!receipt || receipt.id !== item.id || receipt.expiresAt !== item.expiresAt ||
            !['pending', 'stored', 'handoff', 'skipped'].includes(receipt.outcome) ||
            typeof receipt.at !== 'string' || !Number.isFinite(Date.parse(receipt.at)) || Date.parse(receipt.at) > now.getTime()) {
          throw new Error('Invalid renewal receipt');
        }
        renewal = receipt.outcome;
        at = new Date(receipt.at).toISOString();
      }
    }
    return { id: item.id, provider: item.provider, ownerHost: item.ownerHost,
      expiresAt: item.expiresAt ?? null,
      expiry: !item.expiresAt ? 'unknown' : Date.parse(item.expiresAt) <= now.getTime() ? 'expired' : 'valid',
      renewal, at: at ?? null, today: at?.slice(0, 10) === day };
  }).sort((a, b) => a.id.localeCompare(b.id));
  return { day, asOf: now.toISOString(), credentials,
    renewedToday: credentials.filter(row => row.today && row.renewal === 'stored').length,
    needsAttention: credentials.filter(row => row.expiry === 'expired' || ['pending', 'handoff'].includes(row.renewal)).length };
}

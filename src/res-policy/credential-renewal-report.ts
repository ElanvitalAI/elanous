import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { elanousConfigDir } from '../nexus/config/paths.js';
import { readVaultMeta } from '../nexus/config/secrets/vault/meta.js';

// Date.parse normalizes impossible calendar dates, so validate the written date first.
function validReceiptTime(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1]! && Number.isFinite(Date.parse(value));
}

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
            typeof receipt.at !== 'string' || !validReceiptTime(receipt.at) || Date.parse(receipt.at) > now.getTime()) {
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

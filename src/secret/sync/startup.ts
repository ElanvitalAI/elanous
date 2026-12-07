import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DecisionLedger } from '../../decisions/decision-ledger.js';
import { secretsPath } from '../../nexus/config/paths.js';
import { readRequiredSecretGeneration } from './generation.js';

export function assertSecretStoreReady(path = secretsPath()): void {
  const root = dirname(path);
  const required = readRequiredSecretGeneration(root);
  if (required === undefined) return;

  try {
    const store = JSON.parse(readFileSync(path, 'utf8'));
    if (store.version === 1 && Number.isSafeInteger(store.syncGeneration) && store.syncGeneration >= required
      && store.secrets && typeof store.secrets === 'object' && !Array.isArray(store.secrets)
      && Object.values(store.secrets).every(value => typeof value === 'string')) return;
  } catch {
    // Parse and filesystem errors can include fragments of the store.
  }
  const ref = `secret-sync:store-recovery:${required}`;
  const reason = `Secret store missing, unreadable, or stale. Restore sync generation ${required} before starting Nexus.`;
  const card = new DecisionLedger({ stateDir: root }).raiseOnce({
    title: 'Restore the HQ secret store',
    category: 'secret',
    scqa: {
      s: `This installation recorded secret sync generation ${required}.`,
      c: 'Nexus could not verify the local store at that generation.',
      q: 'How should the store be recovered?',
      a: 'Restore the sealed copy and retry startup.',
    },
    options: [
      { key: 'a', label: 'Restore sealed copy', consequence: 'Retry Nexus after the required generation is present.' },
      { key: 'b', label: 'Keep Nexus stopped', consequence: 'Investigate the last verified generation before recovery.' },
    ],
    recommendation: { option: 'a', why: 'The existing credential inventory must survive recovery.' },
    raisedBy: { agent: 'nexus:secret-sync', track: 'TC' },
    refs: [ref],
  }, ref);
  throw new Error(`${reason} Decision ${card.id}.`);
}

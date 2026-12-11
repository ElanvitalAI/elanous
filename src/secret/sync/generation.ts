import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DecisionLedger } from '../../decisions/decision-ledger.js';

/** Raise one owner decision for a specific destination and set of names; this does not grant access. */
export function requestSecretCloudScope(stateDir: string, bucket: string, names: readonly string[]): { id: string; status: string } {
  if (!/^[a-z0-9][a-z0-9._-]*[a-z0-9]$/.test(bucket) || !names.length
    || names.some(name => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) || new Set(names).size !== names.length)
    throw new Error('BACKUP_CLOUD_SCOPE_INVALID');
  const policy = Bun.YAML.parse(readFileSync(new URL('../../../graphs/policies/secret-ssot.yaml', import.meta.url), 'utf8')) as { ssot?: { project?: unknown } };
  const project = policy?.ssot?.project;
  if (typeof project !== 'string' || !/^[a-z][a-z0-9-]*[a-z0-9]$/.test(project))
    throw new Error('BACKUP_CLOUD_PROJECT_INVALID');
  const sorted = [...names].sort();
  const ref = `secret-cloud-scope:${createHash('sha256').update(JSON.stringify([project, bucket, sorted])).digest('hex')}`;
  const card = new DecisionLedger({ stateDir }).raiseOnce({
    title: 'Approve organization secret cloud scope', category: 'secret',
    scqa: {
      s: `An organization backup requests project ${project}, bucket ${bucket} for these names: ${sorted.join(', ')}.`,
      c: 'This cloud scope has not been approved.',
      q: 'Should this scope be permitted?',
      a: 'Approve only the named scope, or keep cloud storage disabled.',
    },
    options: [
      { key: 'a', label: 'Approve named scope', consequence: 'The named scope may be evaluated for cloud backup.' },
      { key: 'b', label: 'Do not approve', consequence: 'Keep this scope out of cloud backup.' },
    ],
    recommendation: { option: 'b', why: 'Approval requires review of the destination and names.' },
    raisedBy: { agent: 'secret:cloud-backup', track: 'TC' }, refs: [ref],
  }, ref);
  return { id: card.id, status: card.status };
}

// A receiver writes this requirement before committing the store. If a crash
// interrupts that commit, startup and promotion both require recovery.
export const SECRET_SYNC_GENERATION_FILE = 'secret-sync.generation';

export function readRequiredSecretGeneration(root: string): number | undefined {
  let raw: string;
  try {
    raw = readFileSync(join(root, SECRET_SYNC_GENERATION_FILE), 'utf8').trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  const generation = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(generation) || generation < 1) {
    throw new Error('Invalid recorded secret sync generation');
  }
  return generation;
}

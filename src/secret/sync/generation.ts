import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { isIP } from 'node:net';
import { DecisionLedger, readDecisionTrustRoots, verifyHumanApprovalProof } from '../../decisions/decision-ledger.js';

function resolveCloudScope(bucket: string, names: readonly string[]) {
  const policy = Bun.YAML.parse(readFileSync(new URL('../../../graphs/policies/secret-ssot.yaml', import.meta.url), 'utf8')) as {
    ssot?: { project?: unknown };
    cloud_backup_scope?: { bucket_min_length?: unknown; bucket_max_length?: unknown; bucket_label_max_length?: unknown };
  };
  const bounds = policy.cloud_backup_scope;
  if (!bounds || !Number.isSafeInteger(bounds.bucket_min_length) || !Number.isSafeInteger(bounds.bucket_max_length)
    || !Number.isSafeInteger(bounds.bucket_label_max_length) || (bounds.bucket_min_length as number) < 1
    || (bounds.bucket_max_length as number) < (bounds.bucket_min_length as number)
    || (bounds.bucket_label_max_length as number) < 1) throw new Error('BACKUP_CLOUD_POLICY_INVALID');
  if (typeof bucket !== 'string' || bucket.length < (bounds.bucket_min_length as number)
    || bucket.length > (bounds.bucket_max_length as number) || isIP(bucket) !== 0
    || bucket.startsWith('goog') || /g[o0][o0]g[l1][e3]/.test(bucket)
    || bucket.split('.').some(label => label.length > (bounds.bucket_label_max_length as number)
      || !/^[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?$/.test(label)) || !names.length
    || names.some(name => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) || new Set(names).size !== names.length)
    throw new Error('BACKUP_CLOUD_SCOPE_INVALID');
  const project = policy?.ssot?.project;
  if (typeof project !== 'string' || !/^[a-z][a-z0-9-]*[a-z0-9]$/.test(project))
    throw new Error('BACKUP_CLOUD_PROJECT_INVALID');
  const sorted = [...names].sort();
  const ref = `secret-cloud-scope:${createHash('sha256').update(JSON.stringify([project, bucket, sorted])).digest('hex')}`;
  return { project, bucket, names: sorted, ref };
}

export function approvedSecretCloudScope(stateDir: string, bucket: string, names: readonly string[]) {
  const scope = resolveCloudScope(bucket, names);
  const approved = new DecisionLedger({ stateDir }).list({ status: 'decided', category: 'secret' }).some(card =>
    card.refs?.includes(scope.ref) && card.choice === 'a'
    && verifyHumanApprovalProof(card, scope.ref, readDecisionTrustRoots(stateDir)));
  if (!approved) throw new Error('BACKUP_CLOUD_SCOPE_UNAPPROVED');
  return scope;
}

/** Raise one owner decision for a specific destination and set of names. */
export function requestSecretCloudScope(stateDir: string, bucket: string, names: readonly string[]): { id: string; status: string } {
  const { project, names: sorted, ref } = resolveCloudScope(bucket, names);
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

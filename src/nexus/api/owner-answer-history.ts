// Read immutable graph approval claims rather than maintaining a second, crash-prone audit copy.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface OwnerAnswer {
  id: string;
  kind: 'approval' | 'rule' | 'decision';
  title: string;
  outcome: string;
  response?: string;
  at: string | null;
  device: string | null;
  via?: string;
  decidedBy?: 'human' | 'auto' | 'imported';
}

/** Existing claims survive runner resumption and are atomically created once per visit.
 * Unknown identities and automatic rule expiry are not attributed to the owner. */
export async function graphOwnerAnswers(root: string): Promise<OwnerAnswer[]> {
  const base = join(root, 'graph-runs');
  let folders;
  try { folders = await readdir(base, { withFileTypes: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const answers: OwnerAnswer[] = [];
  for (const folder of folders) {
    if (!folder.isDirectory() || folder.name.startsWith('.')) continue;
    const dir = join(base, folder.name);
    for (const file of await readdir(dir, { withFileTypes: true })) {
      if (!file.isFile() || !/^.+\.json\.\d+\.decision\.json$/.test(file.name)) continue;
      const claim: unknown = JSON.parse(await readFile(join(dir, file.name), 'utf8'));
      if (!claim || typeof claim !== 'object' || Array.isArray(claim)) throw new Error('Invalid approval record');
      const row = claim as Record<string, unknown>;
      // Most old claims lack a human identity; do not mistake an automatic answer for the owner's.
      // Classic TUI dispatch only writes this actor after a verified owner explicitly answers.
      // `owner:human` claims are mirrored from decision cards already in the list.
      if (typeof row.decidedBy !== 'string' || (!/^(pwa:|device:)/.test(row.decidedBy) && row.decidedBy !== 'classic-tui')) continue;
      if (typeof row.nodeId !== 'string' || !row.nodeId || typeof row.decidedAt !== 'string' || !Number.isFinite(Date.parse(row.decidedAt)) ||
          (row.decision !== 'approved' && row.decision !== 'rejected') || (row.choice !== undefined && (typeof row.choice !== 'string' || !row.choice.trim())))
        throw new Error('Invalid owner approval record');
      answers.push({ id: `graph:${folder.name}:${file.name}`, kind: folder.name === 'event-rule-run' ? 'rule' : 'approval',
        title: `${folder.name} / ${row.nodeId}`, outcome: typeof row.choice === 'string' ? row.choice : row.decision,
        at: row.decidedAt, device: row.decidedBy.startsWith('device:') ? row.decidedBy.slice(7) || null : null,
        via: row.decidedBy.startsWith('pwa:') ? 'pwa' : row.decidedBy === 'classic-tui' ? 'tui' : 'device' });
    }
  }
  return answers;
}

/** Read the ACP journey audit without silently accepting truncated or corrupt records. */
export async function acpOwnerAnswers(root: string): Promise<OwnerAnswer[]> {
  let text: string;
  try { text = await readFile(join(root, 'approval-audit', 'approvals.jsonl'), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  if (text && !text.endsWith('\n')) throw new Error('Incomplete approval audit');
  const answers: OwnerAnswer[] = [];
  for (const [index, line] of text.split('\n').entries()) {
    if (!line) continue;
    const value: unknown = JSON.parse(line);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid approval audit record');
    const row = value as Record<string, unknown>;
    const acp = row.origin === 'acp-tool';
    const workflow = row.origin === 'workflow' && row.workflowAnswer === true;
    if ((!acp && !workflow) || (row.type !== 'approval.approved' && row.type !== 'approval.rejected')) continue;
    // The old ACP writer did not store the outcome and recorded timeouts as
    // rejections. A legacy rejection therefore cannot safely be called a denial.
    const outcome = acp && row.outcome === undefined
      ? (row.type === 'approval.approved' ? 'approved' : 'unknown')
      : row.outcome;
    if (typeof row.id !== 'string' || !row.id || typeof row.at !== 'number' || !Number.isFinite(row.at) ||
        typeof outcome !== 'string' || !outcome.trim() || !Number.isFinite(new Date(row.at).getTime())) throw new Error('Invalid approval answer');
    if (workflow && (row.outcome !== (row.type === 'approval.approved' ? 'approved' : 'rejected') ||
        (row.response !== undefined && typeof row.response !== 'string'))) throw new Error('Invalid workflow approval answer');
    answers.push({ id: `${workflow ? 'workflow' : 'acp'}-audit:${index}`, kind: 'approval', title: row.id, outcome,
      ...(workflow && typeof row.response === 'string' ? { response: row.response } : {}),
      at: new Date(row.at).toISOString(), device: null, via: workflow ? 'workflow' : 'acp' });
  }
  return answers;
}

import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gitText, hqGateway } from '../compute-grant/spot-hq.js';
import { harvestVerdict } from './mission-harvest.js';
import type { BatchGoalRow } from './graph-nodes.js';

// Only HQ picks a publishable ref. A worker's prose (including any claimed PR) never enters childResultOf.
export function harvestGateway(repo: string, batch: string, host: string, port: Pick<ReturnType<typeof hqGateway>, 'result' | 'download'> = hqGateway()) {
  const { job, expired, result } = port.result(batch);
  if (!['fleet-goal', 'land-repair', 'rail-canary', 'mission'].includes(job.kind) || job.host !== host || job.id !== batch || !/^[\w-]+$/.test(batch))
    throw Error('Mismatched gateway batch');
  if (!result) return expired ? { died: 'Gateway job deadline' } : null;
  const goal = job.steps[0] as BatchGoalRow;
  const receipt = result.receipt as { id: string; head: string; answer?: unknown };
  if (job.kind === 'land-repair' && !result.artifact && receipt?.id === goal.id && receipt.head === job.head && typeof receipt.answer === 'string' && receipt.answer.length <= 16000 && receipt.answer.includes('PROOF_ONLY_ANSWER:'))
    return JSON.stringify({ envelopes: [{ id: goal.id, state: 'done', summary: receipt.answer }] });
  if (!result.artifact || receipt?.id !== goal.id || !/^[0-9a-f]{40}$/.test(receipt.head))
    throw Error('Invalid gateway result');
  const dir = mkdtempSync(join(tmpdir(), 'spot-result-'));
  const git = (...args: string[]) => gitText(repo, args);
  const file = join(dir, 'result.bundle'), branch = 'OP/spot-' + batch;
  const quarantine = 'refs/spot/incoming/' + batch;
  try {
    port.download(batch, file, result.artifact.sha256);
    git('-c', 'fetch.fsckObjects=true', 'fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head',
      file, '+refs/heads/spot-result:' + quarantine);
    const head = git('rev-parse', quarantine + '^{commit}');
    if (head !== receipt.head) throw Error('Changed spot result head');
    git('merge-base', '--is-ancestor', job.head, head);
    const range = job.head + '..' + head;
    const ahead = Number(git('rev-list', '--count', range));
    if (harvestVerdict({ ahead, inMain: null }).verdict !== 'ship' || git('rev-list', '--merges', range))
      throw Error('Expected a linear change from assigned head');
    const paths = git('log', '--no-renames', '--format=', '--name-only', '-z', range).split('\0').filter(Boolean);
    const allowed = (path: string) => job.kind === 'land-repair' ? goal.files.includes(path)
      : goal.files.some(pattern => new Bun.Glob(pattern).match(path));
    if (!paths.length || paths.some(path => !allowed(path)))
      throw Error('Outside assigned paths');
    git('update-ref', 'refs/spot/verified/' + batch, head);
    return JSON.stringify({ envelopes: [{ id: goal.id, state: 'done', summary: 'CAPSULE_SHIP ' + goal.id + ' branch=' + branch + ' head=' + head + (job.kind === 'land-repair' ? ' base=' + job.head + ' tip=' + head : '') }] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    git('update-ref', '-d', quarantine);
  }
}

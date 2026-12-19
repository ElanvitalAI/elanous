// ORGAN-MEMBERS-FROM-LIAISON scene kit — the shared helpers of supervisors/ORGAN-MEMBERS-FROM-LIAISON (a copy of the shipped ledgers ·
// the one-line liaison change · the generated residents through the REAL loader). Split so each scene file stays small and whole.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { LiaisonSource } from '../../../kit/elan-organ/liaison-members.js';
import type { SimWorldScenarioOutcome } from '../types.js';

export const REPO = resolve(import.meta.dir, '../../../..');
export const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
// independent literals — liaison-map up: TC rows (12-19) and the TC slots
export const TC_CHILDREN = ['bottleneck-doctor', 'brd', 'dsp', 'gate-desk', 'judge-butler', 'review-loop', 'run-doctor', 'train-manager'];
export const residents = (repo: string, id: string, liaison: LiaisonSource) => {
  const o = loadOrgans(repo, undefined, [], liaison).find(x => x.name === id);
  return { o, members: (o?.spec?.members ?? []).filter(m => m.kind === 'resident' && !m.borrowed && m.role !== 'convener').map(m => m.agent!).sort() };
};

export function copyTree(root: string): string {
  const src = join(REPO, 'graphs', 'loop-agents');
  for (const id of readdirSync(src)) {
    const f = join(src, id, 'agent.yaml');
    if (existsSync(f)) { mkdirSync(join(root, 'graphs', 'loop-agents', id), { recursive: true }); copyFileSync(f, join(root, 'graphs', 'loop-agents', id, 'agent.yaml')); }
  }
  for (const id of ['op', 'tc', 'mk', 'ux']) {
    mkdirSync(join(root, 'graphs', 'loop-agents', '_organs', id), { recursive: true });
    copyFileSync(join(REPO, 'graphs', 'loop-agents', '_organs', id, 'organ.yaml'), join(root, 'graphs', 'loop-agents', '_organs', id, 'organ.yaml'));
  }
  mkdirSync(join(root, 'graphs', 'policies'), { recursive: true });
  copyFileSync(join(REPO, 'graphs', 'policies', 'liaison-map.yaml'), join(root, 'graphs', 'policies', 'liaison-map.yaml'));
  return root;
}
export const moveDsp = (root: string, to: string): void => {
  const p = join(root, 'graphs', 'policies', 'liaison-map.yaml'); const map = readFileSync(p, 'utf8');
  const line = map.split('\n').find(l => l.startsWith('  DSP:'))!;
  writeFileSync(p, map.replace(line, line.replace(/up: [A-Z-]+,/u, `up: ${to},`)));
};

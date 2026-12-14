// HOT-FILE-SPLIT-KIT-NODE-KINDS-CB01F1: `kit:git-ref-hygiene` graph node handler (lazy-loaded kit).
import type { InProcessHandlerResult } from '../in-process-registry.js';

export async function runGitRefHygieneKitNode(): Promise<InProcessHandlerResult> {
  const { liveGitHygiene } = await import('../../kit/git-ref-hygiene/index.js');
  const result = await liveGitHygiene();
  return { ok: true, outcome: 'ok', result, evidence: { executor: 'kit', kit: 'git-ref-hygiene' } };
}

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { debug } from '../debug/log.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import { runtimeRoot } from '../instance/cli-bin.js';

const root = fileURLToPath(new URL('../../packs/system-architecture-public/', import.meta.url));
const packId = 'pack:system-architecture-public@0.2.1';
type AppRulesPolicy = {
  maxBlockBytes: number;
  stageCards?: Record<string, string[]>;
  conditionalCards?: Array<{ pattern: string; stages: string[]; cards: string[] }>;
};
function parsePolicy(policyText: string): AppRulesPolicy {
  const policy: unknown = JSON.parse(policyText);
  const maxBlockBytes = policy !== null && typeof policy === 'object' && 'maxBlockBytes' in policy ? policy.maxBlockBytes : undefined;
  if (typeof maxBlockBytes !== 'number' || !Number.isSafeInteger(maxBlockBytes) || maxBlockBytes < 0) {
    throw new Error('Invalid app-rules maxBlockBytes');
  }
  return policy as AppRulesPolicy;
}
// A missing policy is reported when cards are requested, but an existing invalid
// policy must not silently load as an unlimited budget.
try { parsePolicy(readFileSync(join(policiesDir(), 'app-rules.json'), 'utf8')); } catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}
export function stageCards(stage: string, request: string, packRoot = root) {
  if (process.env.ELANOUS_SYSTEM_ARCH_PACK === 'off') return { block: '', ids: [] as string[], missing: [] as string[] };
  let policyText: string;
  try { policyText = readFileSync(join(policiesDir(), 'app-rules.json'), 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    policyText = readFileSync(join(policiesDir(runtimeRoot.shipped()), 'app-rules.json'), 'utf8');
  }
  const policy = parsePolicy(policyText);
  const { maxBlockBytes } = policy;
  const selected = [...new Set([...(policy.stageCards?.[stage] ?? []), ...(policy.conditionalCards ?? []).filter(rule => rule.stages.includes(stage) && new RegExp(rule.pattern, 'i').test(request)).flatMap(rule => rule.cards)])].slice(0, 7);
  const ids: string[] = [], missing: string[] = [], lines: string[] = [];
  for (const id of selected) {
    try {
      if (!/^[a-z0-9-]+$/.test(id)) throw new Error('invalid card id');
      const doc = JSON.parse(readFileSync(join(packRoot, 'content', `${id}.json`), 'utf8')) as { body?: unknown };
      if (typeof doc.body !== 'string' || !doc.body.trim()) throw new Error('invalid body');
      const parts = doc.body.split('\n');
      const rule = parts.find(s => s.startsWith('앱 빌드 규칙:')) ?? parts[0];
      const signal = parts.find(s => s.startsWith('언제:') || s.startsWith('적용 시점:')) ?? parts[0];
      const line = `[${id}] ${rule}\nAdd this part only when: ${signal}`;
      if (Buffer.byteLength(['Rules for this app:', ...lines, line].join('\n')) > maxBlockBytes) {
        debug.log('pack.load', 'size-limit', { packId, documentId: id, stage }, { level: 'warn' });
        continue;
      }
      ids.push(id); lines.push(line);
      debug.log('pack.load', 'document', { packId, documentId: id, documentSha256: createHash('sha256').update(doc.body).digest('hex'), stage });
    } catch {
      missing.push(id);
      debug.log('pack.load', 'missing', { packId, documentId: id, stage }, { level: 'warn' });
    }
  }
  return { block: lines.length ? ['Rules for this app:', ...lines].join('\n') : '', ids, missing };
}

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { policiesDir } from '../kit/ops-values/reader.js';
import { runtimeRoot } from '../instance/cli-bin.js';

type Policy = { names: string[]; negations: string[]; outsideAccess: string[]; offer: string };

export function classifyCloudRequest(ask: string): { requested: boolean; outside: boolean; offer: string } {
  let text: string;
  try { text = readFileSync(join(policiesDir(), 'app-rules.json'), 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    text = readFileSync(join(policiesDir(runtimeRoot.shipped()), 'app-rules.json'), 'utf8');
  }
  const policy = (JSON.parse(text) as { cloudRequest?: Policy }).cloudRequest;
  if (!policy || ![policy.names, policy.negations, policy.outsideAccess].every(list => Array.isArray(list) && list.length > 0 && list.every(item => typeof item === 'string' && item.trim())) || typeof policy.offer !== 'string' || !policy.offer.trim()) throw new Error('Invalid cloud request policy');
  const contains = (value: string) => {
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`${/^[a-z0-9]/i.test(value) ? '(?<![a-z0-9])' : ''}${escaped}${/[a-z0-9]$/i.test(value) ? '(?![a-z0-9])' : ''}`, 'iu').test(ask);
  };
  return { requested: policy.names.some(contains) && !policy.negations.some(contains),
    outside: policy.outsideAccess.some(pattern => new RegExp(pattern, 'iu').test(ask)), offer: policy.offer };
}

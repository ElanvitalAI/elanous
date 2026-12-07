import { join } from 'node:path';
import { statSync } from 'node:fs';
import { parse } from 'yaml';
import { elanStatusRow, residentElanDefinitions } from '../../kit/elan-resident/status.js';
import type { DesktopElanCard, DesktopElanCardsResponse } from './desktop-elan-cards-contract.js';

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

function nextCheck(wake: unknown): DesktopElanCard['nextCheck'] {
  const trigger = record(record(wake).trigger);
  if (!trigger.condition) return trigger.cron ? { kind: 'scheduled', maxWaitMinutes: null } : null;
  const condition = record(trigger.condition);
  const minutes = condition.max_wait_min;
  return {
    kind: 'event',
    maxWaitMinutes: condition.on_max_wait !== 'card' && typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0 ? minutes : null,
  };
}

export function handleDesktopElanCards(req: Request, deps: {
  readonly authorize: (req: Request) => boolean;
  readonly stateRoot: string;
  readonly agentsDir: string;
}): Response {
  const headers = { 'cache-control': 'no-store' };
  if (!deps.authorize(req)) return Response.json({ error: 'unauthorized' }, { status: 401, headers });
  if (req.method !== 'GET') return Response.json({ error: 'method-not-allowed' }, { status: 405, headers });
  try {
    if (!statSync(deps.agentsDir).isDirectory()) throw new Error('Missing Elan definitions');
    const cards = Array.from(residentElanDefinitions(deps.agentsDir, parse), ({ id, doc }): DesktopElanCard => {
      const status = elanStatusRow(id, join(deps.stateRoot, 'loop-agents', id), doc.elan);
      const goal = typeof doc.goal === 'string' ? doc.goal.trim() : '';
      return { id, supervises: goal || null, lastTickAt: status.tickAt, lastAction: status.last, nextCheck: nextCheck(doc.wake) };
    });
    return Response.json({ cards } satisfies DesktopElanCardsResponse, { headers });
  } catch {
    return Response.json({ error: 'elan-source-unavailable' }, { status: 503, headers });
  }
}

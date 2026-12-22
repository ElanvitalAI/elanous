import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export type CostOrder = { line: string; at: number; until: number; impl: string[]; pregate: string[]; /** Idle hosts that can take the waiting work now. Only these stand in for a paid launch. */ usable?: { impl: string[]; pregate: string[] }; drain: string[]; blocked: string[] };
export function costOrder(root: string | undefined, now: Date): CostOrder | undefined {
  if (!root) return;
  try {
    const order: CostOrder = JSON.parse(readFileSync(join(root, 'flow-council/cost.json'), 'utf8'));
    if (order.at <= +now && order.until > +now) return order;
  } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
}

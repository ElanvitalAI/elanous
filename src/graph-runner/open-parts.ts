// Whether a part is ours, and what a graph that is not ours is told when it calls one that is closed to it (open-part-list.ts).
import { readFileSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { defaultGraphsDir } from '../self-implement/graphs-dir.js';
import type { ResolvedUnit } from './runner/subgraph.js';
import { shippedGraphFile } from './shipped-graph.js';

/** What the person sees. It names neither the part nor a way to it; the log has both. */
export class ClosedPartError extends Error {
  constructor() {
    super('This graph calls a part that cannot be used here. · 이 그래프는 여기서 쓸 수 없는 부품을 부릅니다.');
    this.name = 'ClosedPartError';
  }
}

/** The file is in graphs/ of this package (whatever it holds), or in one that was installed here before. */
export function inOurGraphs(file: string): boolean {
  try { if (realpathSync(file).startsWith(realpathSync(defaultGraphsDir()) + sep)) return true; } catch { return false; }
  try { return shippedGraphFile(file, readFileSync(file, 'utf8')) !== undefined; } catch { return false; }
}

/** The part is made of a file of ours. An organ and an Elan are run from a text the runner writes, so their own file counts. */
export function ourPart(unit: ResolvedUnit): boolean {
  const made = unit as ResolvedUnit & { organ?: { file: string }; elan?: { dir: string } };
  return inOurGraphs(made.organ?.file ?? (made.elan ? join(made.elan.dir, 'agent.yaml') : unit.path));
}

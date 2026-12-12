// The ARG door's authorization rule as one function (arg-supervisor.ts runArgSupervisorTick · kit/elan-organ/graph.ts organ work ·
// kit/elan-organ/weave-supervisor.ts captain proposals): a graph `supervisors:` row authorizes an operation only when it is the
// primary supervisor of the run, declares the ARG extension, and its authority holds the operation.
import type { GraphSupervisorSpec } from '../self-implement/graph-yaml.js';

export const ARG_EXTENSION = 'elanous.dev/arg';

export function argAuthorizes(row: Pick<GraphSupervisorSpec, 'role' | 'scope' | 'requires' | 'authority'> | null | undefined, operation: string): boolean {
  return !!row && row.role === 'primary' && row.scope === 'run' && row.requires.includes(ARG_EXTENSION)
    && (row.authority as readonly string[]).includes(operation);
}

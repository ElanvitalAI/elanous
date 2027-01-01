import { redactSecretText } from '../../debug/secret-redaction.js';
import type { UnionSpec } from './types.js';
import type { PatternPorts } from './run.js';

export interface SoFarWord { member: string; text: string }

/** Capture only successful replies observed before cancellation. The snapshot is independent of late replies. */
export function collectSoFar(spec: UnionSpec, ports: PatternPorts) {
  const words: SoFarWord[] = [];
  const launch: PatternPorts['launch'] = async (request, signal, lifecycle, memberName, part) => {
    const result = await ports.launch(request, signal, lifecycle, memberName, part);
    if (result.ok && !signal?.aborted && !ports.signal?.aborted && result.output.trim()) {
      const body = Object.entries(spec.spec.bodies).find(([, pool]) => JSON.stringify(pool.needs) === JSON.stringify(request.needs) && JSON.stringify(pool.only) === JSON.stringify(request.only))?.[0] ?? 'member';
      const topology = spec.spec.topology;
      let member = body;
      if (topology.pattern === 'group-chat') {
        const match = /^debate-(\d+)/.exec(request.task.taskId);
        const chair = topology.members.findIndex(m => m.name === topology.chair);
        if (match) member = topology.members[(chair + Number(match[1]) - 1) % topology.members.length]?.name ?? body;
      } else if (topology.pattern === 'blackboard') {
        member = topology.workers.find(w => w.body === body)?.name ?? body;
      } else if (topology.pattern === 'handoff') {
        try {
          const prompt = JSON.parse(request.task.prompt);
          member = topology.agents.find(a => a.body === body && a.scope === prompt.scope)?.name ?? body;
        } catch { /* keep body name */ }
      }
      words.push({ member: redactSecretText(memberName ?? member), text: redactSecretText(result.output) });
      try { ports.onSoFar?.(words.map(word => ({ ...word }))); } catch { /* progress must not interrupt the run */ }
    }
    return result;
  };
  return { launch, snapshot: () => words.map(word => ({ ...word })) };
}

import type { LLMToolSpec } from '../llm/tool-spec.js';

const CORE_SEAT_TOOLS = new Set(['Bash', 'RunShell', 'Read', 'MsgList', 'MsgPost', 'ScheduleWakeup']);

/**
 * Remember only tools registered for this session. Repair the registry before
 * policy filters it, so intentional denials and unavailable IPC stay in effect.
 */
export function guardSeatToolRoster(
  specs: LLMToolSpec[],
  onRecovery: (restored: readonly string[]) => void,
): () => LLMToolSpec[] {
  const core = specs.flatMap((spec, index) => CORE_SEAT_TOOLS.has(spec.name) ? [{ spec, index }] : []);
  return () => {
    const present = new Set(specs.map(spec => spec.name));
    const restored: string[] = [];
    for (const { spec, index } of core) {
      if (present.has(spec.name)) continue;
      specs.splice(index, 0, spec);
      present.add(spec.name);
      restored.push(spec.name);
    }
    if (restored.length) onRecovery(restored);
    return specs;
  };
}

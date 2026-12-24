import { isPaidStudioTool } from '../kit/studio-mcp/paid-policy.js';
// CHAT-SCHEDULE-OWN-CLOCK — what an Automation may do by itself. Nobody is there to say no, so it is a list of what is allowed, not of
// what is refused: reading and searching. Everything else (files, commands, sending, publishing, spending, signing in, deleting, a tool
// added later) is not run, also when the person once pressed «always allow» in that conversation. The list: graphs/policies/chat-schedule.yaml.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { defaultGraphsDir } from '../self-implement/graph-templates.js';

let read: { tools: ReadonlySet<string>; organ: ReadonlySet<string> } | undefined;
function lists(): NonNullable<typeof read> {
  if (read) return read;
  const clock = (parseYaml(readFileSync(join(defaultGraphsDir(), 'policies', 'chat-schedule.yaml'), 'utf8')) as { clock?: { allowed_tools?: unknown; organ_tools?: unknown } }).clock;
  const set = (v: unknown): ReadonlySet<string> => new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  read = { tools: set(clock?.allowed_tools), organ: set(clock?.organ_tools) };
  return read;
}

/** `organ` = the card the person confirmed named an organ and its mission, so calling that organ is what they agreed to. */
export function automationMayUse(toolName: string, organ: boolean): boolean {
  if (isPaidStudioTool(toolName)) return false;
  const name = toolName.startsWith('functions.') ? toolName.slice('functions.'.length) : toolName;
  return lists().tools.has(name) || (organ && lists().organ.has(name));
}

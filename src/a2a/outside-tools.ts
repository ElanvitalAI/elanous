// OUTSIDE-CALLER-ONLY-LOOKS — a caller of `elanous a2a serve` had every tool of the person's own chat: writing files, terminals,
// starting coding AIs. Nobody can be asked on that road, so a caller gets the written list below and nothing else: a tool that is
// new tomorrow is not on it by itself. Files are read only inside the folder the person gave (`--tool-cwd`), compared by its real
// path, and never where keys are kept. A command only looks, and the computer itself holds it in that folder. The two searches use
// the free search only. Notes, memory and chats are not here; the caller's turn has a name of its own, so it opens no chat either.
// 세 얼굴: 관측 = `a2a.tools ran|refused` (no arguments) / 판단 근거 = OUTSIDE_TOOLS / 인계 = the one line that sends the person to the chat.
import { realpathSync } from 'node:fs';
import { buildGrepTool, dispatchGrep, type GrepArgs } from '../boot/daemon-tools/grep.js';
import { resolveSafe } from '../boot/daemon-tools/path-guard.js';
import { buildPlacesNearTool, dispatchPlacesNear } from '../boot/daemon-tools/places-near.js';
import { buildPlanTool, dispatchPlan } from '../boot/daemon-tools/plan.js';
import { buildReadTool, dispatchRead } from '../boot/daemon-tools/read.js';
import { ToolSafetyError, type DaemonToolDispatchCtx, type DaemonToolSurface } from '../boot/daemon-tools/types.js';
import { buildWebSearchTool, DEFAULT_LIMIT, MAX_LIMIT } from '../boot/daemon-tools/web-search.js';
import { isLookOnlyCommand, plainShellCommand } from '../acp/look-only-command.js';
import { closedPlaceAvailable, inClosedPlace, keptPlace } from '../shell-primitive/closed-place.js';
import { buildBashTool, dispatchBash } from '../skills/tools/index.js';
import { searchWeb } from '../web-search/index.js';
import type { LLMToolSpec } from '../llm/tool-spec.js';
import { debug } from '../debug/log.js';

/** Everything an outside caller may use. */
export const OUTSIDE_TOOLS = ['Read', 'Grep', 'Bash', 'WebSearch', 'PlacesNear', 'Plan'] as const;
type OutsideTool = typeof OUTSIDE_TOOLS[number];

export const refusedOutside = (what: string): string => `${what} was NOT done: a caller from outside can only look things up here (${OUTSIDE_TOOLS.join(', ')}), and files only in the folder that was given. The person can do it in the Elanous chat on that computer.`;

/** What the AI is told: a tool that is not offered is never called, so the caller hears why and where from the answer. */
export const OUTSIDE_CALLER_PROMPT = 'This message comes from another program outside this computer, not from the person who owns it. You can only look things up: on the web and in the one folder that was given. '
  + 'For anything else (changing files, starting programs or other AIs, notes, chats) do nothing and say in one line that this is not done for a caller from outside and that the person can do it in the Elanous chat on that computer.';

/** The one search that costs nothing. When it fails there is no answer: no other service is tried. */
const FREE_SEARCH = 'ddg-free';
export interface OutsideDeps { readonly search?: typeof searchWeb; readonly closedPlace?: () => boolean }

const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

export function outsideToolSurface(folder: string, deps: OutsideDeps = {}): DaemonToolSurface {
  const root = realpathSync(folder);
  const closed = (deps.closedPlace ?? closedPlaceAvailable)();
  const freeSearch: typeof searchWeb = (query, options) => (deps.search ?? searchWeb)(query, { ...options, providerId: FREE_SEARCH });
  const no = (what: string): never => { throw new ToolSafetyError('unavailable', refusedOutside(what)); };
  const inside = (path: string): string => {
    const real = resolveSafe(path, root);
    return keptPlace(real) ? no('Looking where keys and sign-ins are kept') : real;
  };

  const run: Record<OutsideTool, { spec: LLMToolSpec; run: (args: Record<string, unknown>, ctx: DaemonToolDispatchCtx) => Promise<unknown> }> = {
    Read: { spec: buildReadTool(), run: async (args, ctx) => dispatchRead({ ...args, path: inside(text(args.path)) }, ctx) },
    Grep: { spec: buildGrepTool(), run: async (args, ctx) => {
      const found = await dispatchGrep({ ...args, path: inside(text(args.path) || '.') } as unknown as GrepArgs, ctx);
      return { ...found, matches: found.matches.filter((match) => !keptPlace(match.path)) };
    } },
    Bash: {
      spec: { ...buildBashTool(), description: `Look with one plain command (ls, cat, head, grep, find, wc …) inside ${root}. Anything that changes something, reaches the network or looks elsewhere is refused.` },
      run: async (args, ctx) => {
        const command = plainShellCommand('Bash', args);
        if (!closed || command === null || !isLookOnlyCommand(command)) return no('This command');
        const { result, entered } = await inClosedPlace(() => dispatchBash({ command }, { cwd: root, signal: ctx.signal }), [], undefined, [], root);
        return entered ? result : no('This command');
      },
    },
    WebSearch: { spec: buildWebSearchTool(), run: async (args, ctx) => {
      const query = text(args.query);
      if (!query) throw new ToolSafetyError('unavailable', 'query is required');
      const limit = Math.max(1, Math.min(Number(args.limit) || DEFAULT_LIMIT, MAX_LIMIT));
      const found = await freeSearch({ query, limit }, { signal: ctx.signal });
      return { query, providerName: found.providerName, hits: found.hits.map(({ url, title, snippet }) => ({ url, title, snippet })), numHits: found.hits.length };
    } },
    PlacesNear: {
      spec: { ...buildPlacesNearTool(), description: 'Find places near a place that is named in `near` (an area or address).', parameters: { type: 'object', required: ['query', 'near'], properties: {
        query: { type: 'string', description: 'Place category or name to look for.' },
        near: { type: 'string', description: 'Area or address to search near. The person\'s own position is not known here.' },
        limit: { type: 'number', description: `Max places to return (default ${DEFAULT_LIMIT}, cap ${MAX_LIMIT}).` },
      } } },
      run: async (args, ctx) => {
        const near = text(args.near);
        if (!near) return no('A search near a place that was not named');
        return dispatchPlacesNear({ query: text(args.query), near, ...(typeof args.limit === 'number' ? { limit: args.limit } : {}) }, ctx, freeSearch);
      },
    },
    Plan: { spec: buildPlanTool(), run: async (args, ctx) => dispatchPlan(args as unknown as Parameters<typeof dispatchPlan>[0], ctx) },
  };

  return {
    kind: 'readonly',
    specs: OUTSIDE_TOOLS.filter((name) => name !== 'Bash' || closed).map((name) => run[name].spec),
    async dispatch(name, args, ctx) {
      const tool = Object.hasOwn(run, name) ? run[name as OutsideTool] : undefined;
      debug.log('a2a.tools', tool ? 'ran' : 'refused', { tool: tool ? name : 'not-on-the-list' });
      // The tools hear nothing of the conversation: with its name Read would also open what was attached there.
      return tool ? tool.run(args, { cwd: root, signal: ctx.signal }) : no(`${name.slice(0, 60)}`);
    },
  };
}

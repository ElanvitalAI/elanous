import {
  invokeInProcessHandler, requireInProcessHandler,
  type InProcessHandlerContext, type InProcessHandlerRegistry, type InProcessHandlerResult,
  type HandlerErrorClassification,
} from './in-process-registry.js';

export interface LightNode {
  readonly nodeId: string;
  readonly kind: string;
  readonly recipe: string;
}

export type LightNodeContext = InProcessHandlerContext & { readonly registry?: InProcessHandlerRegistry };
export type LightNodeChoice =
  | { readonly ran: 'spawn'; readonly why: readonly string[] }
  | { readonly ran: 'in-process'; readonly result: InProcessHandlerResult; readonly classification?: HandlerErrorClassification };

/** Decide only; the caller owns any spawn fallback. No default policy is inferred. */
export async function runLightNode(node: LightNode, ctx: LightNodeContext, policy: unknown): Promise<LightNodeChoice> {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy))
    return { ran: 'spawn', why: ['policy must be an object'] };
  const kinds = (policy as Record<string, unknown>).in_process_kinds;
  if (!Array.isArray(kinds) || kinds.length === 0 || !kinds.every(kind => typeof kind === 'string' && kind.trim().length > 0 && kind === kind.trim()))
    return { ran: 'spawn', why: ['in_process_kinds must be a non-empty list of non-empty kind strings'] };
  if (!kinds.includes(node.kind)) return { ran: 'spawn', why: [`kind not permitted by policy: ${node.kind}`] };
  if (!node.recipe.startsWith('handler:')) return { ran: 'spawn', why: [`node has no in-process handler: ${node.nodeId}`] };
  const { registry, ...handlerContext } = ctx;
  const invoked = await invokeInProcessHandler(async context => {
    const handler = requireInProcessHandler(node.recipe, node.nodeId, registry);
    if (!handler) throw new Error(`node has no in-process handler: ${node.nodeId}`);
    return handler(context);
  }, handlerContext, node.recipe.slice('handler:'.length));
  return { ran: 'in-process', ...invoked };
}

import { randomUUID } from 'node:crypto';

export interface CreativePreview {
  queueMs: number;
  runMs: number;
  costs: Record<string, number> & { default: number };
  balance: number;
  actualCredits: number;
  imageUrl: string;
}

export function callCreativePreview(
  preview: CreativePreview, tool: string, args: Record<string, unknown>, now: number,
): unknown {
  switch (tool) {
    case 'preview.quote':
      return {
        estimated: typeof args.model === 'string' && Object.hasOwn(preview.costs, args.model)
          ? preview.costs[args.model]
          : preview.costs.default,
        balance: preview.balance,
      };
    case 'preview.start':
      return { id: randomUUID(), status: 'queued', queue: 1 };
    case 'preview.cancel':
      return { status: 'cancelled' };
    case 'preview.poll': {
      const elapsed = now - Number(args.started);
      if (elapsed < preview.queueMs) return { status: 'queued', queue: 1 };
      if (elapsed < preview.queueMs + preview.runMs) {
        return { status: 'running', progress: (elapsed - preview.queueMs) / preview.runMs };
      }
      return {
        status: 'done', progress: 1, credits: preview.actualCredits,
        results: [{ id: 'image', type: 'image/png', url: preview.imageUrl }],
      };
    }
    default:
      throw new Error('Creative preview operation unavailable');
  }
}

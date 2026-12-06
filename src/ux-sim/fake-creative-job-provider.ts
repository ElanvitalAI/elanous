// Shared sim device: a scripted creative job backend behind the declared creative widget tool calls.
// The scene sets each provider job's state; quote/start/poll/cancel answer from that state, so any widget scene can drive
// queued → running → done/failed/cancelled, progress jitter and multi-asset results without a real provider or spend.
import type { CreativeProvider } from '../creative/widget-policy.js';

export interface FakeCreativeResult { readonly id: string; readonly url: string; readonly type: string }

export interface FakeCreativeJobState {
  readonly status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  readonly queue?: number;
  readonly progress?: number;
  readonly results?: readonly FakeCreativeResult[];
}

export interface FakeCreativeJobProviderOptions {
  /** Tool-name prefix, so several fake providers can share one dispatcher. */
  readonly prefix?: string;
  /** HTTPS host the declared provider trusts for result assets. */
  readonly mediaHost: string;
  readonly estimate?: number;
  readonly balance?: number;
}

export function createFakeCreativeJobProvider(options: FakeCreativeJobProviderOptions) {
  const prefix = options.prefix ?? 'fakecreative';
  const jobs = new Map<string, FakeCreativeJobState>();
  const order: string[] = [];
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const provider: CreativeProvider = {
    start: { tool: `${prefix}.start`, args: { prompt: '$.input.prompt' } },
    quote: { tool: `${prefix}.quote`, args: {}, estimate: '$.estimated', balance: '$.balance' },
    poll: { tool: `${prefix}.poll`, args: { id: '$.jobId' } },
    cancel: { tool: `${prefix}.cancel`, args: { id: '$.jobId' } },
    job: { id: '$.id', status: '$.status', queue: '$.queue', progress: '$.progress' },
    media: { items: '$.results', id: '$.id', url: '$.url', type: '$.type' },
    mediaHosts: [options.mediaHost],
  };
  const view = (id: string) => ({ id, ...jobs.get(id)! });
  async function dispatch(tool: string, args: Record<string, unknown>): Promise<never> {
    calls.push({ tool, args });
    const id = typeof args.id === 'string' ? args.id : '';
    let result: unknown;
    switch (tool) {
      case `${prefix}.quote`: result = { estimated: options.estimate ?? 4, balance: options.balance ?? 100 }; break;
      case `${prefix}.start`: {
        const jobId = `job-${order.length + 1}`;
        order.push(jobId);
        jobs.set(jobId, { status: 'queued', queue: 3 });
        result = view(jobId);
        break;
      }
      case `${prefix}.poll`:
        if (!jobs.has(id)) throw new Error('unknown fake creative job');
        result = view(id);
        break;
      case `${prefix}.cancel`:
        if (!jobs.has(id)) throw new Error('unknown fake creative job');
        jobs.set(id, { status: 'cancelled' });
        result = view(id);
        break;
      default: throw new Error(`fake creative provider has no tool ${tool}`);
    }
    return result as never;
  }
  return {
    provider,
    dispatch,
    calls,
    /** The provider job id of the most recently started job. */
    lastJob: () => order.at(-1),
    set: (jobId: string, state: FakeCreativeJobState) => { jobs.set(jobId, state); },
  };
}

import type { AsideBrowserTaskRunner, AsideTaskCollectResult, AsideTaskObservation, AsideTaskSpawnInput } from './browser-worker.js';
import type { WorkerRegistryStore } from './store.js';
import type { RemoteBrowserEvent } from './browser-fleet-watch.js';

export type { RemoteBrowserEvent } from './browser-fleet-watch.js';
export type BrowserStop = { readonly type: 'stop'; readonly reason?: string };
export interface RemoteBrowserChannel {
  readonly events: AsyncIterable<RemoteBrowserEvent>;
  inbox(command: BrowserStop): void;
}
export type RemoteBrowserConnect = (host: string, input: AsideTaskSpawnInput) => RemoteBrowserChannel;

export interface BrowserFleetInbox {
  subscribe(workerId: string, receive: (command: BrowserStop) => void): () => void;
}

export function createRemoteBrowserRunner(opts: {
  store: WorkerRegistryStore;
  connect: RemoteBrowserConnect;
  inbox?: BrowserFleetInbox;
}): AsideBrowserTaskRunner {
  type Session = {
    readonly channel: RemoteBrowserChannel;
    observation: AsideTaskObservation;
    result?: Promise<AsideTaskCollectResult>;
    stopped: boolean;
  };
  const sessions = new Map<string, Session>();

  function stop(session: Session, command: BrowserStop) {
    if (!session.stopped) {
      session.stopped = true;
      session.channel.inbox(command);
    }
  }

  async function consume(workerId: string, session: Session): Promise<AsideTaskCollectResult> {
    const publish = (event: RemoteBrowserEvent) => opts.store.appendEvent({
      workerId,
      type: event.type === 'result' ? 'result' : 'output',
      detail: JSON.stringify({ protocol: 'browser-fleet/v1', event }),
    });
    const unsubscribe = opts.inbox?.subscribe(workerId, (command) => stop(session, command));
    let result: AsideTaskCollectResult = { ok: false, summary: 'Remote browser disconnected before returning a result.' };
    try {
      for await (const event of session.channel.events) {
        if (event.type === 'result') {
          result = event.result;
          break;
        }
        if (event.type === 'progress') {
          session.observation = { ...session.observation, ...event.observation };
        } else {
          session.observation = { ...session.observation, screenshotPath: event.path };
        }
        publish(event);
      }
    } catch (error) {
      result = { ok: false, summary: error instanceof Error ? error.message : String(error) };
    } finally {
      unsubscribe?.();
    }
    if (session.stopped) result = { ok: false, summary: 'Browser visit stopped.', issues: ['stopped'] };
    if (!result.ok) session.observation = { ...session.observation, state: 'failed' };
    publish({ type: 'result', result });
    return result;
  }

  return {
    async spawn(input) {
      if (!input.host) throw new Error('A remote browser worker requires a world-fact host.');
      if (sessions.has(input.id) || opts.store.getWorker(input.id)) throw new Error('Duplicate remote browser worker.');
      const channel = opts.connect(input.host, input);
      sessions.set(input.id, { channel, observation: { state: 'working' }, stopped: false });
    },
    registered(workerId) {
      const session = sessions.get(workerId)!;
      session.result = consume(workerId, session);
      void session.result.catch(() => undefined);
    },
    async observe(workerId) {
      return sessions.get(workerId)?.observation ?? { state: 'failed' };
    },
    async collect(workerId) {
      return await sessions.get(workerId)?.result ?? { ok: false, summary: 'Unknown remote browser worker.' };
    },
    async send() { return { ok: false, output: 'Follow-up commands run as a new browser visit.' }; },
    async steer() { throw new Error('Follow-up commands run as a new browser visit.'); },
    stop(workerId, reason) {
      const session = sessions.get(workerId);
      if (session) stop(session, { type: 'stop', reason });
    },
  };
}

// Individual desktop verbs share fleet eligibility, but do not create a screenshot visit.
export async function runFleetBrowserVerb(host: string, verb: string, args: Record<string, unknown>,
  timeoutMs: number, test?: { hosts: readonly string[]; ssh: import('../../ssh/ssh-fs.js').SshFsDeps }) {
  const { fleetHosts, parseBrowserFleetPolicy } = await import('./browser-fleet.js');
  const hosts = test?.hosts ?? fleetHosts(parseBrowserFleetPolicy().hostSelector);
  if (!hosts.includes(host)) return { ok: false, code: 'ineligible-host', output: 'This host is not eligible for browser work.' };
  const { remoteBrowserCommand } = await import('../../ssh/remote-browser.js');
  return remoteBrowserCommand(host, verb, args, { ...test?.ssh, timeoutMs });
}

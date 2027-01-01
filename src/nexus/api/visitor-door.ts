// The door that Tailscale sharing leads to. Serve hands a visitor over as a plain local connection, so on the main
// listener he looks like the owner's own browser on this computer. Whoever comes in here is a visitor instead: no peer
// address is known, and every road that trusts this computer asks for the key.
import type { BunServerLike } from '../../boot/ws-bridge.js';
import { debug } from '../../debug/log.js';

const APART = 10_000; // not-policy: distance of the two doors, so that the shared address needs no second setting
const FIRST_FREE = 1_024; // not-policy: ports below need an administrator
/** Answers only here: sharing is not switched on toward a listener that is not this door. */
export const VISITOR_DOOR_PATH = '/.well-known/elanous/visitor-door';

export function visitorDoorPort(port: number): number {
  return port - APART >= FIRST_FREE ? port - APART : port + APART;
}

/** The same server, but it does not say where a request came from. */
export function visitorServer(server: BunServerLike): BunServerLike {
  return new Proxy(server as object, {
    get(target, name) {
      if (name === 'requestIP') return () => null;
      if (name === 'visitors') return true;
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as BunServerLike;
}

const AGAIN_MS = 2_000; // not-policy: the program that ran before may still hold the door for a moment

export function openVisitorDoor(
  port: number,
  route: (req: Request, server: BunServerLike) => Promise<Response | undefined>,
  rest: Record<string, unknown>,
): { port: number; stop(): void } {
  const door = visitorDoorPort(port);
  let server: ReturnType<typeof Bun.serve> | undefined;
  let later: ReturnType<typeof setTimeout> | undefined;
  const open = (first: boolean): void => {
    try {
      server = Bun.serve({
        ...rest, port: door, hostname: '127.0.0.1',
        fetch: async (req: Request, srv: unknown) => new URL(req.url).pathname === VISITOR_DOOR_PATH
          ? Response.json({ for: port })
          : (await route(req, visitorServer(srv as BunServerLike))) ?? new Response(null, { status: 101 }),
      } as unknown as Parameters<typeof Bun.serve>[0]);
      debug.log('nexus.visitor-door', 'open', { port, door });
    } catch (error) {
      if (first) debug.log('nexus.visitor-door', 'taken', { port, door, error: String(error) });
      later = setTimeout(() => open(false), AGAIN_MS); // wait-reason: the door is free only when the program before has ended
      later.unref?.();
    }
  };
  open(true);
  return { port: door, stop: () => { clearTimeout(later); void server?.stop(true); } };
}

export async function visitorDoorAnswers(port: number, ask: (url: string, init: RequestInit) => Promise<Response> = fetch): Promise<boolean> {
  try {
    const answer = await ask(`http://127.0.0.1:${visitorDoorPort(port)}${VISITOR_DOOR_PATH}`, { signal: AbortSignal.timeout(2_000) }); // wait-reason: a local door answers at once or is not there
    return answer.ok && (await answer.json() as { for?: unknown }).for === port;
  } catch { return false; }
}

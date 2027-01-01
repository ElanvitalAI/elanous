// Advertise only a generated, non-personal label. Never use the computer's hostname or account.
import { randomBytes } from 'node:crypto';
import Bonjour from 'bonjour-service';
import { debug } from '../debug/log.js';

export function announceDoor(port: number, makeBonjour: () => Bonjour = () => new Bonjour(undefined, () => debug.log('device-door', 'announcement-failed'))): () => void {
  const id = randomBytes(8).toString('hex');
  const name = `Elanous ${id}`;
  const host = `elanous-${id}.local`;
  const bonjour = makeBonjour();
  let service: ReturnType<Bonjour['publish']>;
  try {
    service = bonjour.publish({ name, type: 'elanous-door', protocol: 'tcp', port, host, probe: false, disableIPv6: true });
  } catch (error) {
    bonjour.destroy();
    throw error;
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    // A delayed send callback must not schedule a fresh broadcast after the goodbye.
    service.destroyed = true;
    service.stop(() => bonjour.destroy());
  };
}

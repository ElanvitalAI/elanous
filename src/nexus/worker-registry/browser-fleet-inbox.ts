import { debug } from '../../debug/log.js';
import { openMsgStore } from '../../msg/msg-store.js';
import type { BrowserFleetInbox } from './browser-fleet-remote.js';

const STOP_KIND = 'browser-fleet-stop';
const address = (workerId: string) => `session:${workerId}`;

export function createBrowserFleetInbox(pollMs: number): BrowserFleetInbox & { close(): void } {
  const store = openMsgStore();
  const listeners = new Map<string, Parameters<BrowserFleetInbox['subscribe']>[1]>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  function check() {
    timer = undefined;
    for (const [workerId, receive] of listeners) {
      try {
        const recipient = address(workerId);
        const message = store.listByRecipient(recipient).find((row) => row.kind === STOP_KIND);
        if (message) {
          receive({ type: 'stop', reason: message.body });
          store.ackMessage(recipient, message.id, 'done');
        }
      } catch (error) {
        debug.log('browser-fleet.inbox', 'Stop inbox receipt will be retried', { workerId, error: String(error) });
      }
    }
    schedule();
  }

  function schedule() {
    if (!timer && listeners.size > 0) timer = setTimeout(check, pollMs);
  }

  return {
    subscribe(workerId, receive) {
      listeners.set(workerId, receive);
      schedule();
      return () => {
        listeners.delete(workerId);
        if (!listeners.size) {
          clearTimeout(timer);
          timer = undefined;
        }
      };
    },
    close() {
      clearTimeout(timer);
      listeners.clear();
      store.close();
    },
  };
}

export function postBrowserFleetStop(workerId: string, expiresAt: string): void {
  const store = openMsgStore();
  try {
    store.post({ from: 'session:browser-fleet-desktop', to: address(workerId), kind: STOP_KIND, body: 'Stopped from the desktop.', expiresAt });
  } finally {
    store.close();
  }
}

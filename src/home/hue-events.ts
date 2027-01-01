// Hue event stream parsing is intentionally independent of storage: motion is never recorded.
const MAX_EVENT_BYTES = 64 * 1024; // not-policy: bound memory consumed by one untrusted event

export interface HueButtonEvent { readonly id: string; readonly event: string }

/** Extract motion and button resource events from one Hue v2 event-stream data payload. */
export function hueEvents(data: string): { readonly motions: string[]; readonly buttons: HueButtonEvent[] } {
  if (data.length > MAX_EVENT_BYTES) return { motions: [], buttons: [] };
  let events: unknown;
  try { events = JSON.parse(data); } catch { return { motions: [], buttons: [] }; }
  if (!Array.isArray(events)) return { motions: [], buttons: [] };
  const motions: string[] = [];
  const buttons: HueButtonEvent[] = [];
  for (const event of events) {
    if (!event || typeof event !== 'object' || event.type !== 'update' || !Array.isArray(event.data)) continue;
    for (const item of event.data) {
      if (!item || typeof item !== 'object' || typeof item.id !== 'string') continue;
      if (item.type === 'motion' && item.motion?.motion === true && item.motion?.motion_valid !== false) {
        motions.push(item.id);
      } else if (item.type === 'button' && item.button && typeof item.button === 'object') {
        const buttonEvent = typeof item.button.button_report?.event === 'string'
          ? item.button.button_report.event
          : typeof item.button.last_event === 'string'
            ? item.button.last_event
            : undefined;
        if (buttonEvent) buttons.push({ id: item.id, event: buttonEvent });
      }
    }
  }
  return { motions, buttons };
}

/** Extract motion resource IDs from one Hue v2 event-stream data payload. */
export function motionResources(data: string): string[] {
  return hueEvents(data).motions;
}

export type HueEventListener = ((id: string) => void) | { readonly motion?: (id: string) => void; readonly button?: (event: HueButtonEvent) => void };

/** Consume one SSE response, tolerating arbitrary chunk and line boundaries. */
export async function readHueEvents(body: ReadableStream<Uint8Array>, onEvent: HueEventListener): Promise<void> {
  const onMotion = typeof onEvent === 'function' ? onEvent : onEvent.motion;
  const onButton = typeof onEvent === 'function' ? undefined : onEvent.button;
  const reader = body.getReader(), decoder = new TextDecoder();
  let buffer = '', data: string[] = [], size = 0, overflow = false;
  const line = (value: string): void => {
    if (!value) {
      if (!overflow && data.length) {
        const parsed = hueEvents(data.join('\n'));
        if (onMotion) for (const id of parsed.motions) onMotion(id);
        if (onButton) for (const btn of parsed.buttons) onButton(btn);
      }
      data = []; size = 0; overflow = false; return;
    }
    if (value.startsWith('data:')) {
      const part = value.slice(5).replace(/^ /u, ''); size += part.length;
      if (size > MAX_EVENT_BYTES) { overflow = true; data = []; }
      else if (!overflow) data.push(part);
    }
  };
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) { line(buffer.slice(0, end).replace(/\r$/u, '')); buffer = buffer.slice(end + 1); }
      if (buffer.length > MAX_EVENT_BYTES) throw new Error('Hue event line too long');
    }
  } finally { reader.releaseLock(); }
}

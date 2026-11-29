import { describe, expect, test } from 'bun:test';
import { createOverlayViewerTracker } from './overlay-viewers.js';

describe('overlay viewer presence', () => {
  test('notifies once only after the final connection closes', () => {
    const gone: string[] = [];
    const viewers = createOverlayViewerTracker((id) => gone.push(id));
    const first = viewers.connect('device-a');
    const second = viewers.connect('device-a');
    first();
    first();
    expect(gone).toEqual([]);
    second();
    second();
    expect(gone).toEqual(['device-a']);
    expect(viewers.isConnected('device-a')).toBe(false);
  });
  test('cancels delayed cleanup on reconnect and disposal', async () => {
    const gone: string[] = [];
    const viewers = createOverlayViewerTracker((id) => gone.push(id), 30);
    viewers.connect('device-a')();
    const disconnect = viewers.connect('device-a');
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(gone).toEqual([]);
    disconnect();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(gone).toEqual(['device-a']);
    viewers.connect('device-b')();
    viewers.dispose();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(gone).toEqual(['device-a']);
  });
  test('keeps reconnecting viewer present until the final connection closes', () => {
    const viewers = createOverlayViewerTracker();
    const first = viewers.connect('device-a');
    const second = viewers.connect('device-a');
    const other = viewers.connect('device-b');
    first();
    first(); // both error and close may fire
    expect(viewers.isConnected('device-a')).toBe(true);
    second();
    expect(viewers.isConnected('device-a')).toBe(false);
    expect(viewers.isConnected('device-b')).toBe(true);
    other();
    expect(viewers.isConnected('device-b')).toBe(false);
  });
});

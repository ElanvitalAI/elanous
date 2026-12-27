import { describe, expect, test } from 'bun:test';
import { bindCrossOsStop } from './cross-os-stop.js';

describe('cross OS Stop', () => {
  test('stops the ledger when the caller stops and detaches after the run', () => {
    const controller = new AbortController();
    const reasons: string[] = [];
    const detach = bindCrossOsStop(controller.signal, { stop: reason => reasons.push(reason ?? '') });
    controller.abort();
    expect(reasons).toEqual(['person']);
    detach();
  });
  test('a prior stop is never treated as permission to start', () => {
    const controller = new AbortController();
    controller.abort();
    const reasons: string[] = [];
    bindCrossOsStop(controller.signal, { stop: reason => reasons.push(reason ?? '') });
    expect(reasons).toEqual(['person']);
  });
  test('detaching prevents a completed run being stopped later', () => {
    const controller = new AbortController();
    const reasons: string[] = [];
    bindCrossOsStop(controller.signal, { stop: reason => reasons.push(reason ?? '') })();
    controller.abort();
    expect(reasons).toEqual([]);
  });
});

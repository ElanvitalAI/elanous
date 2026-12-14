import { describe, expect, test } from 'bun:test';
import { runInNewContext } from 'node:vm';
import { hoverAction, pressKeyAction, selectOptionAction, waitForPageAction, type ActionLimits, type Cdp } from './browser-agent-actions.js';

const limits: ActionLimits = { actionTimeoutMs: 10, snapshotMaxLines: 10, snapshotLineChars: 80, evaluateMaxChars: 100 };

describe('browser input primitives', () => {
  test('hover dispatches real CDP mouse movement at located target', async () => {
    const calls: Array<[string, Record<string, unknown> | undefined]> = [];
    const cdp: Cdp = async (method, params) => { calls.push([method, params]); return method === 'Runtime.evaluate' ? { result: { value: { x: 10, y: 20, w: 10, h: 10, type: '', editable: false } } } : {}; };
    expect(await hoverAction(cdp, { selector: '#target' }, limits)).toEqual({ hovered: '#target' });
    expect(calls.at(-1)).toEqual(['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: 20 }]);
  });
  test('hover refuses to move the mouse if ownership changes while locating', async () => {
    const calls: string[] = [];
    const cdp: Cdp = async (method) => {
      calls.push(method);
      return { result: { value: { x: 10, y: 20, w: 10, h: 10, type: '', editable: false } } };
    };
    await expect(hoverAction(cdp, { selector: '#target' }, { ...limits, beforeInput: () => { throw new Error('handed off'); } })).rejects.toThrow('handed off');
    expect(calls).toEqual([]);
  });
  test('handoff during selector wait prevents actual scroll and mouse input', async () => {
    let handedOff = false;
    let scrolls = 0;
    let mouseMoves = 0;
    let evaluations = 0;
    const element = { scrollIntoView: () => { scrolls++; } };
    const document = {
      querySelector: () => handedOff ? element : null,
      querySelectorAll: () => [],
    };
    const cdp: Cdp = async (method, params) => {
      if (method === 'Input.dispatchMouseEvent') { mouseMoves++; return {}; }
      evaluations++;
      const value = runInNewContext(String(params?.expression), { document });
      handedOff = true;
      return { result: { value } };
    };
    await expect(hoverAction(cdp, { selector: '#late' }, {
      ...limits, actionTimeoutMs: 1000,
      beforeInput: () => { if (handedOff) throw new Error('handed off'); },
    })).rejects.toThrow('handed off');
    expect(evaluations).toBe(1);
    expect(scrolls).toBe(0);
    expect(mouseMoves).toBe(0);
  });
  test('key dispatches down and up; unsupported keys are refused', async () => {
    const calls: string[] = [];
    const cdp: Cdp = async (_method, params) => { calls.push(String(params?.type)); return {}; };
    await pressKeyAction(cdp, { key: 'ArrowDown' });
    expect(calls).toEqual(['keyDown', 'keyUp']);
    await expect(pressKeyAction(cdp, { key: 'x' })).rejects.toMatchObject({ code: 'bad-request' });
    await expect(pressKeyAction(cdp, { key: 'Enter' })).rejects.toMatchObject({ code: 'refused' });
    expect(calls).toHaveLength(2);
  });
  test('select checks page result and propagates failures', async () => {
    const ok: Cdp = async () => ({ result: { value: 'ok' } });
    const refused: Cdp = async () => ({ result: { value: 'refused' } });
    expect(await selectOptionAction(ok, { selector: 'select', value: 'a' })).toEqual({ selected: 'a' });
    await expect(selectOptionAction(refused, { selector: 'select', value: 'a' })).rejects.toMatchObject({ code: 'refused' });
  });
  test('wait matches and fails closed with bounded timeout', async () => {
    let calls = 0;
    const cdp: Cdp = async () => ({ result: { value: ++calls > 1 } });
    expect(await waitForPageAction(cdp, { text: 'ready' }, limits)).toEqual({ matched: 'text' });
    await expect(waitForPageAction(async () => ({ result: { value: false } }), { selector: '#missing', timeoutMs: 0 }, limits)).rejects.toMatchObject({ code: 'timeout' }); // 출처: #45950 zero timeout exercises the immediate deadline boundary
    await expect(waitForPageAction(cdp, { timeoutMs: 1 }, limits)).rejects.toMatchObject({ code: 'bad-request' }); // 출처: #45950 nonzero timeout without a selector or text exercises input validation
  });
});

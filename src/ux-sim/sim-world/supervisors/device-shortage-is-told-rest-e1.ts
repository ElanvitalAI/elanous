import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
type ReactTestInstance = { children: Array<ReactTestInstance | string>; props: Record<string, any> };
const requirePwa = createRequire(import.meta.dir + '/../../../../apps/pwa/package.json');
const { createElement } = requirePwa('react') as { createElement: (type: unknown, props?: Record<string, unknown>, ...children: unknown[]) => unknown };
const { act, create } = requirePwa('react-test-renderer') as {
  act: (fn: () => void | Promise<void>) => Promise<void>;
  create: (el: unknown) => {
    root: ReactTestInstance & {
      findByProps: (p: Record<string, unknown>) => { props: Record<string, any> };
      findAllByType: (t: string) => ReactTestInstance[];
    };
    unmount: () => Promise<void> | void;
  };
};
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider';
import { HouseDevicesCard } from '../../../../apps/pwa/src/components/settings/HouseDevicesCard';
import { createHouseDevices } from '../../../device-door/house-devices.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const text = (node: ReactTestInstance | string): string => typeof node === 'string' ? node : node.children.map(text).join(' ');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DEVICE-SHORTAGE-IS-TOLD-REST-E1', title: 'An unread device list is not an empty list',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'house'); mkdirSync(root, { recursive: true });
    const documentBefore = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { visibilityState: 'visible', querySelector: () => null } });
    const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => [], plan: async () => [] });
    const house = createHouseDevices({ dir: root, root, runner: () => runner, federation: () => false, platform: 'darwin', port: 0, network: async () => ({ id: 'home', address: '127.0.0.1' }), announce: () => () => {}, stayAwake: { acquire: () => () => {} } });
    const client = { fetchResponse: (path: string, init?: RequestInit) => house.handle(new Request(`http://localhost${path}`, init)) };
    let tree: ReturnType<typeof create> | undefined;
    try {
      await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: { config: { baseUrl: '', token: '' }, client } as never, children: createElement(HouseDevicesCard, { lookMs: 50 }) })); });
      const page = () => text(tree!.root);
      // source: 내부 문서 `SIMKIT` §1; wait for the real card's asynchronous polling.
      const waitFor = async (phrase: string) => { for (let n = 0; n < 500; n++) { if (page().includes(phrase)) return; await act(async () => { await Bun.sleep(10); }); } throw new Error(`Expected ${phrase}; observed ${page()}`); };
      await act(async () => { tree!.root.findByProps({ role: 'switch' }).props.onChange(); });
      await waitFor('No device yet.');
      writeFileSync(join(root, 'devices.json'), '{broken', { mode: 0o600 });
      await waitFor('Your devices could not be read.');
      const failed = page();
      assert.ok(failed.includes('Your devices could not be read.'), `Expected read failure; observed ${failed}`);
      assert.ok(!failed.includes('No device yet.'), `Expected no empty-list message after read failure; observed ${failed}`);
      writeFileSync(join(root, 'devices.json'), '{"devices":[]}', { mode: 0o600 });
      await act(async () => { await tree!.root.findAllByType('button').find(button => text(button).includes('Try again'))!.props.onClick(); });
      await waitFor('No device yet.');
      assert.ok(!page().includes('Your devices could not be read.'), `Expected recovered list; observed ${page()}`);
      writeFileSync(join(root, 'devices.json'), '{}', { mode: 0o600 });
      await waitFor('Your devices could not be read.');
      assert.ok(!page().includes('No device yet.'), `Expected malformed list not to appear empty; observed ${page()}`);
      ctx.recorder.event('device-list-failure-and-recovery', { failedReadReported: true, noFalseEmpty: true, emptyAfterRecovery: true, malformedReported: true });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { if (tree) await act(async () => tree!.unmount()); house.stop(); if (documentBefore) Object.defineProperty(globalThis, 'document', documentBefore); else Reflect.deleteProperty(globalThis, 'document'); }
  },
}];

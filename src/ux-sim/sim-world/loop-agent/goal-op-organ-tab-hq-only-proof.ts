import { deepStrictEqual } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import { loadLoopTabsPolicy } from '../../../els/loop-agents.js';
import { declaredHqHost } from '../../../hq/declaration.js';
import { hqLocalHostName } from '../../../hq/hq.js';
import { loadOrganViewPolicy, organTabTitle, organViewTarget } from '../../../loop-agent/v3/organ-view.js';
import { loopViewPaneAgent, writeLoopViewTab } from '../../../loop-agent/v3/loop-view.js';
import { reconcileLoopTabs, type LoopTabsEls } from '../../../loops/trigger-cli.js';
import type { SimWorldDeviceDef, SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const sceneId = 'GOAL-OP-ORGAN-TAB-HQ-ONLY-PROOF';
const deviceId = 'TWO-HOST-ORGAN-TABS';
const repo = resolve(import.meta.dir, '../../../..');

function twoHosts(universeRoot: string) {
  const { fixture } = parse(readFileSync(new URL('../../worlds/packs/loop-agent/goal-op-organ-tab-hq-only-proof.yaml', import.meta.url), 'utf8')) as {
    fixture: { initialHq: string; peer: string };
  };
  const found = loadOrganViewPolicy().find(row => row.autoOpen);
  if (!found) throw new Error('Expected an auto_open organ in the organ-view policy');
  const organ = found; // narrowed binding: the hoisted host() below cannot see the if-narrowing
  const target = organViewTarget(organ);
  const title = organTabTitle(organ);
  const workspaces = [...new Set([organ.space, loadLoopTabsPolicy().space])].map(name => ({ id: name, name }));

  function host(name: string) {
    const root = join(universeRoot, name);
    const hostPath = join(root, 'host');
    mkdirSync(join(root, 'hq'), { recursive: true });
    writeFileSync(hostPath, name);
    writeFileSync(join(root, 'federation.yaml'), stringify({ hq: { authorityLocation: fixture.initialHq } }));
    const panes = new Map<string, { tab: string; title: string; workspace: string; command: string[]; state: string }>();
    const add = (tab: string, state: string, command = ['eln', 'loop', 'view', target]) =>
      panes.set(tab, { tab, title, workspace: organ.space, command, state });
    return { name, root, hostPath, panes, add };
  }

  const initial = host(fixture.initialHq);
  const peer = host(fixture.peer);
  let opened = 0;
  return {
    initial, peer, target, space: organ.space,
    moveHq() {
      for (const one of [initial, peer]) {
        writeFileSync(join(one.root, 'hq', 'local.json'), JSON.stringify({ holder: peer.name }));
      }
    },
    async reconcile(local: typeof initial, ctx: SimWorldScenarioContext) {
      const remote = local === initial ? peer : initial;
      const panes = [local, remote].flatMap(host => [...host.panes.values()].map(pane => ({
        ...pane, host: host.name, reach: host === local ? 'local' : 'up',
        address: `${host.name}:${pane.workspace}/${pane.tab}/pane`,
      })));
      const mutations: string[] = [];
      const els: LoopTabsEls = args => {
        const [verb, noun] = args;
        const ok = { status: 0, stdout: '', stderr: '' };
        if (verb === 'ls') return { ...ok, stdout: JSON.stringify({ workspaces, panes }) };
        if (verb === 'tab' && noun === 'close') {
          const tab = args.at(-1)!;
          mutations.push(`close ${tab}`);
          if (!local.panes.delete(tab)) throw new Error(`Attempted to close a nonlocal tab: ${tab}`);
          return ok;
        }
        if (verb === 'new') {
          const command = args.slice(args.indexOf('--') + 1);
          if (loopViewPaneAgent(command) === target) {
            mutations.push(`open ${target}`);
            deepStrictEqual(args[args.indexOf('--ws') + 1], organ.space);
            local.add(`opened-${++opened}`, 'working', command);
          }
          return ok;
        }
        throw new Error(`Unexpected els command: ${args.join(' ')}`);
      };
      const hqHere = declaredHqHost(local.root) === hqLocalHostName({ config: {}, hostPath: local.hostPath });
      const result = await reconcileLoopTabs(repo, local.root, { els, hqHere });
      ctx.recorder.seam('reconcileLoopTabs', { host: local.name, hqHere, panes }, { mutations, views: result.views });
      return mutations;
    },
  };
}

export const simWorldDevices: readonly SimWorldDeviceDef<ReturnType<typeof twoHosts>>[] = [
  { id: deviceId, title: 'Two isolated ELS hosts with a federated listing', create: ctx => twoHosts(ctx.universeRoot) },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: sceneId,
  title: 'Two-host reconciliation opens the organ tab only on HQ and handles local tabs on HQ change',
  devices: [deviceId],
  async run(ctx) {
    const device = ctx.device<ReturnType<typeof twoHosts>>(deviceId);
    const { initial, peer, target, space } = device;
    try {
      peer.add('unrecorded', 'working');
      peer.add('exited', 'exited');

      // The peer's visible organ panes cannot satisfy the initial HQ's local intent.
      deepStrictEqual(await device.reconcile(initial, ctx), [`open ${target}`], 'C1/U1: HQ opens locally');
      deepStrictEqual(await device.reconcile(initial, ctx), [], 'C1: the HQ keeps its own tab');
      deepStrictEqual(await device.reconcile(peer, ctx), ['close unrecorded', 'close exited'], 'E1/U1: peer cleans only its own unrecorded tabs');

      // Use the same persistence operation as els loop open.
      writeLoopViewTab(peer.root, { agent: target, open: true });
      deepStrictEqual(await device.reconcile(peer, ctx), [`open ${target}`], 'E1: manual intent is honored on the peer');
      deepStrictEqual(await device.reconcile(peer, ctx), [], 'E1: recorded local tab is kept');
      const manualTabs = [...peer.panes.keys()].map(tab => `close ${tab}`);
      writeLoopViewTab(peer.root, { agent: target, open: false });
      deepStrictEqual(await device.reconcile(peer, ctx), manualTabs, 'E1: forgotten intent stops preserving the tab');

      const oldHqTabs = [...initial.panes.keys()].map(tab => `close ${tab}`);
      device.moveHq();
      deepStrictEqual(await device.reconcile(peer, ctx), [`open ${target}`], 'E2: new HQ opens with the old HQ still visible');
      deepStrictEqual(await device.reconcile(initial, ctx), oldHqTabs, 'E2: old HQ closes the tab it opened');
      deepStrictEqual(await device.reconcile(peer, ctx), [], 'E2: new HQ keeps its local tab after handoff');
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'organ-tab-reconciliation-mismatch', diff: String(error) };
    }
  },
}];

import { ChildProcess } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { BrowserProgenitor, loadBrowserPolicy } from '../../../kit/elan-progenitor/browser-progenitor.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'ELAN-PROGENITOR-BROWSER';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'Queue browser demand through warmup, then cool and remove the idle profile',
  async run({ universeRoot, recorder }) {
    const policy = loadBrowserPolicy();
    const store = new WorkerRegistryStore(':memory:');
    const port = Promise.withResolvers<string>();
    const readingPort = Promise.withResolvers<void>();
    const children = new Map<number, ChildProcess>();
    let spawned = 0;
    const actorFor = (id: string, hostClass: string) => new BrowserProgenitor({
      id, policy, store,
      facts: { hostClass, chrome: { binary: 'synthetic-chrome', version: '1.0' } },
      runtime: {
        async accessBinary() {},
        createProfile: () => mkdtemp(join(universeRoot, 'profile-')),
        readActivePort() {
          readingPort.resolve();
          return port.promise;
        },
        removeProfile: dir => rm(dir, { recursive: true, force: true }),
        spawnChrome() {
          const pid = ++spawned;
          const child = Object.assign(new ChildProcess(), { pid });
          children.set(pid, child);
          return child;
        },
        killChrome(pid) {
          const child = children.get(pid);
          if (!child) throw new Error('Unknown browser process');
          children.delete(pid);
          child.emit('close', null, 'SIGKILL');
        },
        async fetchDevTools(url) {
          return Response.json(url.endsWith('/json/version')
            ? { Browser: 'Chrome/1.0' }
            : [{ type: 'service_worker', url: 'chrome-extension://synthetic/service-worker.js' }]);
        },
      },
    });
    const id = 'synthetic-browser';
    const actor = actorFor(id, policy.hosts[0]!);
    const refused = actorFor('excluded-browser', policy.refuseHosts[0]!);
    const profiles = () => readdir(universeRoot).then(names => names.filter(name => name.startsWith('profile-')));
    const demand = { browser_requests: 1, idleMinutes: 0 };
    const room = { hostRoom: 1, budgetRoom: 1 };
    try {
      const blocked = await refused.reconcile(demand, room);
      const warm = actor.reconcile(demand, room);
      await Promise.race([readingPort.promise, warm]);
      const requestId = 'synthetic-request';
      let settled = false;
      recorder.event('browser.request', { requestId });
      const claim = actor.inbox({ type: 'claim', requestId }).finally(() => { settled = true; });
      await Promise.resolve();
      const waited = !settled && !store.getWorker(id) && spawned === 1;
      port.resolve('12345');
      const [grow, lease] = await Promise.all([warm, claim]);
      const working = store.getWorker(id)?.actualState === 'working';
      const leaseExists = (await profiles()).some(name => join(universeRoot, name) === lease.profileDir);
      await actor.inbox({ type: 'release', requestId });
      const claimResidue = (await profiles()).length;

      const spare = await actor.reconcile(demand, room);
      const idleWorker = store.getWorker(id)?.actualState === 'idle';
      const idle = { browser_requests: 0, idleMinutes: policy.idleMinutes };
      const cool = await actor.reconcile(idle, room);
      const residue = (await profiles()).length;
      const states = store.eventsSince(0).filter(event => event.type === 'output')
        .map(event => JSON.parse(event.detail!).event);
      const expected = ['warming', 'ready', 'claimed', 'cooling', 'released', 'warming', 'ready', 'cooling', 'released'];
      recorder.event('browser.signal', { ...demand, ...grow });
      recorder.event('browser.signal', { ...idle, ...cool });
      const pass = blocked.target === 0 && grow.grow === 1 && grow.target <= policy.max &&
        working && waited && lease.version === '1.0' && leaseExists && claimResidue === 0 &&
        spare.grow === 1 && idleWorker && cool.cool === 1 && cool.target === 0 &&
        !store.getWorker(id) && children.size === 0 && residue === 0 &&
        states.length === expected.length && expected.every((state, index) => states[index] === state);
      const result = { cell, synthetic: true, pass, waited, residue, states };
      recorder.event('done-when', result);
      return pass ? { ok: true } : { ok: false, diff: JSON.stringify(result) };
    } finally {
      store.close();
    }
  },
}];

// External fleet/provider devices for the cross-process host-sanity replay.
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { notToRetire, sanityTick } from '../../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../../kit/incident/index.js';
import { resourceLedgerPath } from '../../../../resource-ledger/resource-ledger.js';

const [root, at, label] = process.argv.slice(2) as [string, string, string];
const target = 'spot-aws-12261519-60102b91';
const result = await sanityTick({ root, ledger: resourceLedgerPath(root), now: new Date(at), apply: true, budgetMs: 4000,
  io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [], federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
  retire: async (host, provider, instance) => {
    if (host === target) {
      const why = notToRetire([{ host, provider: 'aws', market: 'spot', instanceId: target + '-id', state: 'ready' }], ['ready'], host, provider, instance);
      if (why) throw Error(why);
    }
    appendFileSync(join(root, 'provider-calls'), label + ':' + host + '\n');
    if (host === 'spot-aws-cut' && label === 'first') {
      writeFileSync(join(root, 'in-flight'), 'started');
      setInterval(() => {}, 1000);
      await new Promise<never>(() => {});
    }
  },
});
writeFileSync(join(root, label + '.json'), JSON.stringify(result));

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { censusTick, collectSightings, registeredPaths } from '../../../kit/ops-work/census.js';
import { listOpsWork, loadOpsWorkPolicy } from '../../../kit/ops-work/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPS-CENSUS-REPLACES-NOT-REGISTERED',
  title: 'Census reports live legacy scripts named in ops.replaces',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'graphs/ops');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'cutover.yaml'), `graph_id: cutover
ops:
  owner: OP
  purpose: Replace the old cron job
  replaces: ['{seatState}/OP/tools/old.sh']
nodes:
  - input:
      run: 'sh {seatState}/OP/tools/current.sh'
`);
    const entries = listOpsWork(ctx.universeRoot);
    if (entries[0]?.header.replaces[0] !== '{seatState}/OP/tools/old.sh') {
      return simWorldFailure('Missing replacement declaration', JSON.stringify(entries));
    }
    const policy = loadOpsWorkPolicy();
    const home = ctx.universeRoot;
    const registered = registeredPaths(entries, policy, { home, seatState: join(home, 'seat-state') });
    const observations = collectSightings({
      crontab: () => '* * * * * sh ~/seat-state/OP/tools/old.sh',
      launchd: () => ['sh ~/seat-state/OP/tools/current.sh'],
      processes: () => 'sh ~/seat-state/OP/tools/old.sh',
    }, policy, home);
    const alerts: string[] = [];
    const tick = censusTick({ ...observations, policy, registered, openKeys: () => [],
      raise: f => { alerts.push(`${f.source} ${f.key}`); return 'opened'; },
      resolve: () => {},
    });
    ctx.recorder.event('census', { alerts, findings: tick.findings.length });
    if (observations.sightings.length !== 3 || alerts.length !== 1 ||
        alerts[0] !== `crontab unregistered-ops-script:${home}/seat-state/OP/tools/old.sh`) {
      return simWorldFailure('Expected one legacy cron incident', JSON.stringify({ observations, alerts }));
    }
    return { ok: true };
  },
}];

// External gateway transport fixture; the decision and envelope come from the shipped launch port.
import { liveDeps, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2]!;
const repo = join(root, 'repo');
const res = join(root, 'seat/RES/graph-state/spot-workers');
mkdirSync(res, { recursive: true });
writeFileSync(join(res, 'fleet.json'), JSON.stringify({ schema: 1, workers: [{ host: 'fixture-spot', market: 'spot', transport: 'gateway', instanceId: 'fixture-spot' }], preemptions: [] }));
const { setOpsValue } = await import('../../../kit/ops-values/door.js');
const configured = await setOpsValue({ key: 'guardian-spot-workers/gateway.yaml#gateway.admin', value: 'w', by: 'GUARDIAN', why: 'isolated relay fixture' }, { stateRoot: join(root, 'state') });
if (!configured.ok) throw Error(`fixture relay configuration: ${configured.error}`);
const policy = loadFleetConductorPolicy();
const d = liveDeps({ input: { vars: { stateRoot: join(root, 'state'), seatState: join(root, 'seat') } } },
  { policy: { ...policy, ship: { ...policy.ship, cwd: repo } } });
const goal = { id: 'fixture-cell', goal: 'Inspect fixture', files: ['output.txt'], attempts: 2 };
const answer = d.ports.launch('fixture-spot', 'fixture-goal', [goal], { [policy.placement.account.preemptible.modelEnv]: 'hq:fixture' }, 'subagent');
if (!answer.ok) throw Error(`launch: ${answer.detail}`);

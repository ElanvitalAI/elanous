import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { livePaths, livePorts } from '../../../land-graph/train/live.js';
import { managerLedgerTick } from '../../../land-graph/train/manager-act.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenarioContext } from '../types.js';
import { replay } from './heal-fix-unmeasured-train-checks-2612222357.js';

/** Drive the actual train ledger and manager; the synthetic check supplies only the outside result. */
export async function checkHoldExpiry(ctx: SimWorldScenarioContext) {
  const root = ctx.universeRoot;
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), '');
  const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'land-graph', 'train.jsonl'), knowhowFile: join(root, 'knowhow.txt') };
  let now = Date.parse('2026-12-22T23:53:54.389Z');
  const ports = livePorts(policy, paths, () => {}, undefined, undefined, () => now);
  await replay(root, { ledger: (event, time) => { now = time; ports.ledger(event); }, stopOnHold: true });
  const ledger = readFileSync(paths.ledgerFile, 'utf8').trim().split('\n').map(s => JSON.parse(s));
  const hold = ledger.find(row => row.event === 'train.parked' && row.pr === 46955);
  if (hold?.at !== '2026-12-22T23:53:54.389Z' || hold?.owner !== 'GATE-DESK' || hold.reasonCode !== 'gate-check-queue' || hold.until !== '2026-12-23T00:03:54.389Z')
    return simWorldFailure(JSON.stringify(hold), 'train did not record the owned hold');
  const file = join(root, 'land-graph', 'manager-prescriptions.jsonl');
  // The real train emits other events too, which the manager may independently prescribe.
  const read = () => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(s => JSON.parse(s)).filter(row => row.door === 'hold-owner') : [];
  await managerLedgerTick(root, new Date('2026-12-23T00:03:54.388Z'));
  if (read().length) return simWorldFailure(JSON.stringify(read()), 'manager acted before expiry');
  await managerLedgerTick(root, new Date('2026-12-23T00:03:54.389Z'));
  await managerLedgerTick(root, new Date('2026-12-23T00:03:54.389Z'));
  const rows = read();
  const row = rows[0];
  if (rows.length !== 1 || row.event !== 'prescription' || row.pr !== 46955 || row.head !== 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa46955' || row.owner !== 'GATE-DESK' || row.reason !== 'gate-check-queue' || row.expiry !== '2026-12-23T00:03:54.389Z' || !/^msg:\d+$/u.test(row.requestId))
    return simWorldFailure(JSON.stringify(rows), 'manager did not write one expiry prescription');
  ctx.recorder.event('real-hold-expiry', { hold, prescription: row });
  return { ok: true } as const;
}

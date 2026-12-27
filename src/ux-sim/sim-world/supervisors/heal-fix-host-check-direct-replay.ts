// Linux FIFO makes the real fleet read block synchronously, without a fake implementation of the check.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';

const waitUntil = async (predicate: () => boolean, ms: number, message: string) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (predicate()) return; await new Promise(r => setTimeout(r, 25)); }
  throw Error(message);
};

export async function replayDirectSync(root: string) {
  if (process.platform !== 'linux') throw Error('FIFO replay requires Linux /proc to observe the blocked read');
  mkdirSync(root, { recursive: true });
  const now = new Date(), ledger = resourceLedgerPath(root), seat = join(root, 'seat');
  const hosts = ['spot-aws-12260459-3889fa38', 'spot-aws-other'];
  recordWorldEvents(hosts.map(host => ({ event: 'world-actor' as const, at: now.toISOString(), by: 'SIM', actor: {
    id: `host:${host}`, host, kind: 'host' as const, mode: 'owner' as const, registered: true, declaredState: 'off' as const,
    meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:aws'] },
  } })), ledger);
  const census = join(root, 'host-registry/reconcile');
  mkdirSync(census, { recursive: true });
  const matches = hosts.map(host => ({ host, provider: 'aws', id: `${host}-id`, state: 'RUNNING' }));
  writeFileSync(join(census, 'last.json'), JSON.stringify({ at: now.toISOString(), measured: ['aws'], unavailable: [], matches,
    drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'aws' })) }));
  const spotDir = join(seat, 'RES/graph-state/spot-workers');
  mkdirSync(spotDir, { recursive: true });
  const fleet = join(spotDir, 'fleet.json'), fifo = join(spotDir, 'blocked-fleet');
  const made = spawnSync('mkfifo', [fleet]);
  assert.equal(made.status, 0, 'create the blocking fake fleet');
  linkSync(fleet, fifo);
  const hostModule = new URL('../../../guardian/host-sanity.ts', import.meta.url).href;
  const incidentModule = new URL('../../../kit/incident/index.ts', import.meta.url).href;
  const resultPath = join(root, 'direct-result.json');
  const script = join(root, 'direct-sanity.ts');
  writeFileSync(script, `import {sanityTick} from ${JSON.stringify(hostModule)};
import {loadIncidentPolicy} from ${JSON.stringify(incidentModule)};
import {writeFileSync,renameSync} from 'node:fs';
const root=${JSON.stringify(root)};
const result=await sanityTick({root,ledger:${JSON.stringify(ledger)},now:new Date(${JSON.stringify(now.toISOString())}),apply:true,budgetMs:40000,
 io:{stateRoot:root,policy:loadIncidentPolicy().policy!},panes:()=>[],federation:()=>({hosts:[],seats:{},path:root})});
writeFileSync(${JSON.stringify(resultPath + '.tmp')},JSON.stringify(result));
renameSync(${JSON.stringify(resultPath + '.tmp')},${JSON.stringify(resultPath)});`);
  const child = spawn(process.execPath, [script], { env: { ...process.env, ELANOUS_SEAT_STATE: seat, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, stdio: 'ignore' });
  let blockedPid: number | undefined;
  try {
    const hash = createHash('sha256').update(hosts[0]!).digest('hex');
    const lock = join(root, 'host-registry', `sanity-retire-${hash}.lock`);
    await waitUntil(() => {
      try { const pid = Number.parseInt(readFileSync(lock, 'utf8'), 10); if (Number.isInteger(pid) && pid > 0) { blockedPid = pid; return true; } }
      catch { /* creation and PID write are separate */ }
      return false;
    }, 12000, 'first retirement did not take its fence');
    let state = 'not seen';
    try {
      await waitUntil(() => {
        try { state = readFileSync(`/proc/${blockedPid}/wchan`, 'utf8').trim(); return state === 'wait_for_partner'; }
        catch { state = 'gone'; return false; }
      }, 6000, 'first retirement never blocked opening the fleet FIFO');
    } catch (error) {
      throw Error(`${String(error)}: pid=${blockedPid} wchan=${state} result=${existsSync(resultPath) ? readFileSync(resultPath, 'utf8') : 'none'}`);
    }
    unlinkSync(fleet);
    const fleetData = JSON.stringify({ workers: hosts.map(host => ({ host, provider: 'aws', market: 'spot', instanceId: `${host}-id`, state: 'ready' })) });
    writeFileSync(fleet, fleetData);
    await waitUntil(() => existsSync(resultPath), 45000, 'same sanityTick never produced its report while first read was blocked');
    const result = JSON.parse(readFileSync(resultPath, 'utf8'));
    assert.ok(result.errors.some((s: string) => s.includes(`${hosts[0]}: Error: retire(over budget)`)), 'blocked host is not reported as successful');
    assert.ok(result.errors.some((s: string) => s.includes(hosts[1]) && s.includes('fleet list still uses it')), `the next host reached its real fleet identity check: ${JSON.stringify(result.errors)}`);
    assert.ok(existsSync(join(root, 'host-registry/sanity.json')), 'the actual sanity report was written');
    assert.equal(readFileSync(`/proc/${blockedPid}/wchan`, 'utf8').trim(), 'wait_for_partner', 'first read is still synchronously blocked');
    await waitUntil(() => child.exitCode !== null || child.signalCode !== null, 5000, 'reporting process did not terminate');
    assert.equal(child.exitCode, 0, 'reporting process exited normally');
    assert.equal(Number.parseInt(readFileSync(lock, 'utf8'), 10), blockedPid, 'worker still owns the fence after its parent exits');
    unlinkSync(resultPath);
    const retry = spawn(process.execPath, [script], { env: { ...process.env, ELANOUS_SEAT_STATE: seat, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, stdio: 'ignore' });
    try {
      await waitUntil(() => existsSync(resultPath), 45000, 'retry did not produce a report');
      const again = JSON.parse(readFileSync(resultPath, 'utf8'));
      assert.ok(again.errors.some((s: string) => s.includes(hosts[0]) && s.includes('acquireLockAsync: timed out')), 'retry did not start a duplicate retirement');
      assert.ok(again.errors.some((s: string) => s.includes(hosts[1]) && s.includes('fleet list still uses it')), 'the next host was checked again');
      assert.equal(Number.parseInt(readFileSync(lock, 'utf8'), 10), blockedPid, 'the original worker still owns the fence');
    } finally { if (retry.exitCode === null && retry.signalCode === null) retry.kill('SIGKILL'); }
    const writer = spawn(process.execPath, ['-e', `require('node:fs').writeFileSync(${JSON.stringify(fifo)},${JSON.stringify(fleetData)})`], { stdio: 'ignore' });
    await new Promise<void>((resolve, reject) => { writer.once('error', reject); writer.once('exit', code => code === 0 ? resolve() : reject(Error(`FIFO writer exited ${code}`))); });
    await waitUntil(() => !existsSync(lock), 10000, 'blocked worker did not release its fence after the fake source recovered');
    blockedPid = undefined;
    return { errors: result.errors, blockedWhileReported: true };
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    if (blockedPid && blockedPid !== child.pid) { try { process.kill(blockedPid, 'SIGKILL'); } catch { /* already exited */ } }
  }
}

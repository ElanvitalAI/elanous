import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readinessRowOf } from '../../../kit/host-readiness/index.js';
import { emptyFleet, loadFleet, loadSpotPolicy, saveFleet } from '../../../res-graphs/spot-workers.js';
import { loadReady, resRoot } from '../../../res-graphs/burst.js';
import { resourceLedgerPath, readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-ONBOARD-SPOT-HOSTS',
  title: 'The res onboard door admits a spot only after a real-task PASS',
  async run(ctx) {
    for (const variant of ['pass', 'red', 'missing', 'failed-receipt', 'permanent'] as const) {
      const dir = join(ctx.universeRoot, String(ctx.seed), variant);
      const config = join(dir, 'config');
      const seat = join(dir, 'seat');
      const home = join(dir, 'home');
      const root = resRoot(seat);
      const host = variant === 'permanent' ? 'permanent-sim' : 'spot-sim';
      const offer = loadSpotPolicy().offers.find(o => o.market === 'spot')!;
      const now = new Date();
      if (variant !== 'permanent') {
        saveFleet({ root, now }, { ...emptyFleet(), workers: [{
          ...offer, offerId: offer.id, host, instanceId: 'sim-instance', publicIp: null, tailnetIp: null,
          hourlyUsd: 0, state: 'onboarding', launchedAt: now.toISOString(), stateAt: now.toISOString(),
        }] });
      }
      mkdirSync(config, { recursive: true });
      mkdirSync(home, { recursive: true });
      const script = (name: string, body: string) => {
        const path = join(dir, name);
        writeFileSync(path, '#!/bin/sh\nset -eu\n' + body, { mode: 0o700 });
        return path;
      };
      const res = script('res-actuator', `
echo "res:$1" >> "$CALLS"
case "$1" in
  detect) echo '{"os":"linux","cpus":4,"ramGiB":16,"container":"none"}' ;;
  sanitize|auth|smoke) ;;
  catchup) if [ "$CASE" != permanent ]; then echo 'rail-catchup: host is not on the fixed list' >&2; exit 2; fi ;;
  *) exit 2 ;;
esac
`);
      const spot = script('spot-actuator', `
echo "spot:$1" >> "$CALLS"
case "$1" in
  source) echo '{"main":"0123456789abcdef0123456789abcdef01234567"}' ;;
  version|auth) ;;
  smoke)
    if ! grep -q '"registryHealth":"onboarding"' "$LEDGER" || grep -q '"registryHealth":"ready"' "$LEDGER"; then exit 3; fi
    if [ -e "$FACTS" ] || grep -Fq "$2/child-harness" "$POOL"; then exit 3; fi
    if [ "$CASE" = red ]; then echo 'real task failed' >&2; exit 1; fi
    if [ "$CASE" = missing ]; then echo '{}'; exit 0; fi
    if [ "$CASE" = failed-receipt ]; then echo '{"task":"SPOT_TASK sha=0123456789abcdef0123456789abcdef01234567 secs=2 rc=1"}'; exit 0; fi
    echo '{"task":"SPOT_TASK sha=0123456789abcdef0123456789abcdef01234567 secs=2 rc=0"}' ;;
  *) exit 2 ;;
esac
`);
      // Source preparation sends a script on stdin. The post-ready sweep probes via argv.
      script('ssh', `
case "$*" in
  *"bash -s --"*) echo source-tree >> "$CALLS"; cat >/dev/null; echo source-tree-fresh ;;
  *".elanous/spot/first-note"*) echo store >> "$CALLS"; for arg do command=$arg; done; sh -c "$command" ;;
  *"disk_free_kb="*) echo readiness >> "$CALLS"; echo os=Linux; echo tailnet=down ;;
  *) echo unexpected-ssh >> "$CALLS"; exit 2 ;;
esac
`);
      const calls = join(dir, 'calls');
      const facts = join(config, 'resource-facts', 'policy.json');
      const permanentPolicy = join(dir, 'permanent-policy.json');
      if (variant === 'permanent') writeFileSync(permanentPolicy, JSON.stringify({ hosts: { 'permanent-sim': { tags: [] } } }));
      const cli = spawnElanousSync([
        `--test=${config}`, '--config-dir', config, 'res', 'onboard', host, '--reason', 'fleet scene', '--json',
      ], {
        stateDir: config, encoding: 'utf8', timeout: 30_000,
        env: { ...process.env, ELANOUS_CAPSULE_PROD_DISPATCH: undefined, HOME: home, PATH: `${dir}:${process.env.PATH}`, ELANOUS_SEAT_STATE: seat, ELANOUS_STATE_DIR: config, ELANOUS_STATE_DIR_SOURCE: 'explicit',
          ELANOUS_RES_ACTUATOR: res, ELANOUS_SPOT_ACTUATOR: spot, ELANOUS_RES_SMOKE_PR: 'sim-smoke',
          RESOURCE_FACTS_POLICY: variant === 'permanent' ? permanentPolicy : facts, CALLS: calls, FACTS: facts, LEDGER: resourceLedgerPath(config), POOL: join(root, 'spot-workers', 'pool-bodies.yaml'), CASE: variant },
      });
      const observed = {
        exit: cli.status, calls: existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [],
        ready: loadReady(root)[host]?.state, fleet: loadFleet(root).workers[0]?.state, published: existsSync(facts),
        health: readResourceLedger(resourceLedgerPath(config)).flatMap(event =>
          event.event === 'world-actor' && event.actor.host === host
            ? [event.actor.meta?.registryHealth ?? { readiness: readinessRowOf(event.actor.meta?.readiness)?.verdict }] : [])
          // The states in their order: one state may be written more than once.
          .filter((state, i, all) => JSON.stringify(state) !== JSON.stringify(all[i - 1])),
      };
      const expected = variant === 'permanent'
        ? { exit: 0, calls: ['res:detect', 'res:sanitize', 'res:catchup', 'res:auth', 'res:smoke', 'store'], ready: 'ready', fleet: undefined, published: false, health: ['ready'] }
        : { exit: 1, calls: ['res:detect', 'spot:source', 'res:sanitize', 'source-tree', 'spot:version', 'spot:auth', 'spot:smoke', ...(variant === 'pass' ? ['store', 'unexpected-ssh', 'readiness', 'spot:cloud', 'unexpected-ssh', 'readiness', 'spot:cloud'] : ['spot:cloud', 'spot:smoke', 'spot:cloud']), 'spot:cloud'], // after a failure: is the machine still there?
            ready: 'failed', fleet: 'failed', published: variant === 'pass',
            health: variant === 'pass' ? ['onboarding', 'ready', { readiness: 'not-ready' }] : ['onboarding'] };
      ctx.recorder.event('spot-onboard', { variant, ...observed });
      if (JSON.stringify(observed) !== JSON.stringify(expected)) {
        return { ok: false, diff: `${variant}: got ${JSON.stringify(observed)} expected ${JSON.stringify(expected)}\n${cli.stdout}${cli.stderr}` };
      }
    }
    return { ok: true };
  },
}];

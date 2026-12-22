import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadSpotPolicy, offerArg } from './spot-workers.js';

test('Azure actuator: spot/fixed ownership, failed create cleanup and confirmed zero remnants', () => {
  const root = mkdtempSync(join(tmpdir(), 'azure-supply-'));
  try {
    const state = join(root, 'state.json'), trace = join(root, 'trace.jsonl');
    writeFileSync(state, '{}');
    writeFileSync(join(root, 'az'), `#!/usr/bin/env python3
import os,sys,json
from pathlib import Path
p=Path(os.environ['AZ_STATE']); s=json.loads(p.read_text()); a=sys.argv[1:]
with open(os.environ['AZ_TRACE'],'a') as f: f.write(json.dumps(a)+'\\n')
def val(k): return a[a.index(k)+1]
if a[:2]==['group','exists']: print(json.dumps(bool(s)))
elif a[:2]==['group','show']: print(json.dumps(s))
elif a[:2]==['group','create']:
 s={'tags':{'owner':'guardian-spot','elanous-host':os.environ['AZ_HOST']},'resources':[]}
 print('{}')
elif a[:2]==['vm','create']:
 s['resources']=['vm','nic','disk','vnet']; p.write_text(json.dumps(s))
 if os.environ.get('AZ_FAIL')=='create': print('SkuNotAvailable'); sys.exit(1)
 print(json.dumps({'id':'/synthetic/vm'}))
elif a[:2]==['group','delete']:
 if os.environ.get('AZ_FAIL')=='delete': sys.exit(1)
 s={}
else: sys.exit(1)
p.write_text(json.dumps(s))
`, { mode: 0o700 });
    const pol = loadSpotPolicy(), offer = pol.offers.find(o => o.provider === 'azure' && o.market === 'spot')!;
    const host = 'spot-azure-synthetic';
    const run = (step: string, market: string, failure = '') => spawnSync('bash', ['-c', `
set -u
step=$1; host=$2; offer=$3; OWNER=guardian-spot
j() { jq -r "$1 // empty" <<<"$offer"; }
region=$(j .region); type=$(j .type); family=$(j .imageFamily); market=$(j .market); user=$(j .user)
KEY=$AZ_KEY; boot=$AZ_BOOT
join_key_drop() { :; }
tailnet_drop() { :; }
die() { exit "$1"; }
source "$AZ_ADAPTER"
az_step "$step"
`, 'azure-test', step, host, JSON.stringify({ ...offerArg(offer, pol), market })], { encoding: 'utf8', env: {
      ...process.env, PATH: `${root}:${process.env.PATH}`, AZ_STATE: state, AZ_TRACE: trace, AZ_HOST: host, AZ_FAIL: failure,
      AZ_KEY: join(root, 'key'), AZ_BOOT: join(root, 'boot'), AZ_ADAPTER: resolve('scripts/res/spot-azure.sh'),
    } });
    for (const market of ['spot', 'on-demand']) {
      expect(run('launch', market).status).toBe(0);
      const create = readFileSync(trace, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(a => a[0] === 'vm').at(-1);
      expect(create.includes('Spot')).toBe(market === 'spot');
      expect(create).toContain('--custom-data');
      expect(JSON.parse(readFileSync(state, 'utf8')).resources).toHaveLength(4);
      expect(run('terminate', market).status).toBe(0);
      expect(JSON.parse(readFileSync(state, 'utf8'))).toEqual({});
    }
    expect(run('launch', 'spot', 'create').status).toBe(4);
    expect(JSON.parse(readFileSync(state, 'utf8'))).toEqual({});
    expect(run('launch', 'spot').status).toBe(0);
    expect(run('terminate', 'spot', 'delete').status).toBe(1);
    expect(JSON.parse(readFileSync(state, 'utf8')).resources).toHaveLength(4);
    writeFileSync(state, JSON.stringify({ tags: { owner: 'somebody-else', 'elanous-host': host }, resources: ['disk'] }));
    expect(run('terminate', 'spot').status).toBe(3);
    expect(JSON.parse(readFileSync(state, 'utf8')).resources).toEqual(['disk']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

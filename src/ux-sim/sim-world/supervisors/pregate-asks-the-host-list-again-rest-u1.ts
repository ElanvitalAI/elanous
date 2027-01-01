import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-ASKS-THE-HOST-LIST-AGAIN-REST-U1',
  title: 'Host list request retries after a timeout',
  async run(ctx) {
    const cli = join(ctx.universeRoot, 'facts');
    writeFileSync(cli, '#!/bin/sh\n[ "$*" = "world facts get hosts.pregate-placement --json" ] || exit 9\nprintf \'["gate-b","mshq","gate-a","gate-b"]\\n\'\n', { mode: 0o700 });
    const python = `import json, os, subprocess, sys
from unittest.mock import patch
import pregate
real_run = subprocess.run
calls = []
def outside(argv, **kw):
    calls.append([argv[1:], kw.get('timeout')])
    if len(calls) == 1:
        raise subprocess.TimeoutExpired(argv, kw['timeout'])
    return real_run(argv, **kw)
with patch.object(sys, 'argv', ['pregate.py']), patch.object(pregate.subprocess, 'run', side_effect=outside):
    hosts, autos, _ = pregate.load_host_admission()
assert calls == [[['world', 'facts', 'get', 'hosts.pregate-placement', '--json'], 20], [['world', 'facts', 'get', 'hosts.pregate-placement', '--json'], 90]], calls
assert hosts == ('gate-b', 'gate-a'), hosts
assert autos == ('gate-b', 'gate-a'), autos
calls.clear()
os.environ['RES_FACTS_CLI'] = '/synthetic/eln'   # no answer of this program is kept
def always_timeout(argv, **kw):
    calls.append(kw['timeout'])
    raise subprocess.TimeoutExpired(argv, kw['timeout'])
with patch.object(sys, 'argv', ['pregate.py']), patch.object(pregate.subprocess, 'run', side_effect=always_timeout):
    try:
        pregate.load_host_admission()
        raise AssertionError('two timeouts admitted hosts')
    except SystemExit as exc:
        assert exc.code == 2, exc.code
assert calls == [20, 90], calls
with patch.object(sys, 'argv', ['pregate.py', '--worker']), patch.dict(os.environ, {'RES_ADMITTED_HOSTS': 'worker-a,mshq,worker-b'}), patch.object(pregate.subprocess, 'run', side_effect=AssertionError('worker asked for facts')):
    hosts, autos, _ = pregate.load_host_admission()
assert hosts == ('worker-a', 'worker-b') and autos == ('worker-a', 'worker-b'), (hosts, autos)
print('timeout then answered; placement and worker admission preserved')`;
    const run = spawnSync('python3', ['-B', '-c', python], { cwd: resolve(import.meta.dir, '../../../../seat-state/RES/tools'), env: { ...process.env, HOME: ctx.universeRoot, RES_FACTS_CLI: cli, RES_ADMITTED_HOSTS: '' }, encoding: 'utf8', timeout: 15000 });
    ctx.recorder.event('rehearsal', { status: run.status, stdout: run.stdout, stderr: run.stderr });
    if (run.status !== 0) return { ok: false, diff: `${run.stdout}\n${run.stderr}\n${run.error ?? ''}` };
    return { ok: true };
  },
}];

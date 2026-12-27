import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-ASKS-THE-HOST-LIST-AGAIN-REST-C1',
  title: 'Pregate retries a timed-out host list once',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const script = `
import contextlib, io, os, subprocess, sys
from unittest.mock import patch
import pregate as p
os.environ['RES_FACTS_CLI'] = '/synthetic/eln'
os.environ['RES_ADMITTED_HOSTS'] = 'stale'
assert os.environ['ELANOUS_STATE_DIR_SOURCE'] == 'derived', os.environ.get('ELANOUS_STATE_DIR_SOURCE')
def timeout(): return subprocess.TimeoutExpired('eln', 20)
def response(text): return subprocess.CompletedProcess(['eln'], 0, stdout=text)
def run(values, worker=False):
    with patch.object(sys, 'argv', ['pregate.py'] + (['--worker'] if worker else [])), patch.object(p.subprocess, 'run', side_effect=values) as call, contextlib.redirect_stderr(io.StringIO()) as err:
        try: result = p.load_host_admission()
        except SystemExit as e: result = e.code
        return result, call.call_count, err.getvalue()
result, calls, err = run([timeout(), response('["cloud-x","mshq","cloud-y","cloud-x"]')])
assert result == (('cloud-x', 'cloud-y'), ('cloud-x', 'cloud-y'), {}), ('second response', result, calls, err)
assert calls == 2, ('second request', calls)
result, calls, err = run([timeout(), timeout()])
assert result == 2 and calls == 2 and 'PREGATE_HOSTS_UNAVAILABLE' in err and 'PREGATE_WORLD_FACTS_FAILED' in err, ('two timeouts', result, calls, err)
result, calls, err = run([response('["cloud-x","mshq","cloud-y","cloud-x"]')])
assert result == (('cloud-x', 'cloud-y'), ('cloud-x', 'cloud-y'), {}) and calls == 1, ('first response', result, calls)
result, calls, err = run([response('not json')])
assert result == 2 and calls == 1 and 'PREGATE_WORLD_FACTS_FAILED' in err, ('broken response', result, calls, err)
result, calls, err = run([], worker=True)
assert result == (('stale',), ('stale',), {}) and calls == 0, ('worker inherited', result, calls)
print('second response accepted; two timeouts refused; first response and worker unchanged')
`;
    const result = spawnSync('python3', ['-B', '-c', script], {
      cwd: join(repo, 'seat-state/RES/tools'), encoding: 'utf8',
      env: {
        ...process.env,
        HOME: ctx.universeRoot,
        ELANOUS_STATE_DIR: ctx.universeRoot,
        ELANOUS_STATE_DIR_SOURCE: 'derived',
      }, timeout: 30000,
    });
    ctx.recorder.event('host-list-retry', { status: result.status, stdout: result.stdout, stderr: result.stderr });
    if (result.status !== 0) return { ok: false, diff: result.stderr.trim().split('\n').at(-1) || String(result.error) };
    return { ok: true };
  },
}];

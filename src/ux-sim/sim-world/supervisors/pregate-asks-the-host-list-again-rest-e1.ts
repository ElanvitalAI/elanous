// The real launcher admission door, with only its world-facts command replaced by a synthetic device.
// This covers the CLI boundary, not a REST endpoint (none is wired here on main).
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { rehearsalReceiptRow } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-ASKS-THE-HOST-LIST-AGAIN-REST-E1',
  title: 'Empty host placement stops the pregate after one answer',
  async run(ctx) {
    const cli = join(ctx.universeRoot, 'facts-device');
    const calls = join(ctx.universeRoot, 'calls');
    writeFileSync(cli, '#!/bin/sh\nprintf "call\\n" >> "$SIM_CALLS"\nprintf "[]\\n"\n', { mode: 0o700 });
    const python = `import importlib.util, sys
s = importlib.util.spec_from_file_location('pregate_scene', sys.argv[1])
p = importlib.util.module_from_spec(s); s.loader.exec_module(p)
sys.argv = ['pregate.py', '1', '--plan']
p.main()
`;
    const proc = spawnSync('python3', ['-B', '-c', python, resolve('seat-state/RES/tools/pregate.py')], {
      env: { ...process.env, HOME: ctx.universeRoot, RES_FACTS_CLI: cli, RES_ADMITTED_HOSTS: '', SIM_CALLS: calls },
      encoding: 'utf8', timeout: 5000,
    });
    const count = (() => { try { return readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).length; } catch { return 0; } })();
    const seen = { status: proc.status, stderr: proc.stderr, calls: count, error: proc.error?.message ?? null };
    ctx.recorder.event('pregate.empty-placement', seen);
    if (proc.status !== 2 || !proc.stderr.includes('No server returned by world facts') || count !== 1 || proc.error) {
      return { ok: false, reason: 'empty placement did not stop once with an explicit message', diff: JSON.stringify(seen) };
    }
    const row = rehearsalReceiptRow('pregate', { status: 'failed', exit: proc.status, warnings: [] }, proc.stderr);
    if (row.measurement !== 'not measured' || row.status !== 'failed' || row.fault !== 'rehearsal') {
      return { ok: false, reason: 'empty host list was not recorded as not measured', diff: JSON.stringify(row) };
    }
    writeFileSync(cli, '#!/bin/sh\nprintf "[\\"fixture-a\\",\\"fixture-b\\"]\\n"\n', { mode: 0o700 });
    const admission = `import importlib.util, json, sys
s = importlib.util.spec_from_file_location('pregate_scene', sys.argv[1])
p = importlib.util.module_from_spec(s); s.loader.exec_module(p)
sys.argv = ['pregate.py']
print(json.dumps(p.load_host_admission()[0]))
`;
    const populated = spawnSync('python3', ['-B', '-c', admission, resolve('seat-state/RES/tools/pregate.py')], {
      env: { ...process.env, HOME: ctx.universeRoot, RES_FACTS_CLI: cli, RES_ADMITTED_HOSTS: '' }, encoding: 'utf8', timeout: 5000,
    });
    if (populated.status !== 0 || populated.stdout.trim() !== '["fixture-a", "fixture-b"]') {
      return { ok: false, reason: 'existing placement order changed', diff: JSON.stringify({ status: populated.status, stdout: populated.stdout, stderr: populated.stderr }) };
    }
    // another program: no good answer of it is kept, so its failure is refused
    const broken = join(ctx.universeRoot, 'facts-broken');
    writeFileSync(broken, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    const failed = spawnSync('python3', ['-B', '-c', python, resolve('seat-state/RES/tools/pregate.py')], {
      env: { ...process.env, HOME: ctx.universeRoot, RES_FACTS_CLI: broken, RES_ADMITTED_HOSTS: '' }, encoding: 'utf8', timeout: 5000,
    });
    if (failed.status !== 2 || !failed.stderr.includes('PREGATE_WORLD_FACTS_FAILED') || failed.stderr.includes('No server returned by world facts')) {
      return { ok: false, reason: 'failed read was mistaken for an empty answer', diff: JSON.stringify({ status: failed.status, stderr: failed.stderr }) };
    }
    return { ok: true };
  },
}];

// CAUSE-ELSEWHERE-6A9E407FC0 — Fixture in test_pregate_send_head.py includes graphs/policies/pregate-light.yaml required by pregate
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as gateTodayScenarios } from '../land/GATE-KNOWS-TODAYS-MAIN.js';
import { simWorldScenarios as cutMeasuresScenarios } from './pregate-of-the-cut-measures.js';

const PROBE = `
import importlib.util, json
from pathlib import Path
spec = importlib.util.spec_from_file_location('fixture', 'seat-state/RES/tools/test_pregate_send_head.py')
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
f = m.SendHead(); f.setUp()
try:
    has_policy = (f.work / 'graphs/policies/pregate-light.yaml').is_file()
    max_affected = m.pregate.max_affected_tests(f.work)
    print(json.dumps({'hasPolicy': has_policy, 'maxAffected': max_affected}))
finally:
    f.doCleanups()
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-6A9E407FC0',
    title: 'Fixture in test_pregate_send_head.py includes graphs/policies/pregate-light.yaml required by pregate',
    async run(ctx) {
      const tmp = join(ctx.universeRoot, 'pregate-send-head');
      mkdirSync(tmp, { recursive: true });
      const repo = resolve(import.meta.dir, '../../../..');
      const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', TMPDIR: tmp };

      // C1: fixture includes graphs/policies/pregate-light.yaml and pregate.max_affected_tests reads it
      const probe = spawnSync('python3', ['-c', PROBE], {
        cwd: repo,
        env,
        encoding: 'utf8',
        timeout: 60_000, // source: src/release-loop/release-graph-exec.test.ts
      });
      if (probe.status !== 0) {
        return simWorldFailure('C1 probe failed', probe.stderr || probe.stdout);
      }
      let probed: { hasPolicy?: boolean; maxAffected?: number };
      try {
        probed = JSON.parse(probe.stdout.trim());
      } catch {
        return simWorldFailure('C1 probe output invalid', probe.stdout);
      }
      if (probed.hasPolicy !== true || typeof probed.maxAffected !== 'number' || probed.maxAffected < 1) {
        return simWorldFailure('C1 fixture missing graphs/policies/pregate-light.yaml', JSON.stringify(probed));
      }

      // U1: the exact shipped unittest entries that failed on main due to missing graphs/policies/pregate-light.yaml
      const entry = spawnSync(
        'python3',
        [
          '-m',
          'unittest',
          '-v',
          'seat-state.RES.tools.test_pregate_send_head.SendHead.test_rehearsal_launcher_sends_cut_and_exposes_stages_and_mismatch',
          'seat-state.RES.tools.test_pregate_send_head.SendHead.test_release_branch_is_created_only_when_absent',
        ],
        {
          cwd: repo,
          env,
          encoding: 'utf8',
          timeout: 60_000, // source: src/release-loop/release-graph-exec.test.ts
        },
      );
      const entryOut = (entry.stderr || '') + '\n' + (entry.stdout || '');
      if (entry.status !== 0 || !/\bRan 2 tests\b/.test(entryOut) || !/\bOK\s*$/.test(entryOut.trim()) || entryOut.includes('FileNotFoundError') || !entryOut.includes('test_rehearsal_launcher_sends_cut_and_exposes_stages_and_mismatch') || !entryOut.includes('test_release_branch_is_created_only_when_absent') || (entryOut.match(/\.\.\. ok/g)?.length ?? 0) !== 2) {
        return simWorldFailure('U1 shipped unittest entry failed', entryOut);
      }

      // E1: every other user of seat-state/RES/tools/test_pregate_send_head.py stays as it is
      const gateToday = await gateTodayScenarios[0].run(ctx);
      const cutMeasures = await cutMeasuresScenarios[0].run(ctx);
      const cutGoodStatus = (() => {
        if (cutMeasures.ok) return 'GREEN';
        try { return JSON.parse(cutMeasures.reason || '{}').status; } catch { return undefined; }
      })();
      const releaseExec = spawnSync(
        'bun',
        ['test', 'src/release-loop/release-graph-exec.test.ts', '-t', 'spot release worker sends a missing branch and rejects a different release commit'],
        {
          cwd: repo,
          env,
          encoding: 'utf8',
          timeout: 60_000, // source: src/release-loop/release-graph-exec.test.ts
        },
      );
      const releaseOut = (releaseExec.stdout || '') + '\n' + (releaseExec.stderr || '');
      if (!gateToday.ok || (!cutMeasures.ok && (cutMeasures.diff !== 'missing branch did not run stages' || cutGoodStatus !== 'GREEN')) || releaseExec.status !== 0 || !/\b1 pass\b/.test(releaseOut) || !/\b0 fail\b/.test(releaseOut)) {
        return simWorldFailure('E1 existing callers of test_pregate_send_head.py failed', JSON.stringify({ gateToday, cutMeasures, releaseOut }));
      }

      ctx.recorder.event('cause-elsewhere-6a9e407fc0', {
        hasPolicy: probed.hasPolicy,
        maxAffected: probed.maxAffected,
        gateTodayOk: gateToday.ok,
        cutGoodStatus,
        releaseExecStatus: releaseExec.status,
      });
      return { ok: true };
    },
  },
];

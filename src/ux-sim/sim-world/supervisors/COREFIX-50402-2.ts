import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { pinDesiredSha } from '../../../kit/stage-ledger/rail-desired.js';
import { createRailInstallDevice } from '../../../kit/stage-ledger/rail-world-install.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const OLD = '1'.repeat(40);
const NEW = '2'.repeat(40);

async function run(): Promise<SimWorldScenarioOutcome> {
  const tmpBase = isInsideOpsRoot(tmpdir()) ? (process.platform === 'win32' ? process.cwd() : '/tmp') : tmpdir();
  const stateRoot = mkdtempSync(join(tmpBase, 'corefix-50402-2-'));
  try {
    const railDir = join(stateRoot, 'rail');
    pinDesiredSha({ railDir, sha: OLD, by: 'OP' });
    const out: string[] = [];
    const errs: string[] = [];
    const deviceInstall = createRailInstallDevice('hq', undefined, {
      origin: async () => 'https://example.invalid/repo.git',
      async run(host, argv) {
        if (host === 'worker-b' && argv[0] === 'env') throw new Error('self-update failed (1)');
        if (argv[0] === 'eln') return `elanous ${host === 'worker-a' ? OLD : NEW}`;
        if (argv.includes('rev-parse') && argv.includes('HEAD')) return NEW;
        if (argv[0] === 'cat') {
          if (host === 'worker-a') return JSON.stringify({ commit: OLD });
          return JSON.stringify({ commit: NEW });
        }
        return '';
      },
    });
    const facts = resolveFacts({
      policy: null,
      actors: ['hq', 'worker-a', 'worker-b', 'worker-c'].map(host => ({
        id: `host:${host}`,
        kind: 'host' as const,
        host,
        declaredState: 'on' as const,
        state: 'on' as const,
        reason: null,
        meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' },
      })),
    });

    const rc = await railLedgerRun([], {
      stateRoot,
      host: 'hq',
      env: { ELANOUS_ACTOR: 'graph:rail', ELANOUS_WHY: 'corefix-50402-2' },
      out: line => out.push(line),
      err: line => errs.push(line),
      railAllowed: () => true,
      readWorldFacts: () => facts,
      installHost: async call => {
        if (call.host === 'worker-c') throw new Error('ssh transport rejected');
        return deviceInstall(call);
      },
      observeHostFailure: () => {},
      raiseIncident: () => 'raised',
      spawn() { throw new Error('world-host rail invoked a shell wrapper'); },
    }, { worldHosts: true, railDir, pin: NEW, rollbackOnFail: true });

    if (rc === 0) return { ok: false, diff: 'railLedgerRun unexpectedly succeeded when 3 hosts failed' };
    const hqLine = out.find(l => l.startsWith('hq:'));
    const aLine = errs.find(l => l.startsWith('worker-a:'));
    const bLine = errs.find(l => l.startsWith('worker-b:'));
    const cLine = errs.find(l => l.startsWith('worker-c:'));

    const checks: [string, string | undefined, string[]][] = [
      ['hq', hqLine, ['화면=222222222222']],
      ['worker-a (SHA mismatch, known screen)', aLine, ['install failed', '화면=111111111111', '노랑']],
      ['worker-b (install failed, unknown screen)', bLine, ['install failed', '화면=모름', '노랑']],
      ['worker-c (device rejected, unknown screen)', cLine, ['install failed', '화면=모름', '노랑']],
    ];
    for (const [label, line, needles] of checks) {
      if (!line || needles.some(n => !line.includes(n))) {
        return {
          ok: false,
          diff: `${label} line missing expected screen/yellow info: line=${JSON.stringify(line ?? null)} rc=${rc} out=${JSON.stringify(out)} errs=${JSON.stringify(errs)}`,
        };
      }
    }
    return { ok: true };
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50402-2',
  title: 'railLedgerRun prints screen (known or 모름) and 노랑 on failed and mismatched hosts',
  run,
}];

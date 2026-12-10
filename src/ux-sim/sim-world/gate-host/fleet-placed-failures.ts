// CHILD-HARNESS-BATCH-REMOTE-SPAWN-7-2 — The fleet stays correct across placed execution and injected remote failures
import {
  decideGateDispatch,
  dispatchHeavyCheck,
  GATE_REMOTE_DEFAULTS,
  runOnRemote,
  type GateRemoteRunner,
  type RemoteRunOutcome,
  type SshResult,
} from '../../../self-implement/gate-remote.js';
import type { SimWorldScenario } from '../types.js';

interface FleetCaseSpec {
  readonly name: 'placed' | 'unreachable' | 'lost' | 'oversized';
  readonly tool: 'self-gate' | 'ci-typecheck-changed';
  readonly routeHost: string;
  readonly ssh: SshResult;
  readonly expectedRc: number;
  readonly expectedLocal: number;
  readonly expectedOutcomeKind: RemoteRunOutcome['kind'];
  readonly expectedStage?: string;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FLEET-PLACED-FAILURES',
    title: 'The fleet stays correct across placed execution and injected remote failures',
    async run(ctx) {
      const seed = ctx.seed || 1;
      const headSha = `${seed.toString(16).padStart(8, '0')}${'cd'.repeat(16)}`;
      const mainSha = `${(seed + 10).toString(16).padStart(8, '0')}${'ef'.repeat(16)}`;
      const hostA = `fleet-host-a-${seed}`;
      const hostB = `fleet-host-b-${seed}`;
      const localFallbackRc = 7;

      const makeRunner = (onSsh: (selected: string, script: string) => SshResult): GateRemoteRunner => ({
        local(_cmd, args) {
          if (args[0] === 'rev-parse') return { rc: 0, stdout: `${args[1] === 'origin/main' ? mainSha : headSha}\n`, stderr: '' };
          if (args[0] === 'status') return { rc: 0, stdout: '', stderr: '' };
          if (args[0] === 'config') return { rc: 0, stdout: 'https://example.invalid/fleet/repo.git\n', stderr: '' };
          return { rc: 0, stdout: '', stderr: '' };
        },
        ssh(selected, script) {
          return onSsh(selected, script);
        },
      });

      // 1. Live gate-remote decision placement verifies auto-placement selects remote execution (no observe-only shortcut)
      const placement = decideGateDispatch({
        flags: { local: false, remote: hostA },
        settings: { ...GATE_REMOTE_DEFAULTS, slotWaitSeconds: 0 },
        load1: 1,
        env: { NODE_ENV: 'test' },
      });
      if (placement.mode !== 'remote' || placement.host !== hostA) {
        return { ok: false, reason: 'placement-not-remote', diff: JSON.stringify(placement) };
      }

      const specs: readonly FleetCaseSpec[] = [
        {
          name: 'placed',
          tool: 'self-gate',
          routeHost: hostA,
          ssh: { rc: 0, stdout: JSON.stringify({ status: 'pass', seed }), stderr: '\n__GATE_REMOTE_RC=0\n' },
          expectedRc: 0,
          expectedLocal: 0,
          expectedOutcomeKind: 'ran',
        },
        {
          name: 'unreachable',
          tool: 'ci-typecheck-changed',
          routeHost: hostB,
          ssh: { rc: 255, stdout: '', stderr: 'ssh: connect to host port 22: Connection refused' },
          expectedRc: localFallbackRc,
          expectedLocal: 1,
          expectedOutcomeKind: 'infra',
          expectedStage: 'ssh',
        },
        {
          name: 'lost',
          tool: 'ci-typecheck-changed',
          routeHost: hostB,
          ssh: { rc: 255, stdout: 'partial-truncated-chunk', stderr: '\n__GATE_REMOTE_RC=0\n' },
          expectedRc: localFallbackRc,
          expectedLocal: 1,
          expectedOutcomeKind: 'infra',
          expectedStage: 'ssh-incomplete',
        },
        {
          name: 'oversized',
          tool: 'self-gate',
          routeHost: hostA,
          ssh: { rc: null, stdout: '', stderr: '', error: 'spawnSync ssh ENOBUFS' },
          expectedRc: 1,
          expectedLocal: 0,
          expectedOutcomeKind: 'infra',
          expectedStage: 'ssh',
        },
      ];

      for (const item of specs) {
        let selectedHost = '';
        let localCalls = 0;
        let outText = '';
        let errText = '';
        let observedOutcome: RemoteRunOutcome | null = null;
        const runner = makeRunner((host) => {
          selectedHost = host;
          return item.ssh;
        });

        const directOutcome = runOnRemote(
          { repo: '/fleet-repo', host: item.routeHost, mirror: GATE_REMOTE_DEFAULTS.mirror, argv: ['verify'], hostCap: 2 },
          runner,
        );
        if (directOutcome.kind !== item.expectedOutcomeKind) {
          return { ok: false, reason: `${item.name}-direct-outcome`, diff: JSON.stringify(directOutcome) };
        }
        if (item.expectedStage && directOutcome.kind === 'infra' && directOutcome.stage !== item.expectedStage) {
          return { ok: false, reason: `${item.name}-stage`, diff: JSON.stringify(directOutcome) };
        }

        const rc = await dispatchHeavyCheck(
          {
            tool: item.tool,
            repo: '/fleet-repo',
            flags: { local: false, remote: true },
            remoteArgv: ['fleet-check', `--seed=${seed}`],
            json: item.name === 'placed',
            runLocal: () => {
              localCalls += 1;
              return localFallbackRc;
            },
            onRemoteOutcome: (outcome) => {
              observedOutcome = outcome;
            },
          },
          {
            runner,
            routeHost: () => item.routeHost,
            settings: { ...GATE_REMOTE_DEFAULTS, slotWaitSeconds: 0 },
            env: { NODE_ENV: 'test' },
            load1: 1,
            write: {
              out: (chunk) => { outText += Buffer.from(chunk).toString('utf8'); },
              err: (chunk) => { errText += Buffer.from(chunk).toString('utf8'); },
            },
          },
        );

        const actual = {
          name: item.name,
          selectedHost,
          rc,
          localCalls,
          observedKind: (observedOutcome as RemoteRunOutcome | null)?.kind ?? null,
        };
        if (
          selectedHost !== item.routeHost ||
          rc !== item.expectedRc ||
          localCalls !== item.expectedLocal ||
          actual.observedKind !== item.expectedOutcomeKind
        ) {
          return { ok: false, reason: `${item.name}-dispatch-mismatch`, diff: JSON.stringify({ expected: item, actual }) };
        }
        if (item.name === 'placed') {
          const parsed = JSON.parse(outText) as { host?: string; remote?: boolean; status?: string };
          if (parsed.host !== item.routeHost || parsed.remote !== true || parsed.status !== 'pass') {
            return { ok: false, reason: 'placed-json-annotation', diff: outText };
          }
        } else if (item.name === 'oversized' && !errText.includes('ENOBUFS')) {
          return { ok: false, reason: 'oversized-stderr-missing', diff: errText };
        }
        ctx.recorder.event('gate.remote.fleet', {
          case: item.name,
          host: selectedHost,
          tool: item.tool,
          rc,
          localCalls,
          outcome: actual.observedKind,
          ...(item.expectedStage ? { stage: item.expectedStage } : {}),
        });
      }

      return { ok: true };
    },
  },
];

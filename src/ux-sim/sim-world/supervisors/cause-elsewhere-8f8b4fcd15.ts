// CAUSE-ELSEWHERE-8F8B4FCD15 — capsule-e2e-chain enables shipment SSH and includes the type-check fixture
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { missingTypecheckGateConfig, resolveTypecheckConfig } from '../../../typecheck-ratchet.js';
import { capsule, runChain, type CapsuleDevice } from '../fleet/capsule-e2e-chain.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-8F8B4FCD15',
    title: 'capsule-e2e-chain enables shipment SSH and includes the type-check fixture',
    async run(ctx) {
      try {
        const deviceRoot = join(ctx.universeRoot, 'device');
        mkdirSync(deviceRoot, { recursive: true });
        let device: CapsuleDevice | undefined;
        await capsule(deviceRoot, 'implement', 'bash', '', { ready: (d) => { device = d; } });
        assert(device, 'C1: capsule device must be prepared');
        assert(device.seams.policy, 'C1: capsule device must include shipment policy');

        const gitSsh = device.seams.policy.ship.gitSsh;
        assert.notEqual(gitSsh, 'false', 'C1: shipment SSH must not be set to false');
        const sshProbe = spawnSync('sh', ['-c', `${gitSsh} ${device.host} "echo ssh-ok"`], { encoding: 'utf8' });
        assert.equal(sshProbe.status, 0, `C1: shipment SSH must succeed: ${sshProbe.stderr}`);
        assert.equal(sshProbe.stdout.trim(), 'ssh-ok', 'C1: shipment SSH must execute the remote command');

        assert.equal(existsSync(join(device.hq, 'tsconfig.json')), true, 'U1: worker fixture must include tsconfig.json');
        assert.equal(existsSync(join(device.hq, 'tsconfig.gate.json')), true, 'U1: worker fixture must include tsconfig.gate.json');
        assert.equal(existsSync(join(device.hq, 'scripts/ci-typecheck-changed.ts')), true, 'U1: worker fixture must include scripts/ci-typecheck-changed.ts');
        assert.equal(resolveTypecheckConfig(device.hq)?.config, 'tsconfig.gate.json', 'U1: resolveTypecheckConfig must select tsconfig.gate.json');
        assert.equal(missingTypecheckGateConfig(device.hq), null, 'U1: missingTypecheckGateConfig must report null');
        const typecheckProbe = spawnSync(process.execPath, ['run', 'scripts/ci-typecheck-changed.ts', '--local'], {
          cwd: device.hq,
          encoding: 'utf8',
        });
        assert.equal(typecheckProbe.status, 0, `U1: ci-typecheck-changed must succeed: ${typecheckProbe.stderr}`);

        const chainRoot = join(ctx.universeRoot, 'chain');
        mkdirSync(chainRoot, { recursive: true });
        const outcomes: Record<string, string> = {};
        await runChain(chainRoot, (name, reason) => {
          outcomes[name] = reason;
          ctx.recorder.event(name, { reason });
        }, 'implement');
        assert.deepEqual(outcomes, { 'bash-implement': 'ok', 'zsh-implement': 'ok' }, 'E1: capsule-e2e-chain implement path stays green');

        ctx.recorder.event('cause-elsewhere-8f8b4fcd15', {
          gitSshEnabled: gitSsh !== 'false',
          hasGateConfig: existsSync(join(device.hq, 'tsconfig.gate.json')),
          hasChecker: existsSync(join(device.hq, 'scripts/ci-typecheck-changed.ts')),
          outcomes,
        });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error), 'capsule-e2e-chain shipment SSH or type-check fixture check failed');
      }
    },
  },
];

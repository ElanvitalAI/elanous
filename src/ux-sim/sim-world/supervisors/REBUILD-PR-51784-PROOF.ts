import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { relayMissionToolEnv } from '../../../agent-mission/hq-relay-mission.js';
import { missionChildEnv } from '../../../agent-mission/mission-out.js';
import {
  guardConfigWrite,
  MissionHostConfigWriteRefusedError,
  missionProcessSignal,
  type ConfigGuardPolicy,
} from '../../../kit/config-overwrite-guard/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const POLICY: ConfigGuardPolicy = {
  protectedKeys: ['llm', 'onboarding'],
  shrinkBackupRatio: 0.5,
  keepBackups: 2,
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-51784-PROOF',
  title: 'A mission never writes the host configuration while isolated config writes remain allowed',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'mission-host-cfg-'));
    const hostDir = join(root, 'host', '.elanous');
    const isolatedDir = join(root, 'isolated');
    mkdirSync(hostDir, { recursive: true });
    mkdirSync(isolatedDir, { recursive: true });

    const hostConfigPath = join(hostDir, 'config.json');
    const isolatedConfigPath = join(isolatedDir, 'config.json');
    const initialHost = {
      llm: { provider: 'openrouter', model: 'probe-model', apiKey: 'sk-probe' },
      onboarding: { completed: true, ready: true, version: 1 },
      padding: 'x'.repeat(256),
    };
    const initialHostText = `${JSON.stringify(initialHost, null, 2)}\n`;
    writeFileSync(hostConfigPath, initialHostText);

    // 1. Mission child and relay tool envs carry the mission identity signals.
    const childEnv = missionChildEnv(join(root, 'state'), 'mission-51784', { PATH: process.env.PATH, HOME: join(root, 'host') });
    const relayEnv = relayMissionToolEnv(childEnv);
    const childSig = missionProcessSignal(childEnv);
    const relaySig = missionProcessSignal(relayEnv);
    if (!childSig || !relaySig) {
      return simWorldFailure('mission-env-signal', `childSig=${String(childSig)} relaySig=${String(relaySig)}`);
    }

    // 2. Writing the host config inside a mission is refused even when keeping protected keys or passing reset intent.
    const events: string[] = [];
    const missionDeps = {
      opsConfigPaths: [hostConfigPath],
      testSignal: () => null,
      missionSignal: () => missionProcessSignal(relayEnv),
      policy: POLICY,
      log: (event: string) => events.push(event),
    };

    let refusedKeepAll = false;
    try {
      guardConfigWrite(hostConfigPath, JSON.stringify({ ...initialHost, obsidian: { vault: '/tmp/v' } }), {}, missionDeps);
    } catch (err) {
      refusedKeepAll = err instanceof MissionHostConfigWriteRefusedError;
    }

    let refusedReset = false;
    try {
      guardConfigWrite(hostConfigPath, JSON.stringify({ errorReports: { noticeShown: true } }), { intent: 'reset' }, missionDeps);
    } catch (err) {
      refusedReset = err instanceof MissionHostConfigWriteRefusedError;
    }

    const hostUnchanged = readFileSync(hostConfigPath, 'utf8') === initialHostText;

    // 3. Writing an isolated config inside a mission is unaffected.
    const isolatedVerdict = guardConfigWrite(isolatedConfigPath, JSON.stringify({ isolated: true }), {}, missionDeps);

    // 4. Outside a mission, normal guard behavior still holds (reset intent is allowed with backup).
    const normalVerdict = guardConfigWrite(
      hostConfigPath,
      JSON.stringify({ errorReports: { noticeShown: true } }),
      { intent: 'reset' },
      { ...missionDeps, missionSignal: () => null, now: () => 123 },
    );

    const results = {
      childSig,
      relaySig,
      refusedKeepAll,
      refusedReset,
      hostUnchanged,
      isolatedKind: isolatedVerdict.kind,
      normalKind: normalVerdict.kind,
      normalHasBackup: normalVerdict.kind === 'allowed' && typeof normalVerdict.backup === 'string',
      events,
    };
    ctx.recorder.event('mission-host-config.boundaries', results);

    if (
      !refusedKeepAll
      || !refusedReset
      || !hostUnchanged
      || isolatedVerdict.kind !== 'not-ops'
      || normalVerdict.kind !== 'allowed'
      || !results.normalHasBackup
      || events.filter((e) => e === 'mission-overwrite-refused').length !== 2
    ) {
      return simWorldFailure('mission-host-config', JSON.stringify(results));
    }
    return { ok: true };
  },
}];

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { gatePost } from '../../../msg/post-gate.js';
import { simWorldScenarios as liaison } from './HOT-FILE-SPLIT-LIAISON-MAP-DF51AC-R2.js';
import { simWorldScenarios as liaisonMap } from './HOT-FILE-SPLIT-LIAISON-MAP-DF51AC-R2.js';
import { simWorldScenarios as doors, runLandingOrder } from '../ops/train-manager-no-act-doors.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'CORE-FINDINGS-OTHER-5-REST-E1';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...{
    id: 'CORE-FINDINGS-OTHER-5-REST-E1',
    title: 'Preserve liaison and landing action door checks',
  },
  id,
  title: 'Existing liaison and owned-door checks remain enforced without adding behavior',
  async run(ctx) {
    // Preservation baseline at the sender entry: the owned door is admitted, but a
    // foreign door cannot be added alongside it, regardless of entrance or order.
    for (const entrance of ['cli', 'tool'] as const) {
      for (const [refs, expected] of [
        [['act:land-repair'], 'post'],
        [['act:judge-scene-request'], 'refuse'],
        [['act:land-repair', 'act:judge-scene-request'], 'refuse'],
        [['act:judge-scene-request', 'act:land-repair'], 'refuse'],
      ] as const) {
        const result = gatePost({ entrance, envelope: {
          from: 'OP', to: 'TRAIN-MANAGER', kind: 'request', intent: 'request', needsAck: true,
          refs: [...refs], body: 'Check the repair lane',
        } }, { pendingPassive: () => 0, turnsLastHour: () => 0 });
        if (result.action !== expected || (result.action === 'refuse' && !result.error.startsWith('no-act-door:'))) {
          return simWorldFailure(`C1 ${entrance} refs=${JSON.stringify(refs)}: expected ${expected}${expected === 'refuse' ? ' with no-act-door:' : ''}, observed ${JSON.stringify(result)}`);
        }
      }
    }
    // An unregistered door is foreign too, including when paired with an owned door.
    for (const entrance of ['cli', 'tool'] as const) {
      for (const refs of [['act:not-a-registered-door'], ['act:land-repair', 'act:not-a-registered-door'],
        ['act:not-a-registered-door', 'act:land-repair']]) {
        const result = gatePost({ entrance, envelope: {
          from: 'OP', to: 'TRAIN-MANAGER', kind: 'request', intent: 'request', needsAck: true,
          refs, body: 'Check the repair lane',
        } }, { pendingPassive: () => 0, turnsLastHour: () => 0 });
        if (result.action !== 'refuse' || !result.error.startsWith('no-act-door:'))
          return simWorldFailure(JSON.stringify({ entrance, refs, result }), 'Unregistered action door must be refused');
      }
    }
    // Re-enter both existing real doors. Their literal refusal and acceptance checks remain
    // the source of truth; this scene pins their combined contract without adding a route.
    {
      const liaison = liaisonMap[0];
      if (!liaison) return simWorldFailure('HOT-FILE-SPLIT-LIAISON-MAP-DF51AC-R2 scene missing');
      if (liaison.id !== 'HOT-FILE-SPLIT-LIAISON-MAP-DF51AC-R2') {
        return simWorldFailure('HOT-FILE-SPLIT-LIAISON-MAP-DF51AC-R2 scene is not first');
      }
      const liaisonResult = await liaison.run(ctx);
      if (liaisonResult.ok !== true) {
        return simWorldFailure(`liaison contract regressed: ${liaisonResult.diff}`);
      }

      const landingResult = await runLandingOrder(ctx.universeRoot);
      if (landingResult.ok !== true) {
        return simWorldFailure(`owned-door contract regressed: ${landingResult.diff}`);
      }

      // Independent literal check for C1: both existing checks must pass, and no new action
      // result is accepted by this remainder scene.
      const existingChecksStillPass = liaisonResult.ok === true && landingResult.ok === true;
      if (existingChecksStillPass !== true) {
        return simWorldFailure('C1 existing checks did not remain green');
      }
      ctx.recorder.event('core-findings-other-5-rest-e1', {
        existingChecksStillPass: true,
        addedActions: 0,
      });
    }

    // Run both existing contracts, unchanged, in separate synthetic universes.
    for (const [name, scenario] of [['liaison', liaison[0]!], ['doors', doors[0]!]] as const) {
      const universeRoot = join(ctx.universeRoot, name);
      mkdirSync(universeRoot, { recursive: true });
      const result = await scenario.run({ ...ctx, universeRoot });
      if (!result.ok) return result;
    }
    // Independent literal boundary check at the real sender gate, for both entrances.
    for (const entrance of ['cli', 'tool'] as const) {
      for (const refs of [[], ['act:judge-scene-request'], ['act:land-repair', 'act:judge-scene-request'],
        ['act:judge-scene-request', 'act:land-repair']]) {
        const result = gatePost({ entrance, envelope: {
          from: 'OP', to: 'TRAIN-MANAGER', kind: 'request', intent: 'request', needsAck: true,
          refs, body: 'Check the repair lane',
        } }, { pendingPassive: () => 0, turnsLastHour: () => 0 });
        if (result.action !== 'refuse' || !result.error.startsWith('no-act-door:'))
          return simWorldFailure(JSON.stringify({ entrance, refs, result }), 'Missing or foreign action door must be refused');
      }
    }
    // An order already in the store (e.g. posted before policy changed) must not bypass receiver-side checks.
    const root = join(ctx.universeRoot, 'receiver');
    const bin = join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'eln'), '#!/bin/sh\necho invoked >> "$0.calls"\n', { mode: 0o755 });
    const store = new MsgStore(join(root, 'msg', 'messages.db'));
    const oldPath = process.env.PATH;
    try {
      const id = store.post({ from: 'OP', to: 'TRAIN-MANAGER', kind: 'request', intent: 'request', needsAck: true,
        refs: ['act:land-repair', 'act:judge-scene-request'], body: 'Check the repair lane' }).id;
      let voices = 0;
      process.env.PATH = bin;
      const pass = () => liveOwnInboxPass('train-manager', { stateRoot: root, now: new Date(),
        fallback: { address: 'TRAIN-MANAGER', l0: 'TC' }, answerOnly: true,
        openStore: () => ({ store, close() {} }),
        voice: async () => { voices++; return { reply: 'Voice fallback', refs: [], folded: false }; },
      });
      await pass();
      await pass();
      const calls = existsSync(join(bin, 'eln.calls')) ? readFileSync(join(bin, 'eln.calls'), 'utf8') : '';
      const receipts = store.listReceipts({ messageId: id });
      if (calls !== '' || voices !== 0 || !receipts.some(r => r.state === 'rejected' && r.reason === 'no-act-door:judge-scene-request') ||
          receipts.some(r => r.state === 'accepted'))
        return simWorldFailure(JSON.stringify({ calls, voices, receipts }), 'Stored mixed order must remain rejected on retry');
    } finally {
      if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
      store.close();
    }
    ctx.recorder.event('preserved-checks', { liaison: 'passed', landingDoors: 'passed', foreignDoor: 'refused', receiver: 'rejected' });
    return { ok: true };
  },
}];

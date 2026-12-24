import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { liveOrganMail, observeCoordinatorOrgan, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { requestScene } from '../../../kit/jud-loop-e4/scene-missing.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as handScenarios } from './GOAL-CLEAR-FU-49169-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-490293', title: 'CLEAR-FU-49169 scene supply and E4 resumption',
  async run(ctx) {
    const path = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49169-PROOF.test.ts';
    const head = '5b4331950b34e4edc2584011a58b9334926df49f';
    const storePath = join(ctx.universeRoot, 'mail.sqlite');
    const mail = openMsgStore(storePath);
    let messages;
    try {
      const db = new Database(storePath);
      try { db.run("INSERT OR REPLACE INTO sqlite_sequence(name, seq) VALUES ('msg_messages', 490292)"); } finally { db.close(); }
      requestScene(mail, 'REVIEW-LOOP', { cell: 'CLEAR-FU-49169', head, path });
      requestScene(mail, 'REVIEW-LOOP', { cell: 'CLEAR-FU-49169', head, path });
      messages = mail.list('TC');
    } finally { mail.close(); }
    const filed: { cell: string; owner: string; id: number | string; body: string }[] = [];
    const port = { ...liveOrganMail(storePath), fileGoal(cell: string, _title: string, owner: string, id: number | string, body: string) {
      filed.push({ cell, owner, id, body }); return cell;
    } };
    const stateRoot = join(ctx.universeRoot, 'organ');
    const tick = () => observeCoordinatorOrgan({ stateRoot, agentId: 'tc-super-agent', now: new Date('2026-12-23T00:00:00Z'), mail: port });
    const firstTick = await tick();
    const secondTick = await tick();
    const rows = readRx(prescriptionsPath(stateRoot, 'tc')).filter(row => row.id === 'tc:mail#490293');
    const store = openMsgStore(storePath);
    let unread: number; let replies: number;
    try { unread = store.listByRecipient('TC').length; replies = store.list('REVIEW-LOOP').filter(m => m.replyTo === 490293).length; }
    finally { store.close(); }
    const registered = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === 'GOAL-CLEAR-FU-49169-PROOF' && row.module === 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49169-PROOF.ts');
    const hand = await handScenarios[0]!.run(ctx);
    const result = await exercise(join(ctx.universeRoot, 'e4'), ctx.seed, { cell: 'CLEAR-FU-49169', head, path });
    ctx.recorder.event('mail.scene-supply', { registered, messages, firstTick: firstTick.mail, secondTick: secondTick.mail, filed, rows, unread, replies, hand, result });
    const ok = existsSync(resolve(path)) && registered && hand.ok
      && messages.length === 1 && messages[0]?.id === 490293
      && messages[0]?.body === '[scene-missing] CLEAR-FU-49169@5b4331950b34e4edc2584011a58b9334926df49f — supply and register src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49169-PROOF.test.ts as a hand cell. E4 resumes when the scene appears or the head changes.'
      && firstTick.mail?.read === 1 && firstTick.mail.routed?.['fleet-goal'] === 1
      && secondTick.mail?.read === 0 && filed.length === 1 && filed[0]?.cell === 'TC-MAIL-490293'
      && filed[0]?.owner === 'TC' && filed[0]?.id === 490293 && filed[0]?.body === messages[0]?.body
      && rows.length === 1 && rows[0]?.status === 'verified' && unread === 0 && replies === 1
      && result.first.runs === 1 && result.first.receipts === 1 && result.first.verdict === 'scene-missing'
      && result.first.supply === 1 && result.first.counted === 0 && result.first.signs === 0 && !result.first.breakerOpen
      && result.newHead === 'scene-missing' && result.supplied === 'door-failed' && result.supply === 2;
    return ok ? { ok: true } : { ok: false, reason: 'scene supply, mail intake or E4 resumption failed', diff: JSON.stringify({ registered, messages, firstTick: firstTick.mail, secondTick: secondTick.mail, filed, rows, unread, replies, hand, result }) };
  },
}];

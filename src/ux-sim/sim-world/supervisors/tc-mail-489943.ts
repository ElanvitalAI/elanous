import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { liveOrganMail, observeCoordinatorOrgan, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { join, resolve } from 'node:path';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { requestScene } from '../../../kit/jud-loop-e4/scene-missing.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-489943', title: 'Mail 489943 scene supply and E4 resumption',
  async run(ctx) {
    const path = 'src/ux-sim/sim-world/hands/GOAL-HQ-LEASE-ASK-OSLOCK-PROOF.sim.test.ts';
    const head = 'fd71f0069257127d019a2b1b72145de4787300f7';
    const storePath = join(ctx.universeRoot, 'scene-mail.sqlite');
    const mail = openMsgStore(storePath);
    let messages;
    try {
      // Pin the synthetic store's next ID to the original mail number, without inserting a fake message.
      const db = new Database(storePath);
      try { db.run("INSERT OR REPLACE INTO sqlite_sequence(name, seq) VALUES ('msg_messages', 489942)"); } finally { db.close(); }
      requestScene(mail, 'REVIEW-LOOP', { cell: 'HQ-LEASE-ASK-OSLOCK', head, path });
      requestScene(mail, 'REVIEW-LOOP', { cell: 'HQ-LEASE-ASK-OSLOCK', head, path });
      messages = mail.list('TC');
    } finally { mail.close(); }
    const filed: { cell: string; owner: string; id: number | string; body: string; claim: string }[] = [];
    const port = { ...liveOrganMail(storePath), fileGoal(cell: string, _title: string, owner: string, id: number | string, body: string, claim: string) {
      filed.push({ cell, owner, id, body, claim }); return cell;
    } };
    const stateRoot = join(ctx.universeRoot, 'organ');
    const tick = () => observeCoordinatorOrgan({ stateRoot, agentId: 'tc-super-agent', now: new Date(), mail: port });
    const firstTick = await tick();
    const secondTick = await tick();
    const rows = readRx(prescriptionsPath(stateRoot, 'tc')).filter(row => row.id === 'tc:mail#489943');
    const store = openMsgStore(storePath);
    let unread: number; let replies: number;
    try { unread = store.listByRecipient('TC').length; replies = store.list('REVIEW-LOOP').filter(m => m.replyTo === 489943).length; }
    finally { store.close(); }
    const registered = loadSimWorldPack('hands', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === 'GOAL-HQ-LEASE-ASK-OSLOCK-PROOF' && row.module === 'src/ux-sim/sim-world/hands/GOAL-HQ-LEASE-ASK-OSLOCK-PROOF.ts');
    const e4Root = join(ctx.universeRoot, 'e4');
    mkdirSync(join(e4Root, 'src/ux-sim/sim-world/hands'), { recursive: true });
    const result = await exercise(e4Root, ctx.seed, { cell: 'HQ-LEASE-ASK-OSLOCK', head, path });
    ctx.recorder.event('mail.scene-supply', { registered, messages: messages.length, firstTick: firstTick.mail, secondTick: secondTick.mail, filed, rows, unread, replies, result });
    const ok = existsSync(resolve(path)) && registered && messages.length === 1 && messages[0]?.id === 489943
      && firstTick.mail?.read === 1 && firstTick.mail.routed?.['fleet-goal'] === 1
      && secondTick.mail?.read === 0 && filed.length === 1 && filed[0]?.cell === 'TC-MAIL-489943'
      && filed[0]?.owner === 'TC' && filed[0]?.id === 489943 && filed[0]?.body === messages[0]?.body
      && filed[0]?.claim.includes('HQ-LEASE-ASK-OSLOCK@fd71f0069257127d019a2b1b72145de4787300f7')
      && rows.length === 1 && rows[0]?.status === 'verified' && unread === 0 && replies === 1
      && messages[0]?.body === '[scene-missing] HQ-LEASE-ASK-OSLOCK@fd71f0069257127d019a2b1b72145de4787300f7 — supply and register src/ux-sim/sim-world/hands/GOAL-HQ-LEASE-ASK-OSLOCK-PROOF.sim.test.ts as a hand cell. E4 resumes when the scene appears or the head changes.'
      && result.first.runs === 1 && result.first.receipts === 1 && result.first.verdict === 'scene-missing'
      && result.first.supply === 1 && result.first.counted === 0 && result.first.signs === 0 && !result.first.breakerOpen
      && result.newHead === 'scene-missing' && result.supplied === 'door-failed' && result.supply === 2;
    return ok ? { ok: true } : { ok: false, reason: 'scene supply or E4 resumption failed', diff: JSON.stringify({ registered, messages, result }) };
  },
}];

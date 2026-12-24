import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { liveOrganMail, observeCoordinatorOrgan, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { requestScene } from '../../../kit/jud-loop-e4/scene-missing.js';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as proof } from './GOAL-CLEAR-FU-49193-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-486828', title: 'CLEAR proof registration and E4 resume for mail 486828',
  async run(ctx) {
    const path = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.test.ts';
    const head = '86a0ba83de37af65f30f2a34ffc243d56bdbb6cc';
    const body = '[scene-missing] CLEAR-FU-49193@86a0ba83de37af65f30f2a34ffc243d56bdbb6cc — supply and register src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.test.ts as a hand cell. E4 resumes when the scene appears or the head changes.';
    if (!existsSync(resolve(import.meta.dir, 'GOAL-CLEAR-FU-49193-PROOF.test.ts')) || !simWorldScenes('supervisors')?.has('GOAL-CLEAR-FU-49193-PROOF') || sceneModule('supervisors', 'GOAL-CLEAR-FU-49193-PROOF') !== 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.ts')
      return { ok: false, reason: 'CLEAR proof test or registered scene missing', diff: 'Expected the CLEAR proof test and registered scene module to be present' };
    const proofResult = await proof[0]!.run(ctx);
    if (!proofResult.ok) return proofResult;
    const storePath = join(ctx.universeRoot, 'mail-486828.sqlite');
    const mail = openMsgStore(storePath);
    let messages;
    try {
      const db = new Database(storePath);
      try { db.run("INSERT OR REPLACE INTO sqlite_sequence(name, seq) VALUES ('msg_messages', 486827)"); } finally { db.close(); }
      requestScene(mail, 'REVIEW-LOOP', { cell: 'CLEAR-FU-49193', head, path });
      requestScene(mail, 'REVIEW-LOOP', { cell: 'CLEAR-FU-49193', head, path });
      messages = mail.list('TC');
    } finally { mail.close(); }
    if (messages.length !== 1 || messages[0]?.id !== 486828 || messages[0]?.body !== body)
      return { ok: false, reason: 'synthetic mail mismatch', diff: JSON.stringify(messages) };
    const filed: { cell: string; owner: string; id: number | string; body: string; claim: string }[] = [];
    const port = { ...liveOrganMail(storePath), fileGoal(cell: string, _title: string, owner: string, id: number | string, body: string, claim: string) {
      filed.push({ cell, owner, id, body, claim }); return cell;
    } };
    const stateRoot = join(ctx.universeRoot, 'organ');
    const tick = () => observeCoordinatorOrgan({ stateRoot, agentId: 'tc-super-agent', now: new Date(), mail: port });
    const first = await tick();
    const second = await tick();
    const rows = readRx(prescriptionsPath(stateRoot, 'tc')).filter(row => row.id === 'tc:mail#486828');
    const store = openMsgStore(storePath);
    let unread: number; let replies: number;
    try { unread = store.listByRecipient('TC').length; replies = store.list('REVIEW-LOOP').filter(m => m.replyTo === 486828).length; } finally { store.close(); }
    if (first.mail?.read !== 1 || first.mail.routed?.['fleet-goal'] !== 1 || second.mail?.read !== 0 || filed.length !== 1 || filed[0]?.cell !== 'TC-MAIL-486828' || filed[0]?.owner !== 'TC' || filed[0]?.id !== 486828 || filed[0]?.body !== body || !filed[0]?.claim.includes('CLEAR-FU-49193@86a0ba83de37af65f30f2a34ffc243d56bdbb6cc') || rows.length !== 1 || rows[0]?.status !== 'verified' || unread !== 0 || replies !== 1)
      return { ok: false, reason: 'synthetic mail not processed once', diff: JSON.stringify({ first: first.mail, second: second.mail, filed, rows, unread, replies }) };
    const e4 = await exercise(join(ctx.universeRoot, 'e4'), ctx.seed, { cell: 'CLEAR-FU-49193', head, path });
    if (e4.first.runs !== 1 || e4.first.receipts !== 1 || e4.first.verdict !== 'scene-missing' || e4.first.supply !== 1 || e4.first.counted !== 0 || e4.first.signs !== 0 || e4.first.breakerOpen || e4.newHead !== 'scene-missing' || e4.supplied !== 'door-failed' || e4.supply !== 2)
      return { ok: false, reason: 'E4 did not resume on head change or scene appearance', diff: JSON.stringify(e4) };
    ctx.recorder.event('tc-mail-486828', { mailId: messages[0]!.id, filed, e4 });
    return { ok: true };
  },
}];

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { mailAddressesOverrideFile } from '../../../kit/mail-door/addresses.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import { KIND_RUNNERS } from '../../../loop-agent/v3/kind-runners.js';
import { agentHome } from '../../../loop-agent/memory.js';
import type { SimWorldScenario } from '../types.js';

export async function gateDeskMailboxScene() {
  const stateRoot = mkdtempSync(join(tmpdir(), 'gate-desk-mailbox-'));
  const prior = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = stateRoot;
  try {
    // TC-ORG-REPARENT (#47064): replies reach TC only while its reader body is alive.
    const tcHome = agentHome(stateRoot, 'tc-super-agent');
    mkdirSync(tcHome, { recursive: true });
    writeFileSync(join(tcHome, 'last-tick.json'), JSON.stringify({ at: new Date().toISOString() }));
    const mail = openMsgStore(defaultMsgStorePath(stateRoot));
    try {
      const head = 'a'.repeat(40);
      const request = { from: 'TC', to: 'GATE-DESK', kind: 'request', body: 'pregate 요청', refs: ['pr:123', `head:${head}`] };
      const first = mail.post(request);
      const oldAddress = 'OLD-GATE-DESK';
      const duplicate = mail.post({ ...request, to: oldAddress });
      writeFileSync(mailAddressesOverrideFile(), `addresses:
  ${oldAddress}:
    answer: forward
    forward: GATE-DESK
    guide: Old desk address for this scene
`);
      mail.post({ ...request, kind: 'info' });
      mail.post({ ...request, to: 'ALL', kind: 'bulletin' });
      const scale = mail.post({ ...request, body: 'scale-up 요청', refs: [] });
      const tick = async () => {
        await KIND_RUNNERS['gate-desk.scale']!({ stateRoot });
        const unread = mail.list('GATE-DESK').map(m => m.id);
        if (mail.messageStatus(oldAddress, duplicate.id) !== 'acked') unread.push(duplicate.id);
        return {
          unread,
          jobs: liveDeskStore(stateRoot).list().map(j => j.params),
          replies: mail.list('TC').filter(m => m.from === 'GATE-DESK').map(m => m.replyTo),
        };
      };
      return { first: await tick(), second: await tick(), requestIds: [first.id, duplicate.id, scale.id], params: { pr: '123', head } };
    } finally { mail.close(); }
  } finally {
    if (prior === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = prior;
    rmSync(stateRoot, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-DESK-MAILBOX-READ',
  title: 'The gate desk reads and acknowledges requests over consecutive ticks',
  async run(ctx) {
    const result = await gateDeskMailboxScene();
    ctx.recorder.event('gate-desk.mailbox', result);
    const ok = [result.first, result.second].every(tick => tick.unread.length === 0
      && tick.jobs.length === 1 && tick.jobs[0]?.pr === result.params.pr && tick.jobs[0]?.head === result.params.head
      && JSON.stringify(tick.replies) === JSON.stringify(result.requestIds));
    return ok ? { ok: true } : { ok: false, reason: 'gate-desk-mailbox', diff: JSON.stringify(result) };
  },
}];

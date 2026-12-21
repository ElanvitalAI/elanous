import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { gatePost, storeGateDeps } from '../../../msg/post-gate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export async function runLandingOrder(root: string) {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  // Only the scheduler process is a fake. Keep the agent's argv checks and execution ledger.
  writeFileSync(join(bin, 'eln'), `#!/bin/sh
if [ "$*" = "self entrances --json" ]; then
  echo '{"entrances":[{"path":["loop"],"aliases":[],"options":[]},{"path":["loop","trigger"],"aliases":[],"options":[]},{"path":["loop","trigger","tick"],"aliases":[],"options":[{"flags":"--only <id>"},{"flags":"--json"}]}]}'
  exit 0
fi
printf '%s\\n' "$*" >> "$0.calls"
echo 'repair tick received'
`, { mode: 0o755 });
  const store = new MsgStore(join(root, 'msg', 'messages.db'));
  const path = process.env.PATH;
  try {
    const deps = storeGateDeps(store, join(root, 'diverted'));
    const order = (refs: string[]) => gatePost({ entrance: 'cli', envelope: {
      from: 'OP', to: 'TRAIN-MANAGER', kind: 'request', intent: 'request', needsAck: true, refs, body: 'Check the repair lane',
    } }, deps);
    for (const refs of [[], ['act:land-repair', 'act:judge-scene-request']]) {
      const bad = order(refs);
      if (bad.action !== 'refuse' || !bad.error.startsWith('no-act-door:') || !bad.error.includes('land-repair'))
        return simWorldFailure(JSON.stringify(bad), 'Reject missing or foreign doors and list land-repair');
    }
    const good = order(['act:land-repair']);
    if (good.action !== 'post') return simWorldFailure(JSON.stringify(good), 'Admit the landing repair order');
    const id = store.post(good.envelope).id;
    let voices = 0;
    process.env.PATH = bin;
    await liveOwnInboxPass('train-manager', {
      stateRoot: root, now: new Date(), fallback: { address: 'TRAIN-MANAGER', l0: 'TC' }, answerOnly: true,
      openStore: () => ({ store, close() {} }),
      voice: async () => { voices++; return { reply: 'Voice fallback', refs: [], folded: false }; },
    });
    const file = join(bin, 'eln.calls');
    const calls = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const replies = store.db.query("SELECT body, refs_json FROM msg_messages WHERE reply_to = ? AND sender = 'TRAIN-MANAGER'").values(id);
    const accepted = store.listReceipts({ messageId: id }).some(r => r.state === 'accepted' && r.reason === 'act:land-repair');
    if (voices || calls !== 'loop trigger tick --only landing-repair --json\n' || !accepted || replies.length !== 1 ||
        !String(replies[0]?.[0]).includes('repair tick received') || !JSON.parse(String(replies[0]?.[1])).includes('door:landing:land-repair'))
      return simWorldFailure(JSON.stringify({ voices, calls, replies, accepted }), 'One repair tick and a door receipt without voice fallback');
    return { ok: true } as const;
  } finally {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
    store.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-MANAGER-NO-ACT-DOORS',
  title: 'Landing orders reach TRAIN-MANAGER through owned action doors',
  async run(ctx) {
    const result = await runLandingOrder(ctx.universeRoot);
    ctx.recorder.event('landing-order', { ok: result.ok });
    return result;
  },
}];

// HQ-VIEW-NOT-HERE — 12-22 828a: a body asked for its mail and the open decisions, and was told there were none (rc 0). The ledgers
// are at HQ, which that host cannot read. Real: `msg list`, the check the four commands share, the lease fence. Replaced: the lease store, the host name.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ledgerNotHere, type LedgerNotHere } from '../../../hq/ledger-read-view.js';
import { registerMsgListCommand } from '../../../cli/msg-list-cli.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { Command } from 'commander';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const SCENES = ['worker', 'worker-with-mail', 'hq', 'own-machine', 'freeze'] as const;
export type Scene = typeof SCENES[number];

export async function viewScene(scene: Scene) {
  const root = mkdtempSync(join(tmpdir(), 'hq-view-'));
  try {
    const me = scene === 'hq' || scene === 'freeze' ? 'sim-hq' : 'sim-worker', now = 1_000;
    if (scene.startsWith('worker')) { mkdirSync(join(root, 'secrets-lease', 'meta'), { recursive: true }); writeFileSync(join(root, 'secrets-lease', 'meta', 'relay.json'), '{}'); }
    if (scene === 'freeze') { mkdirSync(join(root, 'hq'), { recursive: true }); writeFileSync(join(root, 'hq', 'WRITE-FREEZE'), ''); }
    const store = { read: () => { if (me === 'sim-worker') throw new Error('no route'); return { now, raw: JSON.stringify({ holder: 'sim-hq', generation: 3, renewedAt: now, ttlSeconds: 900 }) }; }, cas: () => false };
    const hq = { config: { hostName: me, arbiter: 'local' }, store, localPath: join(root, 'hq', 'local.json'), hostPath: join(root, 'host'), now: () => now, ssh: () => ({ status: 255, stdout: '', stderr: '' }), log: () => {} };
    const view = (): LedgerNotHere | null => ledgerNotHere('msg list', { root, isolated: false, hq: hq as never });
    const path = join(root, 'messages.db');
    if (scene === 'worker-with-mail') { const s = new MsgStore(path); s.post({ from: 'OP', to: 'TC', body: 'local note' } as never); s.close(); }
    const list = (json: boolean) => {
      const out: string[] = [], err: string[] = []; let rc = 0;
      const program = new Command();
      registerMsgListCommand(program.command('msg'), { openStore: () => new MsgStore(path), cacheReads: false, notHere: view, setExitCode: c => { rc = c; },
        out: { log: (s: string) => { out.push(s); }, error: (s: string) => { err.push(s); } } });
      program.parse(['msg', 'list', '--to', 'TC', ...(json ? ['--json'] : [])], { from: 'user' });
      return { rc, out: out.join('\n'), err: err.join('\n') };
    };
    return { text: list(false), json: list(true) };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export async function redOf(scene: Scene): Promise<string | null> {
  const r = await viewScene(scene);
  const j = JSON.parse(r.json.out) as LedgerNotHere | unknown[];
  const ok = scene === 'worker'
    ? r.text.rc === 4 && r.json.rc === 4 && /not visible from this host/u.test(r.text.err) && !r.text.out.includes('No messages') && !Array.isArray(j) && j.visible === false && j.code === 'hq-ledger-not-here'
    : r.text.rc === 0 && r.json.rc === 0 && Array.isArray(j) && (scene === 'worker-with-mail' ? j.length === 1 : j.length === 0 && r.text.out.startsWith('No messages.'));
  return ok ? null : JSON.stringify(r);
}

export const simWorldScenarios: readonly SimWorldScenario[] = SCENES.map(scene => ({
  id: `GOAL-HQ-VIEW-NOT-HERE-PROOF${scene === 'worker' ? '' : `-${scene.toUpperCase()}`}`,
  title: `An empty answer says whether this host can see the ledger: ${scene}`,
  async run() { const red = await redOf(scene); return red ? simWorldFailure(red) : { ok: true }; },
}));

import { tabFacts } from '../host-readiness/hand-tab.js';
import { replaceTab } from './tab-recovery.js';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { handBlockReport } from '../../msg/post-gate.js';
import { defaultMsgStorePath, openMsgStoreReadOnly, type MsgStore } from '../../msg/msg-store.js';
import { fedStatePath, recordFact } from '../../fed-state/ledger.js';
import { federation, federationDo } from '../../els/federation-client.js';
import { DEFAULT_HQ_REPO_SEGMENTS } from '../resource-facts/defaults.js';
import { liveHandReleaseDeps } from '../hand-release/live.js';
import { loadHandReleasePolicy } from '../hand-release/index.js';
import { HAND_POOL_SOURCE } from '../hand-pool-scale/index.js';
import { releaseStalledCell } from './zombie-live.js';
import type { ReapDoors } from './hand-reap.js';

export function reapMail(store: MsgStore, since: string) {
  const mail: ReapDoors['mail'] = [];
  const rows = store.db.query(`SELECT id FROM msg_messages m WHERE created_at >= ? AND
    ((recipient='RUN-DOCTOR' AND sender IN ('OP','COS') AND body LIKE '%HAND-%')
    OR (body LIKE '[SEAT-ASSIGN]%' AND NOT EXISTS (SELECT 1 FROM msg_messages r WHERE r.reply_to=m.id AND r.sender=m.recipient)
      AND NOT EXISTS (SELECT 1 FROM msg_message_acks a WHERE a.message_id=m.id AND a.recipient=m.recipient))) ORDER BY id`).all(since) as { id: number }[];
  for (const { id } of rows) {
    const m = store.getMessage(id)!;
    const at = Date.parse(m.createdAt);
    if (m.to === 'RUN-DOCTOR') {
      if (!m.refs?.includes('act:stuck-hand-reap') && !handBlockReport(m.body)) continue;
      for (const seat of m.body.match(/\bHAND-[A-Z0-9-]+\b/g) ?? []) mail.push({ seat, at, request: id, body: m.body });
    } else {
      const cell = m.refs?.find(r => r.startsWith('cell:'))?.slice('cell:'.length);
      if (cell && m.deadlineAt) mail.push({ seat: m.to, cell, at, deadline: Date.parse(m.deadlineAt) });
    }
  }
  return mail;
}

export function liveReap(root: string, since: string, text: string, post: ReapDoors['post']): ReapDoors {
  const store = openMsgStoreReadOnly(defaultMsgStorePath());
  const mail = (() => { try { return reapMail(store, since); } finally { store.close(); } })();
  return {
    tabs: tabFacts(root, new Date(since)), replaceTab: f => replaceTab(root, f),
    hub: join(homedir(), ...DEFAULT_HQ_REPO_SEGMENTS), mail, post, clock: Date.now,
    paths(v) {
      if (!v.local) throw Error('Remote hand checkout unavailable');
      const deps = liveHandReleaseDeps(loadHandReleasePolicy());
      return deps.worktrees(deps.seatDir(v.seat)).map(w => w.path);
    },
    committed(v, since) {
      return !!v.local && this.paths(v).some(cwd => Number(execFileSync('git', ['log', '-1', '--format=%ct'], { cwd, encoding: 'utf8' })) * 1000 > since);
    },
    async nudge(v) {
      const r = await federationDo(v.address, text, 'RUN-DOCTOR');
      if (!r.ok) throw Error(r.line);
    },
    release(seat, cell) {
      const r = releaseStalledCell(seat, cell, new Date(), true);
      if (!r.ok) throw Error(r.line);
    },
    async spawn() {
      const { liveHandPoolDoors } = await import('../hand-pool-scale/live.js');
      const pool = await liveHandPoolDoors({ ledger: fedStatePath(root) });
      const { units, note } = await pool.open(1, new Date());
      const unit = units[0];
      if (!unit?.host || !unit.id) throw Error(note || 'Replacement refused');
      if (!pool.record({ ts: new Date().toISOString(), type: 'hand', source: HAND_POOL_SOURCE, state: 'opened', seat: unit.host, ref: unit.id, provider: unit.provider }))
        throw Error('Missing replacement receipt');
    },
    async close(v) {
      const r = await federation().close(v.address, 'RUN-DOCTOR');
      if (r.exitCode) throw Error(r.message);
      if (!recordFact({ type: 'hand', seat: v.seat, source: HAND_POOL_SOURCE, state: 'closed', ref: v.address, result: 'respawn' }, fedStatePath(root)))
        throw Error('Hand pool receipt failed');
    },
  };
}

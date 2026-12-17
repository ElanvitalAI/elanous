// TC-MAIL-MACHINE-SENDERS-FROM-REGISTRY — machine senders are derived from the liaison-map loop actors (no literal list of five).
// Real code path: the shipped TC organ ticks over a real MsgStore in ctx.universeRoot (fake devices: a release ledger with no cells,
// a fake cell door). Done-when: machine mail from DSP and BRD → 0 TC-MAIL cells · 1 machine-lane row per lane. Edge: a DSP *request*
// is a real ask and still files exactly one cell. Every expectation is an independent literal.
import { Database } from 'bun:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveOrganMail, observeCoordinatorOrgan, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { loadOrgans, type OrganSpec } from '../../../kit/elan-organ/spec.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

type Post = Parameters<ReturnType<typeof openMsgStore>['post']>[0];

async function tick(root: string, mails: readonly Post[]): Promise<{ goals: number; lanes: unknown; laneRows: Array<{ lane?: string }> }> {
  mkdirSync(join(root, 'release'), { recursive: true });
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
    CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));
    CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);`);
  db.close();
  const storePath = join(root, 'msg.db');
  const st = openMsgStore(storePath);
  try { for (const m of mails) st.post(m); } finally { st.close(); }
  let goals = 0;
  const port = { ...liveOrganMail(storePath), fileGoal: (id: string) => { goals++; return id; }, reply: () => {} };
  const organs: OrganSpec[] = loadOrgans().flatMap(o => (o.spec ? [o.spec] : []));
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date(), organs, mail: port });
  let laneRows: Array<{ lane?: string }> = [];
  try {
    laneRows = readFileSync(join(prescriptionsPath(root, 'tc'), '..', 'machine-lane.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as { lane?: string });
  } catch { /* no lane file = no machine event */ }
  return { goals, lanes: o.mail?.lanes, laneRows };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-MACHINE-SENDERS-FROM-REGISTRY',
  title: 'Machine mail from loop actors DSP and BRD files no TC-MAIL cell and one machine-lane row',
  async run(ctx) {
    const info = (from: string, body: string): Post => ({ from, to: 'TC', kind: 'info', intent: 'info', body } as Post);
    const machine = await tick(join(ctx.universeRoot, 'machine'), [
      info('DSP', '[DSP (배정자) → TC] HAND-01 mail#41 배정 알림'),
      info('BRD', '[BRD] ready 칸 공급 현황'),
    ]);
    ctx.recorder.event('mail.machine-senders', { machine });
    const lanes = machine.laneRows.map(r => r.lane).sort();
    if (machine.goals !== 0 || JSON.stringify(machine.lanes) !== JSON.stringify({ DSP: 1, BRD: 1 }) || JSON.stringify(lanes) !== JSON.stringify(['BRD', 'DSP'])) {
      return { ok: false, reason: 'machine-mail-filed-or-lane-missing', diff: JSON.stringify(machine) };
    }
    const request = await tick(join(ctx.universeRoot, 'request'), [
      { from: 'DSP', to: 'TC', kind: 'request', intent: 'request', body: 're_success_ratio 0.34 원인 조사 요청' } as Post,
    ]);
    ctx.recorder.event('mail.machine-senders-request', { request });
    if (request.goals !== 1 || request.laneRows.length !== 0) {
      return { ok: false, reason: 'loop-actor-request-not-filed', diff: JSON.stringify(request) };
    }
    return { ok: true };
  },
}];

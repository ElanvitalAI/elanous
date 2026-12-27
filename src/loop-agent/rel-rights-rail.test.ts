import { afterAll, describe, expect, test } from 'bun:test';
import { oldFormText } from '../graph-v2/graph-document.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadRights } from '../kit/agent-rights/index.js';
import { agentRightsFor, type ProfileLedgerRow, type ProfilePorts } from '../kit/agent-rights/profile.js';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import { MsgStore } from '../msg/msg-store.js';
import { loadCard } from './card.js';
import { fileAgentMemory } from './memory.js';
import { answerOwnInbox } from './own-inbox.js';
import { voiceAgent, type AgentBody, type AgentPorts, type VoiceLlm } from './runtime.js';

const REPO = resolve(import.meta.dir, '../..');
const root = mkdtempSync(join(tmpdir(), 'rel-rights-rail-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const NOW = new Date('2026-12-01T05:30:00.000Z');
let seq = 0;

function makePorts(guardOver = false) {
  const execs: string[] = [];
  const rows: ProfileLedgerRow[] = [];
  const ports: ProfilePorts = {
    exec: (argv) => {
      execs.push(argv.join(' '));
      return { rc: 0, out: 'ok' };
    },
    hosts: () => ['node-a', 'node-b'],
    backup: () => '/state/bk/x',
    writeFile: () => {},
    realPath: p => p,
    ledger: row => {
      rows.push(row);
    },
    guard: () => guardOver,
    now: () => NOW,
  };
  return { ports, execs, rows };
}

const llmWith = (actions: unknown[], reply = '완료.'): VoiceLlm => ({
  async complete() {
    return { model: 'fake', text: JSON.stringify({ reply, actions }) };
  },
});

const emptyBody: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} };

async function mailTurn(from: string, text: string, actions: unknown[], opts: { guardOver?: boolean } = {}) {
  const dir = join(root, `u${++seq}`);
  const store = new MsgStore(join(dir, 'msg', 'messages.db'));
  const card = loadCard('release-rocket');
  const memory = fileAgentMemory(dir, card.id, card.supervisor);
  const posts: Array<{ key: string; to: string; body: string; kind: string }> = [];
  const pp = makePorts(opts.guardOver);
  const ports: AgentPorts = {
    memory,
    beat: () => {},
    llm: llmWith(actions),
    profile: pp.ports,
    post(key, to, b, kind = 'request') {
      if (posts.some(p => p.key === key)) return null;
      posts.push({ key, to, body: b, kind });
      return 900 + posts.length;
    },
  };
  const id = store.post({ from, to: card.address, kind: 'request', intent: 'request', body: text }).id;
  const rep = await answerOwnInbox({
    address: card.address,
    store,
    l0: card.supervisor,
    now: NOW,
    voice: async (m) => {
      const r = await voiceAgent({ card, body: emptyBody, ports, now: NOW, situation: '', primer: '' }, m);
      return { reply: r.reply, refs: r.refs, folded: r.folded, escalated: r.escalated };
    },
  });
  const reply = store.db.query('SELECT body FROM msg_messages WHERE reply_to = ?').get(id) as { body: string } | null;
  store.close?.();
  return { rep, reply: reply?.body ?? '', posts, ...pp };
}

describe('REL-RIGHTS-RAIL — release-rocket rights table + graphs/ops/rail.yaml', () => {
  test('graphs/policies/release-rocket-rights.yaml#rights and graphs/ops/rail.yaml load cleanly', () => {
    const tbl = loadRights('graphs/policies/release-rocket-rights.yaml#rights', REPO);
    expect(tbl.agent).toBe('RELEASE-ROCKET');
    expect(tbl.actions.map(a => a.id)).toEqual(['rail-now', 'update-seat', 'els-restart', 'rail-ledger']);
    expect(tbl.deny.map(d => d.id)).toEqual(['release-publish', 'merge', 'money']);

    const eff = agentRightsFor('release-rocket', REPO);
    expect(eff).not.toBeNull();
    expect(eff!.tables.some(t => t.agent === 'RELEASE-ROCKET')).toBe(true);

    const railGraphYaml = oldFormText(readFileSync(join(REPO, 'graphs/ops/rail.yaml'), 'utf8'), join(REPO, 'graphs/ops/rail.yaml'));
    const parsed = parseGraphTemplateYaml(railGraphYaml, 'graphs/ops/rail.yaml');
    expect(parsed.errors).toEqual([]);
    expect(parsed.template?.graphId).toBe('rail');
    expect(parsed.template?.entryNode).toBe('lock');
    const opsRecipes = parseYaml(readFileSync(join(REPO, 'graphs/ops/recipes.yaml'), 'utf8')) as Record<string, unknown>;
    expect(opsRecipes['ops-step']).toBeDefined();
  });

  test('P0 on-demand rail request mail executes rail-now once, logs rc=0, raises 0 OP cards', async () => {
    const t = await mailTurn('DSP', '[P0] 수시 레일 요청: 긴급 P0 수리 착지 반영', [
      { cmd: 'rail-now', reason: 'P0 수리 착지 수시 레일' },
    ]);
    expect(t.rep.answered).toBe(1);
    expect(t.execs).toEqual(['eln graph run graphs/ops/rail.yaml']);
    expect(t.rows.map(r => `${r.agent}|${r.unit}|${r.rc}`)).toEqual(['RELEASE-ROCKET|table:rail-now|0']);
    expect(t.posts).toEqual([]);
  });

  test('update-seat, els-restart (turn boundary), and rail-ledger all execute with rc=0 and 0 OP cards', async () => {
    const t = await mailTurn('TC', 'HAND-03 자리 업데이트 + 턴 경계 els 재기동 + 레일 원장 확인', [
      { cmd: 'update-seat', seat: 'HAND-03', reason: '레일 반영' },
      { cmd: 'els-restart', reason: '턴 경계 재기동' },
      { cmd: 'rail-ledger' },
    ]);
    expect(t.rep.answered).toBe(1);
    expect(t.execs).toEqual([
      'eln update seat HAND-03',
      'eln els restart --turn-boundary',
      'eln rail status --json',
    ]);
    expect(t.rows.every(r => r.rc === 0)).toBe(true);
    expect(t.posts).toEqual([]);
  });

  test('denied actions (release-publish, merge, money) execute 0 commands and escalate one OP card', async () => {
    const t = await mailTurn(
      'HAND-03',
      '판 발행하고 PR 머지하고 유료 VM 켜 주세요',
      [
        { cmd: 'release-publish' },
        { cmd: 'merge' },
        { cmd: 'money' },
      ],
      { guardOver: true },
    );
    expect(t.execs).toEqual([]);
    expect(t.rows).toEqual([]);
    expect(t.posts.map(p => `${p.to}:${p.kind}`)).toEqual(['OP:request']);
    expect(t.reply).toContain('release-publish');
    expect(t.reply).toContain('merge');
    expect(t.reply).toContain('money');
  });
});

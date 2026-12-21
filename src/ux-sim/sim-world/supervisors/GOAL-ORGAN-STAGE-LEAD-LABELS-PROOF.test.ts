// Synthetic mail and case events through the real store, loop commands and screen.
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadLiaisonMap, rnrCard } from '../../../kit/liaison/index.js';
import { findAgent, ownerLabels, readAgents } from '../../../kit/supervisor-index/owners.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { collectLoopView, loadLoopViewPolicy, storeMailPort } from '../../../loop-agent/v3/loop-view.js';
import { canonicalMessageAddress, MsgStore } from '../../../msg/msg-store.js';
import { renderLoopAgentView } from '../../../tui/widgets/scenes/loop-agent-view.js';

const repo = resolve(import.meta.dir, '../../../..');
const stages = [
  ['GATE-DESK', '게이트', 'GATE'],
  ['REVIEW-LOOP', '리뷰', 'REVIEW'],
  ['TRAIN-MANAGER', '착지', 'LAND'],
] as const;

// Run the registered CLI in a child so its instance stamp and stdout stay isolated.
function agent(root: string, ...args: string[]): string {
  return execFileSync(process.execPath, ['-e', `
    import { Command } from 'commander';
    import { registerAgentCommands } from './src/loop-agent/cli.ts';
    const loop = new Command();
    registerAgentCommands(loop);
    await loop.parseAsync(['agent', ...${JSON.stringify(args)}], { from: 'user' });
  `], { cwd: repo, encoding: 'utf8', env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'test' } });
}

test('C1/E1 · list, status, TUI and KPI reports show stage titles for live IDs', () => {
  const root = mkdtempSync(join(tmpdir(), 'stage-view-'));
  try {
    const list = agent(root, 'list');
    const owners = ownerLabels(readAgents(repo));
    const map = loadLiaisonMap()!;
    for (const [address, , en] of stages) {
      const id = address.toLowerCase();
      const title = en; // LEAD-NAMES-CANONICAL: English, no «-LEAD» (대표 12-21 08:3x)
      expect(list).toContain(`${id}\t${title}\t`);
      expect(owners(id)).toBe(title);
      expect(rnrCard(map, address)![0]).toContain(title);
      expect(rnrCard(map)!.join('\n')).toContain(title);
    }
    expect(owners('other')).toBe('other');
    const id = 'judge-butler';
    const event = { at: new Date().toISOString(), kind: 'probe', subject: 'stage-check', why: 'sim', decidedBy: 'JUDGE-BUTLER', supervisedBy: 'TC' };
    fileAgentMemory(root, id, 'TC').appendCase(event);
    const status = agent(root, id, 'status');
    expect(status).toContain('REVIEW');
    expect(status).toContain(event.subject);
    expect(JSON.parse(agent(root, id, 'status', '--json'))).toMatchObject({ id, recent: [event] });
    expect(JSON.parse(readFileSync(join(root, 'loop-agents', id, 'cases.jsonl'), 'utf8'))).toEqual(event);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('C2/E2 · mail, loop targets and policy owners retain their original identities', () => {
  const root = mkdtempSync(join(tmpdir(), 'stage-mail-'));
  const store = new MsgStore(join(root, 'msg', 'messages.db'));
  try {
    const agents = readAgents(repo);
    const map = loadLiaisonMap()!;
    const owners = [...map.kpiTree.stages.map(s => s.owner), ...map.events.map(e => e.owner),
      ...[...map.rnr.domains.values()].flatMap(d => d.A)];
    for (const [address, , en] of stages) {
      const id = address.toLowerCase();
      const title = `${en}-LEAD`;
      expect(owners).toContain(address);
      expect(owners).not.toContain(title);
      expect(findAgent(agents, address)?.id).toBe(id);
      expect(findAgent(agents, title)).toBeUndefined();
      expect(canonicalMessageAddress(address)).toBe(address);
      expect(canonicalMessageAddress(title)).toBe(address); // #48597: a «…-LEAD» alias resolves to the main address
      expect(canonicalMessageAddress('loop:' + title.toLowerCase())).toBe(address);
      const body = 'probe ' + id;
      const row = store.post({ from: 'TC', to: address, kind: 'question', body });
      expect(store.list(address)).toContainEqual(expect.objectContaining({ id: row.id, to: address, from: 'TC', body }));
      const snapshot = collectLoopView({ cardsRoot: join(repo, 'graphs/loop-agents'), stateRoot: root,
        target: address, policy: loadLoopViewPolicy(), now: new Date(), mail: storeMailPort(store) });
      expect(snapshot.address).toBe(address);
      expect(snapshot.unread?.rows.some(m => m.id === row.id)).toBe(true);
      expect(renderLoopAgentView(snapshot, 120, 24)[0]).toContain(`${en} LEAD · `); // 대표 12-21: the lead and its role stay visible
    }
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
}, 30000);

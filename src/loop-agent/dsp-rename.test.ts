// DSP-RENAME (대표 12-01 10:5x «HAND-STEWARD 도 바로 처분») — the assigner's id is `dsp` everywhere: one package, one ticker, one state
// home, and the old name only as a mail-door alias that old rows read through. Expected values are literals (rule 11).
import { readGraphFile } from '../graph-v2/graph-document.js';
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { currentAddressOf, mailAddressBookFrom, oldAddressesOf, withOldAddresses } from '../kit/mail-door/addresses.js';
import { canonicalMessageAddress } from '../msg/msg-store.js';
import { listLiveTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger } from '../loops/trigger-registry.js';
import { agentHome, fileAgentMemory, migrateRenamedAgentHome, type HomeMigration } from './memory.js';

const REPO = join(import.meta.dir, '../..');
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) { try { chmodSync(join(d, 'loop-agents'), 0o755); } catch { /* none */ } rmSync(d, { recursive: true, force: true }); } });
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'dsp-rename-')); dirs.push(d); return d; };

/** An old home as the live one looked on 12-01 (state · knowhow with the old item prefix · a journal dir). */
function oldHome(root: string): string {
  const h = join(root, 'loop-agents', 'hand-steward');
  mkdirSync(join(h, 'knowhow'), { recursive: true }); mkdirSync(join(h, 'journal'), { recursive: true });
  writeFileSync(join(h, 'state.json'), JSON.stringify({ lastTickAt: '2026-12-01T01:40:00.000Z', ticks: 4321 }));
  writeFileSync(join(h, 'knowhow', 'learned.md'), '## K-HAND-STEWARD-005 힌트가 안 잡히면 대신 잡는다 (2026-11-30)\n- 상황: 힌트 10분 무응답.\n- 처방(힐링): claim-for.\n- 종류: playbook\n- 검증: 2026-11-30 참 (x)\n- 출처: ASSIGN-ACTIVE · 상태: active\n');
  writeFileSync(join(h, 'journal', '2026-12-01.jsonl'), '{"at":"2026-12-01T01:40:00.000Z"}\n');
  return h;
}

describe('one package · one ticker', () => {
  test('the package, the shim, the recipe and the plugin are all `dsp` — no hand-steward file is left', () => {
    expect(existsSync(join(REPO, 'graphs/loop-agents/dsp/agent.yaml'))).toBe(true);
    expect(existsSync(join(REPO, 'graphs/loop-agents/hand-steward'))).toBe(false);
    expect(existsSync(join(REPO, 'graphs/triggers/hand-steward-agent.yaml'))).toBe(false);
    expect(existsSync(join(REPO, 'plugins/hand-steward'))).toBe(false);
    const a = parse(readFileSync(join(REPO, 'graphs/loop-agents/dsp/agent.yaml'), 'utf8')) as { identity: { id: string; address: string; voices?: unknown }; wake: { registered_as: string }; space: string; card: { name: string } };
    // RNR-LEDGER-SYNC-TC-SPACE: the space is derived from liaison-map (up → TC's space) · agent.yaml carries no `space` row
    expect([a.identity.id, a.identity.address, a.wake.registered_as, a.card.name]).toEqual(['dsp', 'DSP', 'dsp-agent', 'DSP (배정자)']);
    expect(a.space).toBeUndefined();
    expect(a.identity.voices).toBeUndefined();
    const recipes = parse(readFileSync(join(REPO, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command: string }>;
    expect(recipes['hand-steward-agent-tick']).toBeUndefined();
    expect(recipes['dsp-agent-tick']!.command).toContain('loop agent dsp tick');
    const plugin = JSON.parse(readFileSync(join(REPO, 'plugins/dsp/plugin.json'), 'utf8')) as { id: string; extensions: { 'ai.elanous': { loopAgents: Array<{ id: string; agent: string; trigger: string }> } } };
    expect([plugin.id, ...plugin.extensions['ai.elanous'].loopAgents.map(l => `${l.id}|${l.agent}|${l.trigger}`)])
      .toEqual(['dsp', 'dsp|../../graphs/loop-agents/dsp/agent.yaml|../../graphs/triggers/dsp-agent.yaml']);
    // exactly one shim in the tree ticks this body
    const shims = readdirSync(join(REPO, 'graphs/triggers')).filter(f => f.endsWith('.yaml') && f !== 'recipes.yaml')
      .filter(f => { const j = readGraphFile(join(REPO, 'graphs/triggers', f)) as { loop?: { from_agent?: string } } | null; return j?.loop?.from_agent === 'dsp' || j?.loop?.from_agent === 'hand-steward'; });
    expect(shims).toEqual(['dsp-agent.yaml']);
  });

  test('a registry that still runs hand-steward-agent: registering dsp-agent retires it in the same transaction — the body ticks once, also after a second rail register', () => {
    const root = tmp();
    const db = openTriggerRegistry(root);
    try {
      const dsp = readTriggerDecl('graphs/triggers/dsp-agent.yaml', REPO);
      expect(dsp.graphId).toBe('dsp-agent');
      expect(dsp.absorbs).toEqual(['hand-steward-agent']);
      expect(dsp.goal.path).toBe('{stateRoot}/loop-agents/dsp/last-tick.json');
      // the live row before this change (same wake · the old goal file)
      const { absorbs: _drop, ...rest } = dsp;
      registerTrigger(db, { ...rest, graphId: 'hand-steward-agent', file: 'graphs/triggers/hand-steward-agent.yaml', goal: { kind: 'file-mtime', path: '{stateRoot}/loop-agents/hand-steward/last-tick.json' } }, { now: new Date('2026-12-01T01:00:00Z') });
      expect(listLiveTriggers(db).map(r => r.graphId)).toEqual(['hand-steward-agent']);
      const r = registerTrigger(db, dsp, { now: new Date('2026-12-01T02:00:00Z') });
      expect([r.created, r.retired]).toEqual([true, ['hand-steward-agent']]);
      expect(listLiveTriggers(db).map(r2 => r2.graphId)).toEqual(['dsp-agent']);
      // rail registers again (`eln loop trigger register --update`): nothing comes back, nothing doubles
      const again = registerTrigger(db, dsp, { now: new Date('2026-12-01T04:00:00Z'), update: true });
      expect([again.created, again.updated, again.retired]).toEqual([false, false, []]);
      expect(listLiveTriggers(db).map(r2 => r2.graphId)).toEqual(['dsp-agent']);
    } finally { db.close(); }
  });
});

describe('the state home moves once', () => {
  test('first memory open moves hand-steward → dsp (state · journal · knowhow ids K-DSP-)', () => {
    const root = tmp(); oldHome(root);
    expect(agentHome(root, 'dsp')).toBe(join(root, 'loop-agents', 'hand-steward')); // before the move: the old home is read
    const mem = fileAgentMemory(root, 'dsp', 'OP');
    expect(existsSync(join(root, 'loop-agents', 'hand-steward'))).toBe(false);
    expect(mem.root).toBe(join(root, 'loop-agents', 'dsp'));
    expect(mem.readState().ticks).toBe(4321);
    expect(readdirSync(join(root, 'loop-agents', 'dsp', 'journal'))).toEqual(['2026-12-01.jsonl']);
    expect(readFileSync(join(root, 'loop-agents', 'dsp', 'knowhow', 'learned.md'), 'utf8').split('\n')[0]).toBe('## K-DSP-005 힌트가 안 잡히면 대신 잡는다 (2026-11-30)');
    expect(mem.knowhow().items.length).toBe(1);
    // a second open (and a second process) finds nothing to move
    expect(migrateRenamedAgentHome(root, 'dsp')).toEqual([]);
  });

  test('both homes present: the new one wins, the old one is left untouched (history)', () => {
    const root = tmp(); oldHome(root);
    mkdirSync(join(root, 'loop-agents', 'dsp'), { recursive: true });
    writeFileSync(join(root, 'loop-agents', 'dsp', 'state.json'), JSON.stringify({ ticks: 7 }));
    const logged: string[] = [];
    const r = migrateRenamedAgentHome(root, 'dsp', (e) => logged.push(e));
    expect(r.map((m: HomeMigration) => m.outcome)).toEqual(['both-kept']);
    expect(logged).toEqual(['home-both-kept']);
    expect(fileAgentMemory(root, 'dsp', 'OP').readState().ticks).toBe(7);
    expect(JSON.parse(readFileSync(join(root, 'loop-agents', 'hand-steward', 'state.json'), 'utf8')).ticks).toBe(4321);
  });

  test('the move fails (read-only parent): outcome failed · the old home keeps being read and written · retried on the next open', () => {
    if (process.getuid?.() === 0) return; // root ignores the mode bits
    const root = tmp(); oldHome(root);
    chmodSync(join(root, 'loop-agents'), 0o555);
    const logged: string[] = [];
    const r = migrateRenamedAgentHome(root, 'dsp', (e) => logged.push(e));
    expect([r.map(m => m.outcome), logged]).toEqual([['failed'], ['home-move-failed']]);
    const mem = fileAgentMemory(root, 'dsp', 'OP');
    expect(mem.root).toBe(join(root, 'loop-agents', 'hand-steward'));
    expect(mem.readState().ticks).toBe(4321);
    const s = mem.readState(); s.ticks = 4322; mem.writeState(s);
    expect(JSON.parse(readFileSync(join(root, 'loop-agents', 'hand-steward', 'state.json'), 'utf8')).ticks).toBe(4322);
    chmodSync(join(root, 'loop-agents'), 0o755);
    expect(fileAgentMemory(root, 'dsp', 'OP').readState().ticks).toBe(4322); // the retry moved it
    expect(existsSync(join(root, 'loop-agents', 'hand-steward'))).toBe(false);
  });

  test('a fresh install (no old home) starts at dsp', () => {
    const root = tmp();
    expect(agentHome(root, 'dsp')).toBe(join(root, 'loop-agents', 'dsp'));
    expect(migrateRenamedAgentHome(root, 'dsp')).toEqual([]);
  });
});

describe('the old name lives only in the mail-door alias table', () => {
  const book = mailAddressBookFrom({ addresses: { 'HAND-STEWARD': { forward: 'DSP' }, 'STEWARD-MAIL': { forward: 'COS' }, RES: { answer: 'none', guide: 'g' } } });
  test('old addresses of DSP · the current address of HAND-STEWARD · a steward list widened by the table', () => {
    expect(oldAddressesOf('DSP', book)).toEqual(['HAND-STEWARD']);
    expect(oldAddressesOf('dsp', book)).toEqual(['HAND-STEWARD']);
    expect(oldAddressesOf('RES', book)).toEqual([]);
    expect(currentAddressOf('hand-steward', book)).toBe('DSP');
    expect(currentAddressOf('RES', book)).toBe('RES');
    expect(withOldAddresses(['DSP', 'COS'], book)).toEqual(['DSP', 'COS', 'HAND-STEWARD', 'STEWARD-MAIL']);
  });
  test('the shipped table: HAND-STEWARD → DSP · `loop:dsp` and an old script\'s `loop:hand-steward` both reach DSP', () => {
    expect(currentAddressOf('HAND-STEWARD')).toBe('DSP');
    expect(canonicalMessageAddress('loop:dsp')).toBe('DSP');
    expect(canonicalMessageAddress('loop:hand-steward')).toBe('DSP');
  });
  test('no shipped agent.yaml, trigger or policy names HAND-STEWARD (the alias table is the one place)', () => {
    const hits: string[] = [];
    const walk = (dir: string): void => {
      for (const n of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, n.name);
        if (n.isDirectory()) walk(p);
        else if (/\.ya?ml$/u.test(n.name) && readFileSync(p, 'utf8').includes('HAND-STEWARD')) hits.push(p.slice(REPO.length + 1));
      }
    };
    walk(join(REPO, 'graphs'));
    expect(hits).toEqual([]);
  });
});

import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lintAgentDir } from './agent-yaml.js';
import { observeYellowHold, YELLOW_HOLD_ORGAN_FILE } from './yellow-hold-observe.js';
import { runListedElan } from '../../kit/elan-resident/declared.js';
import type { ElanContractFile, ElanOrganDeps, MissingOrganRow } from '../../kit/elan-resident/index.js';

const REPO = join(import.meta.dir, '..', '..', '..');
const T0 = new Date('2026-12-09T00:16:00.000Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

describe('yellow-hold.observe shared executor kind', () => {
  test('surfaces yellow cells, ownerless HOLDs, and capsule-scale choices; executes brain picks across ticks', async () => {
    const root = mkdtempSync(join(tmpdir(), 'yh-obs-'));
    roots.push(root);
    const home = join(root, 'loop-agents', 'judge-butler');
    mkdirSync(home, { recursive: true });
    let greens = 3;
    let holds = [{ id: 'H-900', state: 'active', owner: '', cells: ['C-HELD'], reason: 'stale veto', expiresAt: at(300).toISOString() }];
    const writeState = (t: Date) => {
      writeFileSync(join(home, 'last-tick.json'), JSON.stringify({
        at: t.toISOString(),
        kpi: { greensLastHour: greens },
        queue: [
          { cell: 'C-SIGN', reason: 'signable', why: 'ready' },
          { cell: 'C-HELD', reason: 'held', why: 'blocked by H-900' },
        ],
        scaleQueue: [],
      }));
      writeFileSync(join(home, 'holds.json'), JSON.stringify(holds));
      writeFileSync(join(home, 'yellow-cells.json'), JSON.stringify([
        { id: 'C-UNINDEXED', status: 'yellow', doneCriterion: 'proof test' },
      ]));
    };

    const compiled = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'judge-butler'), { triggersDir: join(REPO, 'graphs', 'triggers') }).compiled!;
    const kpiMaxAgeMin = compiled.policies.elan_kpi_max_age_min!;
    const prompts: string[] = [];
    const missing: MissingOrganRow[] = [];
    const contracts: ElanContractFile[] = [];
    const deps: ElanOrganDeps = {
      agentId: 'judge-butler',
      existence: '판정 집사',
      brain: () => ({
        async complete(_s, user) {
          prompts.push(user);
          const hasChoices = !user.includes('## 고를 수 있는 것\n(없음)') && user.includes('yellow-hold-observer');
          return {
            text: hasChoices
              ? JSON.stringify({ picks: [{ action: 'yellow-hold-observer', target: 'hold:H-900', why: '주인 없는 HOLD와 노랑 칸 관측·정리' }], missing: [] })
              : JSON.stringify({ picks: [], missing: [{ organ: 'yellow-hold-observer', why: '관측·표 비어 있음' }] }),
            model: 'sim-brain',
          };
        },
      }),
      contract: {
        write: f => contracts.push(f),
        missing: r => missing.push(r),
      },
      build: () => null,
    };

    writeState(T0);
    await runListedElan({
      agentId: 'judge-butler', address: 'JUDGE-BUTLER', supervisor: 'OP', stateRoot: root, home, now: T0,
      spec: compiled.elan!, kpis: compiled.kpis, actions: compiled.actions.map(a => a.id), ran: [{ node: 'tick', outcome: 'ok' }], maxAgeMin: kpiMaxAgeMin, deps,
    });
    expect(existsSync(join(home, YELLOW_HOLD_ORGAN_FILE))).toBe(true);

    writeState(at(191));
    const r2 = await runListedElan({
      agentId: 'judge-butler', address: 'JUDGE-BUTLER', supervisor: 'OP', stateRoot: root, home, now: at(191),
      spec: compiled.elan!, kpis: compiled.kpis, actions: compiled.actions.map(a => a.id), ran: [{ node: 'tick', outcome: 'ok' }], maxAgeMin: kpiMaxAgeMin, deps,
    });
    expect(prompts.length).toBe(1);
    expect(prompts[0]).toContain('노랑 칸 3건');
    expect(prompts[0]).toContain('주인 없는 HOLD 1건');
    expect(prompts[0]).toContain('- yellow-hold-observer hold:H-900');
    expect(r2?.picks).toEqual(['yellow-hold-observer hold:H-900']);
    expect(missing.some(m => m.organ === 'yellow-hold-observer' && m.source === 'brain')).toBe(false);

    // Execute stored pick via observeYellowHold with explicit port, moving greens 3 -> 11.
    const exec = await observeYellowHold({
      agentId: 'judge-butler', stateRoot: root, home, now: at(192), maxAgeMin: kpiMaxAgeMin,
      doors: {
        liftHold: (id) => { holds = holds.filter(h => h.id !== id); greens = 11; return true; },
        onScan: () => true,
      },
    });
    expect(exec.summary.executedPicks).toBe(1);
    expect(exec.organ.pickResults?.['yellow-hold-observer:hold:H-900']?.ok).toBe(true);
    writeState(at(192));
    // Overwrite organ at to at(192) again so runListedElan sees fresh state after greens moved.
    await observeYellowHold({ agentId: 'judge-butler', stateRoot: root, home, now: at(192), maxAgeMin: kpiMaxAgeMin });
    const r3 = await runListedElan({
      agentId: 'judge-butler', address: 'JUDGE-BUTLER', supervisor: 'OP', stateRoot: root, home, now: at(192),
      spec: compiled.elan!, kpis: compiled.kpis, actions: compiled.actions.map(a => a.id), ran: [{ node: 'tick', outcome: 'ok' }], maxAgeMin: kpiMaxAgeMin, deps,
    });
    expect(r3?.kpi).toBe(11);
    expect(contracts.at(-1)?.kpi.defects).toBe(0);
  });
});

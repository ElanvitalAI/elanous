import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseWorkspaceConfig } from '../els/workspace-config.js';
import { simCli } from '../ux-sim/in-process-cli.js';
import {
  fullPromotionApprovalPath,
  partialPromotionStatePath,
  readPartialPromotionScope,
  writeOpFullPromotionApproval,
  writePartialPromotionScope,
} from './up-partial-scope.js';
import { isChange, planFederationUp, stepLine, type Observed } from './up-plan.js';
import { federationUp } from './up.js';

const YAML = `version: 1
root: /hq
hosts:
  hq-a: { ssh: hq-a }
  hq-b: { ssh: hq-b }
services:
  els: { launchd: dev.elanous.els }
loops:
  guardian: { space: SUP }
seats:
  OP: { runtime: eln, provider: openai-codex, model: terra }
  TC: { runtime: codex, profile: seat }
spaces:
  OP: { coordinator: OP, seats: [TC] }
`;

const makeConfig = () => {
  const parsed = parseWorkspaceConfig(YAML, '/hq/.elanous/federation.yaml', '/home');
  expect(parsed.errors).toEqual([]);
  return parsed.config!;
};

const baseObserved = (panes: Observed['panes'] = []): Observed => ({
  localHost: 'hq-b',
  services: { els: { up: true } },
  tickDriver: true,
  loops: {
    guardian: { registered: true, state: 'alive', ageMin: 1, names: ['GUARDIAN'] },
  },
  workspaces: [
    { id: 'w1', name: 'OP' },
    { id: 'w2', name: 'SUP' },
  ],
  panes,
});

const tempDirs: string[] = [];
const makeTempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('DR-FED-UP-PARTIAL-SCOPE', () => {
  test('C1: partial promotion opens 0 seats and 0 loop views on the new HQ without OP approval', async () => {
    const stateRoot = makeTempDir('fed-partial-c1-');
    writePartialPromotionScope(stateRoot, { formerPrimaryHost: 'hq-a', generation: 4 });

    const openedSeats: string[] = [];
    const openedLoopViews: string[] = [];
    const printed: string[] = [];

    const result = await federationUp(makeConfig(), {
      observe: async () => baseObserved([]),
      registerLoop: async () => null,
      openLoopView: async (agent) => { openedLoopViews.push(agent); return null; },
      openSeat: async (step) => { openedSeats.push(step.seat); return null; },
      moveTab: async () => null,
      closePane: async () => null,
      closeSpace: async () => null,
      print: (line) => printed.push(line),
      pause: async () => {},
    }, { stateRoot });

    expect(openedSeats).toEqual([]);
    expect(openedLoopViews).toEqual([]);
    expect(result.changed).toBe(0);
    expect(result.steps.filter(isChange)).toEqual([]);
    expect(result.steps.filter((s) => s.kind === 'seat' && s.action === 'partial-skip').length).toBe(2);
    expect(result.steps.filter((s) => s.kind === 'loop-view' && s.action === 'partial-skip').length).toBe(1);
    expect(printed.some((l) => l.includes('partial promotion scope (OP approval required)'))).toBe(true);

    // Repeated run stays idempotent with 0 opens.
    const second = await federationUp(makeConfig(), {
      observe: async () => baseObserved([]),
      registerLoop: async () => null,
      openLoopView: async (agent) => { openedLoopViews.push(agent); return null; },
      openSeat: async (step) => { openedSeats.push(step.seat); return null; },
      moveTab: async () => null,
      closePane: async () => null,
      closeSpace: async () => null,
      print: () => {},
      pause: async () => {},
    }, { stateRoot });
    expect(second.changed).toBe(0);
    expect(openedSeats).toEqual([]);
    expect(openedLoopViews).toEqual([]);
  });

  test('E1: refuses with a one-line reason when the same seat or loop view is alive on former primary els', () => {
    const steps = planFederationUp(makeConfig(), baseObserved([
      { host: 'hq-a', workspace: 'OP', tab: 't1', pane: 'p1', seat: 'OP', state: 'working' },
      { host: 'hq-a', workspace: 'SUP', tab: 't2', pane: 'p2', seat: null, state: 'working', command: ['bun', 'x', 'loop', 'view', 'guardian'] },
    ]), {
      keepSpaces: [],
      partialPromotion: true,
      fullPromotionApproved: true,
      formerPrimaryHost: 'hq-a',
    });

    const lines = steps.map(stepLine);
    expect(lines).toContain('! refused OP (eln · local) in OP — alive on former primary hq-a');
    expect(lines).toContain('! refused loop view guardian in SUP — alive on former primary hq-a');
    // TC is not live on hq-a and OP approval is present, so TC can open.
    expect(lines).toContain('+ open TC (codex · local) in OP');
    const opStep = steps.find((s) => s.kind === 'seat' && s.seat === 'OP');
    const guardianStep = steps.find((s) => s.kind === 'loop-view' && s.agent === 'guardian');
    expect(opStep && opStep.kind === 'seat' ? opStep.action : undefined).toBe('refused');
    expect(guardianStep && guardianStep.kind === 'loop-view' ? guardianStep.action : undefined).toBe('refused');
  });

  test('C1: OP approval marker unlocks full promotion only when valid and former primary slots are not live', async () => {
    const stateRoot = makeTempDir('fed-partial-op-');
    writePartialPromotionScope(stateRoot, { formerPrimaryHost: 'hq-a', generation: 7 });
    writeOpFullPromotionApproval(stateRoot, { generation: 7, reason: 'OP approved full failover' });

    const openedSeats: string[] = [];
    const openedLoopViews: string[] = [];
    const result = await federationUp(makeConfig(), {
      observe: async () => baseObserved([
        { host: 'hq-a', workspace: 'OP', tab: 't1', pane: 'p1', seat: 'OP', state: 'exited' },
      ]),
      registerLoop: async () => null,
      openLoopView: async (agent) => { openedLoopViews.push(agent); return null; },
      openSeat: async (step) => { openedSeats.push(step.seat); return null; },
      moveTab: async () => null,
      closePane: async () => null,
      closeSpace: async () => null,
      print: () => {},
      pause: async () => {},
    }, { stateRoot });

    expect(result.exitCode).toBe(0);
    expect(openedLoopViews).toEqual(['guardian']);
    expect(openedSeats).toEqual(['OP', 'TC']);
  });

  test('fail-closed on corrupt/unreadable partial marker or invalid OP approval marker', () => {
    const stateRoot = makeTempDir('fed-partial-corrupt-');
    mkdirSync(join(stateRoot, 'federation'), { recursive: true });
    writeFileSync(partialPromotionStatePath(stateRoot), '{broken-json', 'utf8');
    const corruptPartial = readPartialPromotionScope(stateRoot);
    expect(corruptPartial.partialPromotion).toBe(true);
    expect(corruptPartial.fullPromotionApproved).toBe(false);

    writePartialPromotionScope(stateRoot, { formerPrimaryHost: 'hq-a', generation: 9 });
    writeFileSync(fullPromotionApprovalPath(stateRoot), JSON.stringify({ approvedBy: 'NOT-OP', at: '2026-12-26T00:00:00Z' }), 'utf8');
    const badApprover = readPartialPromotionScope(stateRoot);
    expect(badApprover.partialPromotion).toBe(true);
    expect(badApprover.fullPromotionApproved).toBe(false);

    writeOpFullPromotionApproval(stateRoot, { generation: 8 }); // generation mismatch
    const wrongGen = readPartialPromotionScope(stateRoot);
    expect(wrongGen.partialPromotion).toBe(true);
    expect(wrongGen.fullPromotionApproved).toBe(false);
  });

  test('U1: federation up --dry-run in test universe under partial promotion reports 0 to change', async () => {
    const stateRoot = makeTempDir('fed-partial-u1-');
    const configDir = makeTempDir('fed-partial-cfg-');
    const fedPath = join(configDir, 'federation.yaml');
    writeFileSync(fedPath, YAML, 'utf8');
    writePartialPromotionScope(stateRoot, { formerPrimaryHost: 'hq-a', generation: 11 });

    // Run real federationUp --dry-run against stateRoot
    const printed: string[] = [];
    const dry = await federationUp(makeConfig(), {
      observe: async () => baseObserved([
        { host: 'hq-a', workspace: 'OP', tab: 't1', pane: 'p1', seat: 'OP', state: 'idle' },
      ]),
      registerLoop: async () => { throw new Error('must not register in dry-run'); },
      openLoopView: async () => { throw new Error('must not open loop view in dry-run'); },
      openSeat: async () => { throw new Error('must not open seat in dry-run'); },
      moveTab: async () => { throw new Error('must not move in dry-run'); },
      closePane: async () => { throw new Error('must not close in dry-run'); },
      closeSpace: async () => { throw new Error('must not close space in dry-run'); },
      print: (line) => printed.push(line),
    }, { dryRun: true, stateRoot });

    expect(dry.exitCode).toBe(0);
    expect(dry.steps.filter(isChange)).toEqual([]);
    expect(printed.at(-1)).toContain('0 to change');
    expect(printed).toContain('! refused OP (eln · local) in OP — alive on former primary hq-a');
    expect(printed).toContain('· skip TC (codex · local) in OP — partial promotion scope (OP approval required)');

    // Also verify CLI entrypoint via simCli recognizes the declaration without adding new CLI flags
    const cli = await simCli([
      `--test=${stateRoot}`,
      '--config-dir', configDir,
      'federation', 'up', '--dry-run', '--file', fedPath,
    ], { allowPaths: [['federation', 'up']], mode: 'in-process' });
    expect(cli.stderr).not.toContain('unknown option');
  });
});

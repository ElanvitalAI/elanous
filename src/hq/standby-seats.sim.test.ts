// HQ-SEATS-ON-STANDBY (0.4.3 P0 · G3) E4 sim:
// Rehearses full standby HQ promotion with real SQLite ledgers (hqstate vs empty Pod universe):
//  1. Before promote (Pod universe + missing seats/OP..JUD): verifyStandbyOpCommandTurn FAILS CLOSED.
//  2. Promote via `runHqMoveGraph` wired with `syncStandbySeatDirectories` + `switchStandbyElsUniverse`:
//     - Coordinator seats (`OP`, `BRD`, `MK`, `TC`, `UX`, `JUD`) mirror cleanly with atomic manifest.
//     - Standby `els` env switches to `hqstate` (`ELANOUS_STATE_DIR` + `ELANOUS_CONFIG_DIR`).
//     - «eln OP(standby) 지휘 1턴» reads real HQ cells & mail, posts 1 command turn into HQ `MsgStore`,
//       and leaves Pod `MsgStore` strictly at 0 rows.
//  3. Symlink injection in source seat directory fails closed.
//  4. Handback / rollback restores standby `els` back to the Pod universe.
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMsgStore } from '../msg/msg-store.js';
import { runHqMoveGraph } from './promote.js';
import {
  buildStandbyElsUniverseEnv,
  defaultCoordinatorSeats,
  extractStandbyCoordinatorSeats,
  restoreStandbyElsUniverse,
  switchStandbyElsUniverse,
  syncStandbySeatDirectories,
  verifyStandbyOpCommandTurn,
  type StandbyElsController,
  type StandbyElsUniverseEnv,
} from './standby-seats.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function seedCellsDb(stateDir: string, cells: readonly { id: string; status: string }[]): void {
  const dbPath = join(stateDir, 'release', 'features.sqlite');
  mkdirSync(join(stateDir, 'release'), { recursive: true });
  const db = new Database(dbPath);
  try {
    db.exec('CREATE TABLE IF NOT EXISTS cells (id TEXT PRIMARY KEY, status TEXT NOT NULL)');
    const stmt = db.query('INSERT INTO cells (id, status) VALUES (?, ?)');
    for (const c of cells) stmt.run(c.id, c.status);
  } finally {
    db.close();
  }
}

function createFakeElsController(initialPodDir: string): {
  readonly controller: StandbyElsController;
  readonly history: StandbyElsUniverseEnv[];
} {
  let current: StandbyElsUniverseEnv = buildStandbyElsUniverseEnv(initialPodDir, 'pod');
  const history: StandbyElsUniverseEnv[] = [current];
  return {
    history,
    controller: {
      readUniverseEnv: () => current,
      applyUniverseEnv(_host, env) {
        current = env;
        history.push(env);
        return { ok: true, detail: `applied ${env.ELANOUS_HQ_UNIVERSE}` };
      },
    },
  };
}

describe('HQ-SEATS-ON-STANDBY E4 sim', () => {
  test('pre-promote Pod gap fails closed; promote switches els to hqstate, mirrors OP..JUD seats, passes 1-turn OP command receipt, and handback restores Pod', async () => {
    const root = makeTempDir('hq-seats-standby-e4-');
    const podStateDir = join(root, 'standby-pod-state');
    const hqStateDir = join(root, 'standby-hqstate');
    const sourceSeatsRoot = join(root, 'primary-seats');
    const standbySeatsRoot = join(root, 'standby-seats');
    const runsRoot = join(root, 'move-runs');

    // Empty Pod universe (what standby els sees before G3 fix)
    seedCellsDb(podStateDir, []);
    openMsgStore(join(podStateDir, 'msg', 'messages.db')).close();

    // Promoted HQ mirror universe (real cells + real HQ mail)
    seedCellsDb(hqStateDir, [
      { id: 'HQ-SEATS-ON-STANDBY', status: 'yellow' },
      { id: 'DESKTOP-WIN-BUILD', status: 'yellow' },
      { id: 'HQ-MOVE-AS-GRAPH', status: 'green' },
    ]);
    const hqMsg = openMsgStore(join(hqStateDir, 'msg', 'messages.db'));
    hqMsg.post({ from: 'TC', to: 'OP', kind: 'report', body: 'standby rehearsal ready' });
    hqMsg.post({ from: 'DSP', to: 'OP', kind: 'report', body: 'all hands aligned on board 0.4.3' });
    hqMsg.close();

    // Primary HQ coordinator seat directories
    for (const seat of defaultCoordinatorSeats) {
      const seatDir = join(sourceSeatsRoot, seat);
      mkdirSync(seatDir, { recursive: true });
      writeFileSync(join(seatDir, 'AGENTS.local.md'), `# ${seat} seat rules\n`, 'utf8');
    }

    const { controller, history } = createFakeElsController(podStateDir);

    // 1. Before promote: standby els points at empty Pod universe and seats/OP..JUD do not exist -> FAIL CLOSED.
    const before = verifyStandbyOpCommandTurn({
      host: 'standby-b',
      hqStateDir,
      podStateDir,
      standbySeatsRoot,
      controller,
    });
    expect(before.ok).toBe(false);
    expect(before.elsUniverse).toBe('pod');
    expect(before.missingSeats).toEqual(['OP', 'BRD', 'MK', 'TC', 'UX', 'JUD']);
    expect(before.commandMailId).toBeNull();

    // 2. Promote through real `runHqMoveGraph` wiring seat mirror + els universe switch + 1-turn OP command check.
    let opTurnReceipt: ReturnType<typeof verifyStandbyOpCommandTurn> | null = null;
    const promoteResult = await runHqMoveGraph({
      to: 'standby-b',
      direction: 'promote',
      apply: true,
      runsRoot,
      ports: {
        preflight: () => ({ ok: true, measurement: 'mirror fresh dbs=2/2 lint=0' }),
        finalSync: () => {
          const synced = syncStandbySeatDirectories({
            sourceHost: 'primary-a',
            targetHost: 'standby-b',
            sourceSeatsRoot,
            targetSeatsRoot: standbySeatsRoot,
            hqStateDir,
          });
          return {
            ok: synced.ok,
            measurement: synced.ok
              ? `synced ${synced.syncedSeats.length} seats (${synced.syncedSeats.join(',')})`
              : (synced.error ?? 'sync failed'),
          };
        },
        leaseSwitch: () => ({ ok: true, measurement: 'lease CAS -> standby-b gen=9' }),
        promoteServices: () => {
          const switched = switchStandbyElsUniverse({ host: 'standby-b', hqStateDir, controller });
          return { ok: switched.ok, measurement: switched.detail };
        },
        verify: () => {
          opTurnReceipt = verifyStandbyOpCommandTurn({
            host: 'standby-b',
            hqStateDir,
            podStateDir,
            standbySeatsRoot,
            controller,
          });
          return {
            ok: opTurnReceipt.ok,
            measurement: opTurnReceipt.ok
              ? `OP 1-turn ok: cells=${opTurnReceipt.hqCellsRead} mails=${opTurnReceipt.hqMailsBefore} cmdMail=#${opTurnReceipt.commandMailId} podMails=${opTurnReceipt.podMailsAfter}`
              : opTurnReceipt.failures.join(' | '),
          };
        },
        reconcileDevices: () => ({ ok: true, measurement: 'Synthetic device reconciliation' }),
        rollback: () => {
          const restored = restoreStandbyElsUniverse({ host: 'standby-b', podStateDir, controller });
          return { ok: restored.ok, measurement: restored.detail };
        },
      },
    });

    expect(promoteResult.ok).toBe(true);
    expect(promoteResult.rolledBack).toBe(false);
    expect(opTurnReceipt).not.toBeNull();
    expect(opTurnReceipt!.ok).toBe(true);
    expect(opTurnReceipt!.elsUniverse).toBe('hqstate');
    expect(opTurnReceipt!.missingSeats).toEqual([]);
    expect(opTurnReceipt!.hqCellsRead).toBe(3);
    expect(opTurnReceipt!.hqMailsBefore).toBe(2);
    expect(opTurnReceipt!.commandMailId).toBe(3);
    expect(opTurnReceipt!.podMailsAfter).toBe(0);

    // Verify manifest written cleanly and all 6 coordinator seats exist on standby
    const manifestPath = join(standbySeatsRoot, '.standby-seats-sync.json');
    expect(existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { seats: Record<string, { files: number }> };
    expect(Object.keys(manifest.seats).sort()).toEqual(['BRD', 'JUD', 'MK', 'OP', 'TC', 'UX']);

    // Verify OP's command mail was actually stored in HQ MsgStore (not Pod)
    const verifyStore = openMsgStore(join(hqStateDir, 'msg', 'messages.db'));
    try {
      const cmdMail = verifyStore.getMessage(3);
      expect(cmdMail?.from).toBe('OP');
      expect(cmdMail?.to).toBe('TC');
      expect(cmdMail?.refs).toContain('hq-standby:op-turn-1');
    } finally {
      verifyStore.close();
    }

    // 3. Handback restores standby els cleanly to Pod universe
    const restored = restoreStandbyElsUniverse({ host: 'standby-b', podStateDir, controller });
    expect(restored.ok).toBe(true);
    expect(restored.universe).toBe('pod');
    expect(history.map((h) => h.ELANOUS_HQ_UNIVERSE)).toEqual(['pod', 'hqstate', 'pod']);
    expect(history.map((h) => h.ELANOUS_STATE_DIR_SOURCE)).toEqual(['explicit', 'explicit', 'explicit']);
  });

  test('symlink injection and missing coordinator seat fail closed; federation.yaml coordinator extraction includes canonical seats', () => {
    const root = makeTempDir('hq-seats-standby-fail-');
    const srcSeats = join(root, 'src-seats');
    const dstSeats = join(root, 'dst-seats');
    const hqStateDir = join(root, 'hqstate');

    // Missing seats -> fail closed
    const missing = syncStandbySeatDirectories({
      sourceHost: 'primary-a',
      targetHost: 'standby-b',
      sourceSeatsRoot: srcSeats,
      targetSeatsRoot: dstSeats,
      hqStateDir,
    });
    expect(missing.ok).toBe(false);
    expect(missing.missingSeats).toEqual(['BRD', 'JUD', 'MK', 'OP', 'TC', 'UX']);

    // Symlink in source seat -> fail closed
    const targetFile = join(root, 'outside.txt');
    writeFileSync(targetFile, 'outside', 'utf8');
    for (const seat of defaultCoordinatorSeats) {
      const dir = join(srcSeats, seat);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'AGENTS.local.md'), `# ${seat}\n`, 'utf8');
    }
    symlinkSync(targetFile, join(srcSeats, 'OP', 'evil-link'));
    const symFail = syncStandbySeatDirectories({
      sourceHost: 'primary-a',
      targetHost: 'standby-b',
      sourceSeatsRoot: srcSeats,
      targetSeatsRoot: dstSeats,
      hqStateDir,
    });
    expect(symFail.ok).toBe(false);
    expect(symFail.error).toContain('symlink refused');

    // Federation YAML coordinator extraction
    const extracted = extractStandbyCoordinatorSeats(
      'seats:\n  OP:\n    role: op\n  DSP:\n    role: coordinator\n  HAND-1:\n    role: hand\n',
    );
    expect(extracted).toEqual(['BRD', 'DSP', 'JUD', 'MK', 'OP', 'TC', 'UX']);
  });
});

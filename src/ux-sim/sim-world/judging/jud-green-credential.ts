// SIM-WORLD judging · J-JUD-GREEN-CREDENTIAL (JUD-GREEN-CREDENTIAL-E4 · 0.4.9 P2):
// Synthesizes an isolated test universe (`bun bin/elanous.mjs --test=<root>`) and proves:
//   1. ELANOUS_TRACK=JUD writes checklist green, HOLD (hold ledger + checklist block), and veto (green -> yellow)
//      with rc=0 each and one `by=JUD` audit row each in checklist history (plus `by=JUD` in hold-ledger events).
//   2. A non-JUD hand seat (ELANOUS_TRACK=HAND-SIM-<seed>) attempting the same green write is refused (rc != 0),
//      leaving the target cell yellow with zero status-change history.
//   3. All expectations are independent literals; no ambient host seat/els env leaks into the child universe.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readHoldEvents, readHolds } from '../../../hold-ledger/hold-ledger.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const STRIPPED_ENV_KEYS = [
  'ELANOUS_TRACK',
  'ELANOUS_SEAT',
  'ELANOUS_ELS_WS',
  'ELANOUS_ELS_PANE',
  'ELANOUS_ELS_SOCKET',
  'ELANOUS_ELS_TOKEN',
  'ELANOUS_STATE_DIR',
  'ELANOUS_STATE_DIR_SOURCE',
  'ELANOUS_CONFIG_DIR',
  'ELANOUS_HQ_ELN',
  'ELANOUS_FAST_ROUTER',
] as const;

export interface IsolatedCliResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

export function cleanTestUniverseEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of STRIPPED_ENV_KEYS) delete env[key];
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

export function runIsolatedElanousCli(
  universeRoot: string,
  args: readonly string[],
  opts: { env?: Record<string, string | undefined>; cwd?: string } = {},
): IsolatedCliResult {
  const r = spawnElanousSync([`--test=${universeRoot}`, ...args], {
    stateDir: universeRoot,
    cwd: opts.cwd ?? universeRoot,
    env: cleanTestUniverseEnv(opts.env),
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  const toText = (value: string | Buffer | null | undefined): string =>
    typeof value === 'string' ? value : value ? value.toString('utf8') : '';
  return {
    status: r.status ?? 1,
    stdout: toText(r.stdout),
    stderr: toText(r.stderr),
  };
}

export function seedIsolatedChecklist(
  universeRoot: string,
  version: string,
  items: ReadonlyArray<{ id: string; title: string; status: 'yellow' | 'green' | 'red'; owner: string; disposition?: 'move' | 'known-issue' | 'block' }>,
): void {
  const now = '2026-12-01T00:00:00.000Z';
  const dir = join(universeRoot, 'release', version);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'checklist.json'),
    JSON.stringify({
      version,
      released: '9.9.0',
      dev: `${version}-dev.0`,
      history: [],
      items: items.map((item) => ({
        ...item,
        updatedAt: now,
        updatedBy: 'OP',
      })),
    }),
    'utf8',
  );
}

interface ChecklistSnapshot {
  readonly items: ReadonlyArray<{ id: string; status: string; disposition?: string; updatedBy?: string }>;
  readonly history: ReadonlyArray<{ id: string; field: string; from: unknown; to: unknown; by: string }>;
}

export function readChecklistAuditSnapshot(raw: string, observe: (line: string) => void): ChecklistSnapshot | null {
  const snapshot = JSON.parse(raw) as Partial<ChecklistSnapshot>;
  if (!Array.isArray(snapshot.history)) {
    observe('checklist.list history omitted; audit unavailable');
    return null;
  }
  if (!Array.isArray(snapshot.items)) {
    observe('checklist.list items missing; audit unavailable');
    return null;
  }
  return snapshot as ChecklistSnapshot;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'J-JUD-GREEN-CREDENTIAL',
  title: 'Isolated --test universe: ELANOUS_TRACK=JUD writes green, HOLD, and veto (rc=0 + by=JUD audit); non-JUD hand green is refused (rc!=0)',
  devices: [],
  async run(ctx: SimWorldScenarioContext) {
    const seed = ctx.seed;
    const version = `9.9.${seed}`;
    const greenId = `JGC-GREEN-S${seed}`;
    const holdId = `JGC-HOLD-S${seed}`;
    const vetoId = `JGC-VETO-S${seed}`;
    const deniedId = `JGC-DENIED-S${seed}`;
    const handSeat = `HAND-SIM-${seed}`;
    const root = mkdtempSync(join(tmpdir(), `jud-green-cred-s${seed}-`));

    try {
      seedIsolatedChecklist(root, version, [
        { id: greenId, title: `green seed ${seed}`, status: 'yellow', owner: 'OP' },
        { id: holdId, title: `hold seed ${seed}`, status: 'yellow', owner: 'OP', disposition: 'known-issue' },
        { id: vetoId, title: `veto seed ${seed}`, status: 'green', owner: 'OP' },
        { id: deniedId, title: `denied seed ${seed}`, status: 'yellow', owner: 'OP' },
      ]);

      const greenRes = runIsolatedElanousCli(
        root,
        ['release', 'checklist', 'set', greenId, '--status', 'green', '--evidence', `E4 same-head receipt seed ${seed}`, '--version', version],
        { env: { ELANOUS_TRACK: 'JUD' } },
      );

      const holdLedgerRes = runIsolatedElanousCli(
        root,
        ['hold', 'add', '--cells', holdId, '--reason', `E4 case HOLD seed ${seed}`, '--unlock', 'JUD lifts after E4', '--json'],
        { env: { ELANOUS_TRACK: 'JUD' } },
      );

      const holdCellRes = runIsolatedElanousCli(
        root,
        ['release', 'checklist', 'set', holdId, '--disposition', 'block', '--evidence', `HOLD: E4 case hold seed ${seed}`, '--version', version],
        { env: { ELANOUS_TRACK: 'JUD' } },
      );

      const vetoRes = runIsolatedElanousCli(
        root,
        ['release', 'checklist', 'set', vetoId, '--status', 'yellow', '--evidence', `JUD veto: E4 unmet seed ${seed}`, '--version', version],
        { env: { ELANOUS_TRACK: 'JUD' } },
      );

      const deniedRes = runIsolatedElanousCli(
        root,
        ['release', 'checklist', 'set', deniedId, '--status', 'green', '--evidence', `unauthorized hand seed ${seed}`, '--version', version],
        { env: { ELANOUS_TRACK: handSeat } },
      );

      const listRes = runIsolatedElanousCli(
        root,
        ['release', 'checklist', 'list', '--version', version, '--json', '--history'],
        { env: { ELANOUS_TRACK: 'JUD' } },
      );

      const snapshot = listRes.status === 0
        ? readChecklistAuditSnapshot(listRes.stdout, line => ctx.recorder.event('checklist.list.consumer', { line }))
        : null;
      if (!snapshot) return { ok: false, reason: 'checklist-audit-unavailable', diff: 'checklist audit snapshot unavailable' };

      const itemById = (id: string) => snapshot.items.find((row) => row.id === id);
      const historyFor = (id: string, field: string) =>
        snapshot.history
          .filter((row) => row.id === id && row.field === field)
          .map((row) => ({ by: row.by, from: row.from, to: row.to }));

      const holds = readHolds(root);
      const holdEvents = readHoldEvents(root).map((event) => ({ op: event.op, by: event.by }));

      const actual = {
        greenRc: greenRes.status,
        holdLedgerRc: holdLedgerRes.status,
        holdCellRc: holdCellRes.status,
        vetoRc: vetoRes.status,
        listRc: listRes.status,
        deniedRefused: deniedRes.status !== 0 && `${deniedRes.stderr}\n${deniedRes.stdout}`.includes('judge-only'),
        greenState: itemById(greenId)?.status ?? null,
        greenUpdatedBy: itemById(greenId)?.updatedBy ?? null,
        holdDisposition: itemById(holdId)?.disposition ?? null,
        holdUpdatedBy: itemById(holdId)?.updatedBy ?? null,
        vetoState: itemById(vetoId)?.status ?? null,
        vetoUpdatedBy: itemById(vetoId)?.updatedBy ?? null,
        deniedState: itemById(deniedId)?.status ?? null,
        deniedUpdatedBy: itemById(deniedId)?.updatedBy ?? null,
        greenAudit: historyFor(greenId, 'status'),
        holdAudit: historyFor(holdId, 'disposition'),
        vetoAudit: historyFor(vetoId, 'status'),
        deniedAuditCount: snapshot.history.filter((row) => row.id === deniedId).length,
        holdLedgerOwner: holds[0]?.owner ?? null,
        holdLedgerCells: holds[0]?.cells ?? [],
        holdLedgerEvents: holdEvents,
      };

      const expected = {
        greenRc: 0,
        holdLedgerRc: 0,
        holdCellRc: 0,
        vetoRc: 0,
        listRc: 0,
        deniedRefused: true,
        greenState: 'green',
        greenUpdatedBy: 'JUD',
        holdDisposition: 'block',
        holdUpdatedBy: 'JUD',
        vetoState: 'yellow',
        vetoUpdatedBy: 'JUD',
        deniedState: 'yellow',
        deniedUpdatedBy: 'OP',
        greenAudit: [{ by: 'JUD', from: 'yellow', to: 'green' }],
        holdAudit: [{ by: 'JUD', from: 'known-issue', to: 'block' }],
        vetoAudit: [{ by: 'JUD', from: 'green', to: 'yellow' }],
        deniedAuditCount: 0,
        holdLedgerOwner: 'JUD',
        holdLedgerCells: [holdId],
        holdLedgerEvents: [{ op: 'add', by: 'JUD' }],
      };

      const ok = JSON.stringify(actual) === JSON.stringify(expected);
      ctx.recorder.event('judging:jud-green-credential', {
        seed,
        engine: ctx.engine,
        version,
        actual,
        expected,
        ok,
      });

      if (!ok) {
        return {
          ok: false as const,
          reason: `J-JUD-GREEN-CREDENTIAL mismatch on seed ${seed}`,
          diff: `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`,
        };
      }
      return { ok: true as const };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];

import { expect, test } from 'bun:test';
import { Glob } from 'bun';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runtimeRoot } from '../../instance/cli-bin.js';
import { freeScreenFile } from './guarded-repair.js';
import { fleetRepair, fleetRepairPush, keptFile, keptFromLight, LANDING_RULE, lightVerdict, testOfGuard } from './light-repair.js';

const VIEW = 'apps/desktop/src/shell/side-list.ts', KEPT = 'apps/desktop/src/auto-update.ts', PART = 'src/part.ts', WATCH = 'src/ux-sim/sim-world/fleet/install-watch.ts';

test('step one frees no file that starts programs', () => {
  const starts: string[] = [];
  for (const dir of ['apps/desktop/src', 'src/rtcu']) for (const f of new Glob('**/*.{ts,tsx,js,jsx}').scanSync(join(runtimeRoot(), dir))) {
    const file = `${dir}/${f}`;
    if (!/\.test\.[jt]sx?$/u.test(file) && freeScreenFile(file) && /from '(?:node:)?child_process'|Bun\.spawn|utilityProcess\.fork|require\('(?:node:)?child_process'\)/u.test(readFileSync(join(runtimeRoot(), file), 'utf8'))) starts.push(file);
  }
  expect(starts).toEqual([]);
});

test('a guarded pull request is free only when each of its guarded files is, and the landing keeps its own answer', () => {
  expect(fleetRepair([VIEW, PART])).toEqual({ kept: null, guarded: [VIEW] });
  expect(fleetRepair([VIEW, KEPT]).kept).toContain(KEPT);
  expect(fleetRepair([VIEW, 'src/rtcu/multi-os/one-file-handover.ts']).kept).toContain('src/rtcu/multi-os/one-file-handover.ts');
  expect(fleetRepair([PART])).toEqual({ kept: null, guarded: [] });
  expect(fleetRepair([VIEW, 'src/auth/session.ts']).kept).toContain('src/auth/session.ts');
  // A scene about installing beside an unguarded product file: kept as before, unless the scene itself was read.
  expect(fleetRepair([PART, WATCH]).kept).toContain('install-watch');
  expect(fleetRepair([VIEW, 'apps/desktop/src/shell/side-list.test.ts']).guarded.length).toBe(2);
  expect(keptFile([VIEW])).toContain(VIEW);
  expect(keptFromLight([VIEW, PART])).toContain(VIEW);
});

test('a test with a guarded name beside an unguarded product file goes by what the test is about', () => {
  const head = (text: string, more: Record<string, string> = {}) => (path: string): string | null => path === WATCH ? text : more[path] ?? null;
  const plain = head("import { part } from '../../../part.js';");
  expect(testOfGuard([PART, WATCH], plain)).toBeNull();
  expect(fleetRepair([PART, WATCH], null)).toEqual({ kept: null, guarded: [WATCH] });
  expect(lightVerdict([PART, WATCH], true, null)).toMatchObject({ light: true, guarded: [WATCH] });
  // Another's branch, and a build that did not read it: kept as before.
  expect(lightVerdict([PART, WATCH], false, null).light).toBe(false);
  expect(lightVerdict([PART, WATCH], true).light).toBe(false);
  // It loads the sign-in, names the installer, or starts a guarded scene that does: it holds a guard.
  for (const text of ["import { open } from '../../../auth/session.js';", "const run = 'scripts/install.sh';"]) {
    const says = testOfGuard([PART, WATCH], head(text));
    expect(says).toContain(WATCH); expect(fleetRepair([PART, WATCH], says).kept).toContain(says!);
  }
  const other = 'src/ux-sim/sim-world/fleet/install-other.ts';
  expect(testOfGuard([PART, WATCH], head("import './install-other.js';", { [other]: "import { open } from '../../../auth/session.js';" }))).toContain(other);
  expect(testOfGuard([PART, WATCH], head("import './install-other.js';", { [other]: '' }))).toBeNull();
  expect(testOfGuard([PART, WATCH], () => null)).toContain('could not be read');
  // A test without a guarded name beside it is read too: this one is about the sign-in.
  const session = 'src/part/session.test.ts';
  expect(testOfGuard([PART, WATCH, session], head('', { [session]: "import { open } from '../auth/session.js';" }))).toContain(session);
  // A guarded product file, or a guarded test named for a permission, is not freed by this.
  expect(fleetRepair([PART, WATCH, KEPT], null).kept).not.toBeNull();
  const permission = 'src/ux-sim/sim-world/fleet/install-permission.ts';
  expect(keptFile([permission])).not.toBeNull();
  expect(fleetRepair([PART, permission], null).kept).toContain(permission);
  // At the push: no file more, and a repair that turned the test towards a guard ends at HQ.
  expect(fleetRepairPush([PART, WATCH], [PART, WATCH], plain, plain)).toEqual({ kept: null, guarded: [WATCH] });
  expect(fleetRepairPush([PART, WATCH, 'src/other.ts'], [PART, WATCH], plain, plain).kept).toContain('src/other.ts');
  expect(fleetRepairPush([PART, WATCH], [PART, WATCH], head("import { open } from '../../../auth/session.js';"), plain).kept).toContain('src/auth/session.ts');
  expect(fleetRepairPush([PART], [PART, WATCH], plain, plain)).toEqual({ kept: null, guarded: [WATCH] });
});

test('the finished repair brings no file more, whatever file it is', () => {
  expect(fleetRepairPush([VIEW, PART], [VIEW, PART])).toEqual({ kept: null, guarded: [VIEW] });
  expect(fleetRepairPush([VIEW, 'src/a.test.ts'], [VIEW]).kept).toContain('src/a.test.ts');
  expect(fleetRepairPush([PART, VIEW], [PART]).kept).toContain(VIEW);
  // It took the guarded file out again: what was proved before still ends here.
  expect(fleetRepairPush([PART], [VIEW, PART])).toEqual({ kept: null, guarded: [VIEW] });
  // An ordinary pull request may still bring a new test.
  expect(fleetRepairPush([PART, 'src/part.test.ts'], [PART])).toEqual({ kept: null, guarded: [] });
});

test('a repair cannot widen this rule or remove the mark', () => {
  for (const f of ['src/kit/fleet-conductor/guarded-repair.ts', 'src/kit/receipt-identity/guarded-mark.ts']) expect(LANDING_RULE.test(f)).toBe(true);
});

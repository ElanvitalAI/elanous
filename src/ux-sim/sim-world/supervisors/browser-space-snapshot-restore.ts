// BROWSER-SPACE-SNAPSHOT-RESTORE — agent spaces survive a process restart through BrowserPane's start path.
// Mutation (E1): skip openBrowserSpaces in apps/desktop/src/browser-pane.ts (new BrowserSpaces with no file) and the
// happy scene goes RED — restoredSpaceCount stays 0 and the member space is idle instead of handed-off.
// proc-lifecycle setsid / double-fork / sync-busy / reaper / windows / inherited-fd: n/a — this is a file snapshot
// read on the next BrowserPane construct, not a daemonized child process.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentSpace } from '../../../../apps/desktop/src/browser-spaces.js';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { rig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

function fail(ctx: SimWorldScenarioContext, name: string, detail: string): SimWorldScenarioOutcome {
  ctx.recorder.event('browser-space-snapshot.check', { name, ok: false, detail });
  return { ok: false, diff: `${name}: ${detail}`, reason: name };
}

function check(ctx: SimWorldScenarioContext, name: string, ok: boolean, detail: string): SimWorldScenarioOutcome | null {
  ctx.recorder.event('browser-space-snapshot.check', { name, ok, detail });
  return ok ? null : fail(ctx, name, detail);
}

/** Save one member space through the production pane, then construct a new pane on the same home. */
function restartAfterSave(home: string) {
  const first = rig({ home });
  const member = agentSpace('Research');
  first.pane.show(false);
  first.pane['spaces'].claim(member);
  first.pane['spaces'].handOff(member, 'login', 'checkout');
  const saved = first.pane['spaces'].snapshot().spaces.length;
  const file = join(home, desktopBrowserPolicy().spaces.snapshotFile);
  const bytes = readFileSync(file, 'utf8');
  const second = rig({ home });
  return { member, saved, file, bytes, second, firstCount: saved };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-SPACE-SNAPSHOT-RESTORE',
  title: 'Agent space saved, process restarted, one space restored',
  async run(ctx) {
    const home = mkdtempSync(join(ctx.universeRoot || tmpdir(), 'space-snap-'));
    try {
      const { member, second, bytes } = restartAfterSave(home);
      const restored = second.pane.restoredSpaceCount;
      const mode = second.pane['spaces'].get(member);
      const bad = check(ctx, 'restore-count', restored === 3, `restored=${restored} bytes=${bytes.length}`)
        ?? check(ctx, 'member-handed-off', mode.mode === 'handed-off' && mode.reason === 'login' && mode.note === 'checkout', JSON.stringify(mode))
        ?? check(ctx, 'human-untouched', second.pane['spaces'].get('human').mode === 'idle', second.pane['spaces'].get('human').mode);
      if (bad) return bad;
      return { ok: true };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
}, {
  id: 'BROWSER-SPACE-SNAPSHOT-RESTORE-EMPTY',
  title: 'A restart with no snapshot file keeps the idle pair and restores nothing',
  async run(ctx) {
    const home = mkdtempSync(join(ctx.universeRoot || tmpdir(), 'space-snap-empty-'));
    try {
      const pane = rig({ home }).pane;
      const bad = check(ctx, 'empty-restored', pane.restoredSpaceCount === 0, `restored=${pane.restoredSpaceCount}`)
        ?? check(ctx, 'empty-agent-idle', pane['spaces'].get('agent').mode === 'idle', pane['spaces'].get('agent').mode);
      if (bad) return bad;
      return { ok: true };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
}, {
  id: 'BROWSER-SPACE-SNAPSHOT-RESTORE-CORRUPT',
  title: 'A restart with a corrupt snapshot does not restore and keeps the idle pair',
  async run(ctx) {
    const home = mkdtempSync(join(ctx.universeRoot || tmpdir(), 'space-snap-bad-'));
    try {
      const file = join(home, desktopBrowserPolicy().spaces.snapshotFile);
      restartAfterSave(home);
      writeFileSync(file, '{not-json');
      const restarted = rig({ home }).pane;
      const bad = check(ctx, 'corrupt-restored', restarted.restoredSpaceCount === 0, `restored=${restarted.restoredSpaceCount}`)
        ?? check(ctx, 'corrupt-does-not-keep-prior', restarted['spaces'].get(agentSpace('Research')).mode === 'idle', restarted['spaces'].get(agentSpace('Research')).mode);
      if (bad) return bad;
      return { ok: true };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
}];

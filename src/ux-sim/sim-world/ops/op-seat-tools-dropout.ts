import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildReplTools } from '../../../repl/index.js';
import { NEXT_TUI_WAKEUP_IPC_ENV } from '../../../tui-client/next-wakeup.js';
import type { SimWorldScenario } from '../types.js';

const CORE = ['Bash', 'MsgList', 'MsgPost', 'Read', 'RunShell', 'ScheduleWakeup'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-SEAT-TOOLS-DROPOUT',
  title: 'Seat core tools recover after registry dropout',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'replay.txt');
    writeFileSync(file, 'seat replay fixture\n');
    const originalSend = process.send;
    const originalWakeEnv = process.env[NEXT_TUI_WAKEUP_IPC_ENV];
    const originalListeners = new Set(process.listeners('message'));
    // The synthetic parent exposes the same wakeup IPC capability as the real TUI.
    process.env[NEXT_TUI_WAKEUP_IPC_ENV] = '1';
    process.send = () => true;
    try {
      const registry = buildReplTools({
        nextTui: true,
        sessionId: 'seat-tool-replay',
        seatMemoryContext: { seat: 'SIM-SEAT', dir: ctx.universeRoot },
        pluginRuntime: { hostTools: [], dispatchPluginTool: async () => ({ ok: false, error: 'No fixture plugin routes' }) },
      });
      const coreNames = () => registry.specs.map(spec => spec.name).filter(name => CORE.includes(name)).sort();
      const expected = JSON.stringify(CORE);
      if (JSON.stringify(coreNames()) !== expected) {
        return { ok: false, diff: `Incomplete boot roster: ${coreNames().join(', ')}` };
      }

      for (const episode of [1, 2]) {
        const roster = registry.specs;
        for (let index = roster.length - 1; index >= 0; index--) {
          if (CORE.includes(roster[index]!.name)) roster.splice(index, 1);
        }
        ctx.recorder.event('tool-disable', { episode, names: CORE });
        const restored = coreNames();
        ctx.recorder.event('registry-read', { episode, restored });
        if (JSON.stringify(restored) !== expected) {
          return { ok: false, diff: `Episode ${episode} restored ${restored.join(', ')}` };
        }
      }

      const read = await registry.dispatch('Read', { file_path: file });
      if (!JSON.stringify(read)?.includes('seat replay fixture')) {
        return { ok: false, diff: `Restored Read did not read the fixture: ${JSON.stringify(read)}` };
      }
      return { ok: true };
    } finally {
      for (const listener of process.listeners('message')) {
        if (!originalListeners.has(listener)) process.removeListener('message', listener);
      }
      if (originalSend === undefined) delete process.send;
      else process.send = originalSend;
      if (originalWakeEnv === undefined) delete process.env[NEXT_TUI_WAKEUP_IPC_ENV];
      else process.env[NEXT_TUI_WAKEUP_IPC_ENV] = originalWakeEnv;
    }
  },
}];

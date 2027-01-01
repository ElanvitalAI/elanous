// DESKTOP-SIDE-PANEL-WORK — a project-less chat in the desktop app says each organ start/end as a stage-link line.
// Shared harness: ElanStage.browser-test-support.ts. Literal expectations (rule 11).
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { ElanStage } from './ElanStage';
import { daemonOf, fakeDaemon, onAVisiblePage } from './ElanStage.browser-test-support';

onAVisiblePage();

let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => { tree!.unmount(); }); tree = undefined; });

test('DESKTOP-SIDE-PANEL-WORK: a chat with no project, in the desktop app, reads the organs and says each start and end as a stage-link line', async () => {
  const ua = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
  Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 Elanous Electron/39.2.0', configurable: true });
  const said: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => { if (typeof args[0] === 'string' && args[0].startsWith('elanous-stage-link ')) said.push(args[0]); else log(...args); };
  try {
    const d = fakeDaemon();
    const daemon = daemonOf(d.client);
    await act(async () => {
      tree = create(<DaemonContext.Provider value={daemon}><ElanStage><p data-chat>conversation</p></ElanStage></DaemonContext.Provider>);
      await new Promise((r) => setTimeout(r, 5));
    });
    // the first read (no organs) is the past; the long-poll then waits on version 0
    expect(d.asked).toEqual(['/v1/work/stage-policy', '/v1/organs', '/v1/organs?after=0&waitMs=25000']);
    const organ = { organ: 'mission-1', title: null, project: 'mission-spec', gen: 1, lastSeq: 2, lastAt: '2026-12-06T09:00:00.000Z', dissolved: false };
    await d.release({ organs: [organ], version: 1 });
    expect(said).toEqual(['elanous-stage-link {"kind":"live","organ":"mission-1"}']);
    await d.release({ organs: [{ ...organ, dissolved: true }], version: 2 });
    expect(said).toEqual(['elanous-stage-link {"kind":"live","organ":"mission-1"}', 'elanous-stage-link {"kind":"dissolved","organ":"mission-1"}']);
    // the chat itself never opened the stage: nobody pressed «Show»
    expect(tree!.root.findAll((n) => typeof n.type === 'string' && n.props['data-elanous-stage-tile'] !== undefined).length).toBe(0);
  } finally {
    console.log = log;
    if (ua) Object.defineProperty(navigator, 'userAgent', ua); else delete (navigator as { userAgent?: string }).userAgent;
  }
});

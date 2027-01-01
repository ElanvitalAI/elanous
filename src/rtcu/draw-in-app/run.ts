// SKYDIVE-DRAWS-IN-AN-APP — one approved drawing: a new file, the hand in it, the picture of the slide. The file is opened, drawn in and left open; it is never saved
// and no other window is touched.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { debug } from '../../debug/log.js';
import { desktopHand, type NativeHandHelper } from '../../graph-runner/capability-providers/computer-use-host-native.js';
import { OUTPUT_CARD_KIND, REPLAY_LABEL, type OutputCard } from '../output-card-types.js';
import { writeBlankSlides } from './blank-slides.js';
import { drawInAppPolicy, type AppDrawing } from './plan.js';

export interface DrawInAppPorts {
  readonly signal: AbortSignal;
  /** Synthetic hand of a scene; the real one is the helper of the desktop app. */
  readonly helper?: () => NativeHandHelper;
  readonly open?: (app: string, file: string) => Promise<void>;
}
const openWith = async (app: string, file: string): Promise<void> => { await promisify(execFile)('/usr/bin/open', ['-b', app, file]); };
const NOTICE = '엘라누스가 그리는 중 · Esc 두 번이면 멈춰요\nElanous is drawing · Esc twice to stop';

const IN_FRONT = 'Another window came to the front, so the hand stopped. Leave Keynote in front, then ask again.';
const WHY: Readonly<Record<string, string>> = {
  permission_screen: 'Allow Screen Recording for Elanous in System Settings, then ask again.',
  permission_accessibility: 'Allow Accessibility for Elanous in System Settings, then ask again.',
  file_not_shown: 'Keynote did not show the new file. Open Keynote once yourself, then ask again.',
  tools_not_found: 'The Shape button of Keynote was not found. Show its toolbar, then ask again.',
  off_target_window: IN_FRONT,
  not_our_file: IN_FRONT,
  shapes_not_found: 'The shapes of Keynote did not open. Ask again.',
};

export async function drawInApp(root: string, drawing: AppDrawing, ports: DrawInAppPorts): Promise<OutputCard> {
  const { app, app_name: name } = drawInAppPolicy, folder = join(root, 'computer-use', 'drawings'), title = `Elanous drawing ${randomUUID().slice(0, 8)}`, file = join(folder, `${title}.pptx`);
  mkdirSync(folder, { recursive: true });
  const started = new Date().toISOString();
  type Result = Awaited<ReturnType<Awaited<ReturnType<typeof desktopHand>>['runDrawing']>>;
  let result: Result;
  try {
    await writeBlankSlides(file);
    ports.signal.throwIfAborted();
    await (ports.open ?? openWith)(app, file);
    result = await (await desktopHand()).runDrawing(root, { drawing, file: title, notice: NOTICE }, { signal: ports.signal, ...(ports.helper ? { helper: ports.helper } : {}) });
  } catch (error) {
    result = { ok: false, reason: ports.signal.aborted ? 'stopped' : 'file_not_shown' };
    if (!ports.signal.aborted) debug.log('rtcu.draw-in-app', 'not-opened', { why: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
  } finally { rmSync(file, { force: true }); } // The program works on its own copy; an empty slide is of no use to anyone.
  const full = 'steps' in result ? result : null, picture = full?.ok ? full.picture : undefined, stopped = ports.signal.aborted || result.reason === 'stopped' || result.reason === 'escape-twice';
  debug.log('rtcu.draw-in-app', picture ? 'drawn' : 'not-drawn', { things: drawing.things.length, steps: full?.steps.length ?? 0, reason: result.reason ?? null });
  const { graph, node } = await (await desktopHand()).handPolicy();
  const what = stopped ? 'You stopped the drawing.' : 'The drawing could not be finished.', humanAction = stopped ? 'What is drawn so far stays in the new Keynote file.' : WHY[result.reason ?? ''] ?? 'What is drawn so far stays in the new Keynote file. Ask again.';
  return {
    kind: OUTPUT_CARD_KIND, status: picture ? 'done' : stopped ? 'failed' : 'needs-human', title: `Draw in ${name}`, app: name, result: picture ? drawing.say : `${what} ${humanAction}`,
    ref: { graph, run: full?.runId ?? title.replace(/\s/gu, '-'), node }, buttons: [], irreversible: [],
    ...(picture ? { picture: { src: `data:image/png;base64,${picture.toString('base64')}`, note: 'It stands in a new Keynote file that is not saved yet. Colors are left out.' } } : {}),
    evidence: { mode: 'supervised-hand', steps: full?.steps.length ?? 0, stepLines: (full?.steps ?? []).map((one) => `${one.verb}: ${one.status}${one.reason ? ` (${one.reason})` : ''}`), frameHashes: [], stopReason: stopped ? 'stopped' : result.reason ?? 'done', startedAt: started, endedAt: new Date().toISOString() },
    replay: { label: REPLAY_LABEL, href: '' }, ...(picture ? {} : { blocked: { what, humanAction } }),
    focus: { before: 'unknown', after: name, changed: true },
  };
}

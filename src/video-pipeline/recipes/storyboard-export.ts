import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { clipName, cutDuration, policy, shots, toEdl, type Shotlist } from '../../kit/atelier-storyboard/shotlist.js';
import { composeStoryboard, renderStoryboard, type StoryboardEdl, type RenderResult } from './hyperframes.js';

/** The exported CMX EDL is the timeline authority; reject divergence from the board. */
export async function renderExportedStoryboard(board: Shotlist, folder: string, command?: StoryboardEdl['run']): Promise<RenderResult> {
  try {
    const edl = readFileSync(join(folder, policy.files.edl), 'utf8');
    if (edl !== toEdl(board)) return { outcome: 'blocked', reason: 'Storyboard EDL does not match the selected shots' };
    const [w, h] = board.brief.aspect.split(':').map(Number);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0)
      return { outcome: 'blocked', reason: 'Invalid storyboard aspect ratio' };
    const scale = policy.long_edge / Math.max(w, h);
    const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
    return await renderStoryboard(composeStoryboard({
      outputDir: folder, width: even(w * scale), height: even(h * scale), run: command,
      shots: shots(board).map((shot, i) => ({
        file: join(folder, clipName(shot, i)),
        kind: shot.capture ? (shot.capture.kind ?? 'capture') : 'generated',
        duration: Math.round(cutDuration(shot) * policy.fps) / policy.fps,
        caption: shot.edits?.subtitle ?? (shot.vo || shot.action),
        color: shot.color,
        colour: shot.edits?.colour,
      })),
    }));
  } catch {
    return { outcome: 'unobserved', reason: 'Could not read storyboard EDL' };
  }
}

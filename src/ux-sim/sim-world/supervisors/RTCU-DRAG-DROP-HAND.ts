// A synthetic drag exercise: no native input is created here. The caller supplies the supervised door.
export interface DragDoor {
  execute(command: { cmd_id: string; line: string }, signal: AbortSignal): Promise<unknown>;
  look(): Promise<{ file: string; folder: string } | null>;
  release(): Promise<void>;
}

export async function dragDropHand(door: DragDoor, options: {
  signal: AbortSignal;
  destination: 'folder' | 'trash' | 'shared';
  confirmed?: boolean;
}): Promise<{ status: 'done' | 'needs-human'; reason: string }> {
  const handoff = (reason: string) => ({ status: 'needs-human' as const, reason });
  if (options.signal.aborted) return handoff('Stopped before the drag');
  if (options.destination !== 'folder' && options.confirmed !== true)
    return handoff('Confirm this irreversible move each time');
  try {
    const result = await door.execute({ cmd_id: 'drag', line: 'drag 1 2 30 40' }, options.signal);
    if (options.signal.aborted) return handoff('Stopped during the drag');
    if (!result || typeof result !== 'object' || (result as { ok?: unknown }).ok !== true)
      return handoff('The drag was not confirmed');
    const observed = await door.look();
    if (options.signal.aborted) return handoff('Stopped before verification');
    if (observed?.file !== 'file' || observed.folder !== 'folder')
      return handoff('The file was not seen in the folder');
    return { status: 'done', reason: 'The file is in the folder' };
  } catch {
    return handoff('The drag or the follow-up look failed');
  } finally {
    if (options.signal.aborted) {
      try { await door.release(); } catch { /* Never claim success after a stop. */ }
    }
  }
}

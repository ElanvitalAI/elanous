import { spawn, type ChildProcess } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import type { StageView } from './runner.js';

export interface PlaybackHandle { stop(): void }
export type StartPlayback = (view: StageView, onError: (message: string) => void) => PlaybackHandle;

/** A live web address opens in the presenter's browser, a backup plays in the video player, anything else is a command. */
export function playbackCommand(view: Pick<StageView, 'show' | 'source'>, file: string, platform: string): { command: string; args: string[] } {
  if (view.show === 'BACKUP') return { command: 'ffplay', args: ['-autoexit', '-fs', resolve(dirname(file), view.source)] };
  if (!/^https?:\/\//i.test(view.source)) return { command: view.source, args: [] };
  if (platform === 'darwin') return { command: 'open', args: [view.source] };
  return platform === 'win32' ? { command: 'rundll32', args: ['url.dll,FileProtocolHandler', view.source] } : { command: 'xdg-open', args: [view.source] };
}

/** The talk file is executable input: live commands run with the presenter's permissions. */
export function systemPlayback(file: string): StartPlayback {
  return (view, onError) => {
    const isUrl = /^https?:\/\//i.test(view.source);
    const { command, args } = playbackCommand(view, file, process.platform);
    let child: ChildProcess;
    try {
      child = spawn(command, args, { shell: view.show === 'LIVE' && !isUrl, stdio: 'ignore', detached: process.platform !== 'win32', cwd: dirname(resolve(file)) });
    } catch (error) { onError(`Playback failed: ${String(error)}`); return { stop() {} }; }
    let stopped = false;
    child.on('error', error => { if (!stopped) onError(`Playback failed: ${error.message}`); });
    child.on('exit', code => { if (!stopped && code !== 0) onError(`Playback exited: ${code ?? 'unknown'}`); });
    return { stop() {
      stopped = true;
      try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGTERM'); else child.kill(); } catch { /* Already exited. */ }
    } };
  };
}

export function createPlayback(start: StartPlayback, onError: (message: string) => void) {
  let active: PlaybackHandle | undefined;
  return {
    show(view: StageView) { active?.stop(); active = start(view, onError); },
    stop() { active?.stop(); active = undefined; },
  };
}

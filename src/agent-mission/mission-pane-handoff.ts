import { ENV_EVENT_PANE, ENV_EVENT_SOCKET, ENV_EVENT_WS } from '../agent-events/protocol.js';
import { sendFrameOverSocket } from '../agent-events/transport.js';
import { DESKTOP_PANE_WS } from '../desktop-overview/pane-events-host.js';
import { DESKTOP_PANE_FRAME_CHARS, type DesktopPaneHandoffFrame, type DesktopPaneHandoffResult } from '../maturity/desktop-pane-handoff.js';

export async function sendMissionPaneHandoff(
  to: string,
  message: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<DesktopPaneHandoffResult> {
  const from = env[ENV_EVENT_PANE];
  const socket = env[ENV_EVENT_SOCKET];
  if (!from || !socket || env[ENV_EVENT_WS] !== DESKTOP_PANE_WS) {
    return { ok: false, error: 'Run this command inside a desktop pane.' };
  }
  if (!message.trim()) return { ok: false, error: 'Handoff message is empty.' };
  const frame: DesktopPaneHandoffFrame = { op: 'desktop-pane-handoff', from, to, message };
  if (JSON.stringify(frame).length >= DESKTOP_PANE_FRAME_CHARS) {
    return { ok: false, error: 'Handoff message is too long.' };
  }
  const answer = await sendFrameOverSocket(socket, frame);
  return answer.exitCode === 0 && answer.message === 'ok'
    ? { ok: true, from, to }
    : { ok: false, error: answer.message };
}

export type SshResult = {
  kind: 'ssh';
  target: 'windows' | 'wsl';
  exitCode: number;
  output: string;
};

export type OnboardingEvent =
  | SshResult
  | { kind: 'wsl-restarted' }
  | { kind: 'pregate'; status: 'PASS' | 'FAIL'; output: string }
  | { kind: 'installed-chat'; prompt: string; reply: string; capture: string };

export function onboardingPassed(events: readonly OnboardingEvent[]): boolean {
  let windowsConnected = false;
  let wslConnected = false;
  let pregatePassed = false;
  let chatCaptured = false;

  for (const event of events) {
    switch (event.kind) {
      case 'ssh': {
        const connected = event.exitCode === 0 && Boolean(event.output.trim());
        if (event.target === 'windows') {
          windowsConnected = connected;
          chatCaptured = false;
        } else {
          wslConnected = connected;
          pregatePassed = false;
        }
        break;
      }
      case 'wsl-restarted':
        wslConnected = false;
        pregatePassed = false;
        break;
      case 'pregate':
        pregatePassed = wslConnected && event.status === 'PASS' && Boolean(event.output.trim());
        break;
      case 'installed-chat':
        chatCaptured = windowsConnected && [event.prompt, event.reply, event.capture].every(value => value.trim());
        break;
    }
  }

  return windowsConnected && wslConnected && pregatePassed && chatCaptured;
}

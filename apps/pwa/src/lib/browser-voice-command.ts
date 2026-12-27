import { createVoiceTranscriptHandler } from '../../../../src/voice/addressee';
import { browserWidgetLine } from './browser-activity';

export type BrowserVoiceResult =
  | { kind: 'browser' }
  | { kind: 'command'; text: string }
  | { kind: 'ignored'; message: string };

// The existing RTCU addressee gate remains the authority. Only a complete,
// addressed browser-open request takes the same wire as the browser widget.
export function createBrowserVoiceRouter(send: (line: string) => void) {
  let desktop = false;
  let result: BrowserVoiceResult;
  const handler = createVoiceTranscriptHandler({
    submit(text) {
      if (desktop && /^(?:(?:please\s+)?open (?:the )?browser(?:\s+please)?|브라우저(?:를)?\s*열어(?:줘|주세요)?)[.!]?$/i.test(text)) {
        send(browserWidgetLine('expand'));
        result = { kind: 'browser' };
      } else result = { kind: 'command', text };
    },
    notify() { result = { kind: 'ignored', message: 'Say “Elanous” followed by your instruction.' }; },
    context() { result = { kind: 'ignored', message: 'Background conversation — no action taken.' }; },
  });
  return (event: Parameters<typeof handler>[0], isDesktop: boolean): BrowserVoiceResult => {
    desktop = isDesktop;
    result = { kind: 'ignored', message: 'No final voice instruction.' };
    handler(event);
    return result;
  };
}

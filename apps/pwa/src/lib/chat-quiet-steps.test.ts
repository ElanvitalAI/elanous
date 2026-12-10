import { describe, expect, test } from 'bun:test';
import { foldPersistedToolMarkers, phaseWords } from './chat-quiet-steps';

describe('quiet chat (DESKTOP-DIRECTOR-CHAT)', () => {
  test('a reloaded answer: tool-call lines and the narration before the last one fold into the steps', () => {
    const folded = foldPersistedToolMarkers('Checking the board.\n🔧 Bash\n🔧 Bash\nNow the mail.\n🔧 Read\n![kpi](https://x/kpi.png)\n\nLanded 11/h.');
    expect(folded).toEqual({ prior: 'Checking the board.\n🔧 Bash\n🔧 Bash\nNow the mail.\n🔧 Read', final: '![kpi](https://x/kpi.png)\n\nLanded 11/h.', steps: 3 });
  });
  test('no marker → the text is the answer · a marker inside a sentence is prose · [tool_use] counts', () => {
    expect(foldPersistedToolMarkers('Use 🔧 Bash to run it.')).toBe(null);
    expect(foldPersistedToolMarkers('[tool_use]\nDone.')).toEqual({ prior: '[tool_use]', final: 'Done.', steps: 1 });
    // a code example that shows a marker line is not a tool call
    expect(foldPersistedToolMarkers('Example:\n```\n🔧 Bash\n[tool_use]\n```\nThat is the stored form.')).toBe(null);
    expect(foldPersistedToolMarkers('Example:\n```\n```not-close\n🔧 Bash\n```\nEnd.')).toBe(null);
    expect(foldPersistedToolMarkers('Indented code:\n\n    🔧 Bash\n    [tool_use]\n\nEnd.')).toBe(null);
  });
  test('progress reads as a phase, never a raw tool name', () => {
    expect(phaseWords(undefined)).toBe('Thinking');
    expect(phaseWords('Bash')).toBe('Running a command');
    expect(phaseWords('WebFetch')).toBe('Browsing');
    expect(phaseWords('mcp__x__y')).toBe('Working');
  });
});

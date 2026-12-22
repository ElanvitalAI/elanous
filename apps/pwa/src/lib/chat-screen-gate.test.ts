import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseScreenCommand } from './chat-screen-gate';

const HERE = dirname(fileURLToPath(import.meta.url));

describe('chat screen gate · command parsing', () => {
  test('a typed :screen line names the app and the task', () => {
    expect(parseScreenCommand(':screen Pages: make the cover title bold'))
      .toEqual({ app: 'Pages', say: 'make the cover title bold', irreversible: [] });
  });

  test('irreversible verbs are listed once, lower-cased', () => {
    expect(parseScreenCommand(':screen Finder: Delete the old files, delete the rest')?.irreversible).toEqual(['delete']);
  });

  test('ordinary chat and a bare «App: task» line typed by hand are not screen tasks', () => {
    expect(parseScreenCommand('what is the weather')).toBeNull();
    expect(parseScreenCommand('Notes: new note')).toBeNull();
  });

  test('a voice transcript must explicitly address the screen agent', () => {
    expect(parseScreenCommand('Notes: new note', 'voice')).toBeNull();
    expect(parseScreenCommand(':screen Notes: new note', 'voice')).toEqual({ app: 'Notes', say: 'new note', irreversible: [] });
  });
});

describe('ChatInput · screen gate wiring', () => {
  const source = readFileSync(join(HERE, '../components/chat/ChatInput.tsx'), 'utf8');
  test('submit hands screen tasks to the gate and Esc goes to the gate while a run is active', () => {
    expect(source).toContain('screenGate.submit({ text: trimmed');
    expect(source).toContain("e.key === 'Escape' && screenGate?.running()");
    expect(source).toContain('await submitDictatedScreenTask(screenGate, text, valueRef.current)');
  });
});

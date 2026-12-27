import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractConjoinedFillValues, hasConcreteFillValues, parseFillRequest, parseNotepadRequest, parseScreenCommand } from './chat-screen-gate';

const HERE = dirname(fileURLToPath(import.meta.url));

describe('chat screen gate · command parsing', () => {
  test('a typed :screen line names the app and the task', () => {
    expect(parseScreenCommand(':screen Pages: make the cover title bold'))
      .toEqual({ app: 'Pages', say: 'make the cover title bold', irreversible: [] });
  });

  test('irreversible verbs are listed once, lower-cased', () => {
    expect(parseScreenCommand(':screen Finder: Delete the old files, delete the rest')?.irreversible).toEqual(['delete']);
  });

  test('Korean irreversible steps are detected for confirmation', () => {
    expect(parseScreenCommand(':screen Finder: 파일을 삭제하고 메시지를 보내줘')?.irreversible).toEqual(['삭제', '보내']);
    expect(parseScreenCommand(':screen Shop: 결제하고 주문을 제출해 줘')?.irreversible).toEqual(['결제', '제출']);
    expect(parseScreenCommand(':screen Notes: 메모를 읽어줘')?.irreversible).toEqual([]);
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

test('plain Notepad requests require explicit content and an affirmative save', () => {
  expect(parseNotepadRequest('메모장에 이 글을 적어 저장해 줘')).toBeNull();
  expect(parseNotepadRequest('메모장에 "안녕"을 적어 저장해 줘')).toEqual({ app: 'Notepad', say: 'type "안녕" and save', irreversible: [] });
  expect(parseNotepadRequest('메모장 열어서 안녕이라고 써 줘')).toEqual({ app: 'Notepad', say: 'type "안녕"', irreversible: [] });
  expect(parseNotepadRequest('메모장을 열고 "좋은 아침"이라고 적어서 저장해 줘')).toEqual({ app: 'Notepad', say: 'type "좋은 아침" and save', irreversible: [] });
  for (const text of ['메모장 열어 줘', '메모장 열어서 안녕이라고 쓰지 마', '메모장 열어서 이 글을 써 줘']) expect(parseNotepadRequest(text)).toBeNull();
  expect(parseNotepadRequest('Write "hello" in Notepad and save it')).toEqual({ app: 'Notepad', say: 'type "hello" and save', irreversible: [] });
  for (const text of ['메모장에 이 글을 적어 저장하지 마', '메모장에 ""을 적어 저장해 줘', '메모장에 "안녕"을 적어 저장하지 마', 'Write "hello" in Notepad and do not save it', '메모장에 "한\n줄"을 적어 저장해 줘']) expect(parseNotepadRequest(text)).toBeNull();
});

describe('plain request to fill Excel', () => {
  test('recognizes concrete conjunction lists without commas', () => {
    const ko = '엑셀에 사과와 배와 포도를 입력해 줘';
    const en = 'Type apples and pears into Excel';
    expect(extractConjoinedFillValues(ko)).toEqual(['사과', '배', '포도']);
    expect(extractConjoinedFillValues(en)).toEqual(['apples', 'pears']);
    expect(extractConjoinedFillValues('엑셀에 사과하고 배를 입력해 줘')).toEqual(['사과', '배']);
    for (const text of [ko, en]) {
      expect(hasConcreteFillValues(text)).toBe(true);
      expect(parseFillRequest(text)?.say).toBe(text);
    }
    for (const text of ['엑셀에 표를 채워 줘', '엑셀에 표를 채워 줘:', 'Fill the table in Excel:', 'Fill the table and save it in Excel', 'Type and into Excel', '엑셀에 사과와 입력해 줘']) {
      expect(extractConjoinedFillValues(text)).toBeNull();
      expect(parseFillRequest(text)).toBeNull();
    }
  });
  test('needs Excel, a fill word and at least one value; the planner decides the rest', () => {
    expect(parseFillRequest(' 이 표를 엑셀에 채워 줘: 사과 3 ')).toEqual({ app: 'EXCEL', say: '이 표를 엑셀에 채워 줘: 사과 3', irreversible: [] });
    expect(parseFillRequest('Put this into Excel: a 1')?.app).toBe('EXCEL');
    expect(parseFillRequest('엑셀에 사과, 배, 포도를 입력해 줘')?.app).toBe('EXCEL');
    expect(parseFillRequest('엑셀에 명단 입력하고 저장해 줘: 9시')?.app).toBe('EXCEL');
    for (const text of ['엑셀이 안 열려', '사과 3개 넣어 줘', '엑셀에 표를 채워 줘', 'I excel at 3 sports', ':screen EXCEL: type "3"', `엑셀에 채워 줘 1${'x'.repeat(4000)}`]) expect(parseFillRequest(text)).toBeNull();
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

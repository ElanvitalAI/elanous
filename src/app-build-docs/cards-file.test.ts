import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildBoundedInterviewCard, runBoundedInterview } from '../graph-runner/app-build/bounded-interview.js';
import { handleAppUndo, writeDesignCards } from './cards-file.js';
import { questionSet } from '../app-questions/questions.js';

let inheritedRuntimeRoot: string | undefined;
beforeAll(() => {
  inheritedRuntimeRoot = process.env.ELANOUS_RUNTIME_ROOT;
  process.env.ELANOUS_RUNTIME_ROOT = resolve(import.meta.dir, '../..');
});
afterAll(() => {
  if (inheritedRuntimeRoot === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
  else process.env.ELANOUS_RUNTIME_ROOT = inheritedRuntimeRoot;
});

test('writes actual selected answers and redacts links, credentials and unsafe addresses', async () => {
  const project = mkdtempSync(join(tmpdir(), 'design-cards-'));
  try {
    const card = buildBoundedInterviewCard({ ask: 'Make an app', assumptions: [{ statement: 'assumed: local storage', source: 'assumed' }],
      questions: [{ id: 'storage', prompt: 'Where to store data?', recommendedOptionId: 'local', options: [
        { id: 'local', label: 'Local' }, { id: 'other', label: 'Other' },
      ] }] });
    const result = await runBoundedInterview({ ask: 'Make an app', card,
      askUser: async () => ({ kind: 'answered', selectedOptions: { storage: 'other' } }) });
    expect(writeDesignCards(project, { card: result.card, selections: result.selections,
      assumptions: [{ statement: 'assumed: see https://private.invalid/?credential=example', source: 'assumed' }],
      preview: 'http://100.64.0.2:4321', live: 'https://app--owner.elanous.app', undo: true })).toBe(true);
    const file = join(project, '.elanous', 'design', 'cards.json');
    const contents = readFileSync(file, 'utf8');
    const doc = JSON.parse(contents);
    expect(doc.questions.asked).toEqual([{ question: 'Where to store data?', answer: 'Other' }]);
    expect(doc.questions.assumed).toEqual([{ statement: 'assumed: see [address omitted]', reason: 'No reason was recorded.' }]);
    expect(doc.app).toEqual({ preview: 'http://100.64.0.2:4321', live: 'https://app--owner.elanous.app', undo: true });
    expect(contents).not.toContain('credential=example');
    expect(writeDesignCards(project, { preview: 'https://public.invalid/path?signature=example', live: 'https://app--owner.elanous.app/?signed=example' })).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf8')).app).toEqual({});
  } finally { rmSync(project, { recursive: true, force: true }); }
});

test('design card includes active conditional answer and omits inactive answer', async () => {
  const project = mkdtempSync(join(tmpdir(), 'design-cards-conditional-'));
  try {
    const previousRoot = process.env.ELANOUS_RUNTIME_ROOT;
    let card: ReturnType<typeof buildBoundedInterviewCard>;
    process.env.ELANOUS_RUNTIME_ROOT = resolve(import.meta.dir, '../..');
    try {
      // Preserve coverage for cards persisted with the former policy vocabulary.
      const legacy = questionSet('Build a booking app');
      const questions = [...legacy.questions, ...legacy.conditional.map(question => ({
        ...question, prompt: 'How many people at once?', options: question.options.map(option => option.id === 'burst' ? { ...option, label: 'A sudden rush' } : option),
      }))];
      card = buildBoundedInterviewCard({ ask: 'Build a booking app', assumptions: [], questions });
    }
    finally {
      if (previousRoot === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
      else process.env.ELANOUS_RUNTIME_ROOT = previousRoot;
    }
    const path = join(project, '.elanous', 'design', 'cards.json');
    const active = await runBoundedInterview({ ask: 'Build a booking app', card,
      askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'public', crowd: 'burst' } }) });
    expect(writeDesignCards(project, { card: active.card, selections: active.selections })).toBe(true);
    expect(JSON.parse(readFileSync(path, 'utf8')).questions.asked).toContainEqual({ question: 'How many people at once?', answer: 'A sudden rush' });
    const inactive = await runBoundedInterview({ ask: 'Build a booking app', card,
      askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'link', crowd: 'burst' } }) });
    expect(writeDesignCards(project, { card: inactive.card, selections: inactive.selections })).toBe(true);
    expect(JSON.parse(readFileSync(path, 'utf8')).questions.asked.some((row: { question: string }) => row.question === 'How many people at once?')).toBe(false);
  } finally { rmSync(project, { recursive: true, force: true }); }
});

test('design card writes current sheet conditional answers only when active', async () => {
  const project = mkdtempSync(join(tmpdir(), 'design-cards-current-'));
  try {
    const ask = 'Build a booking app';
    const card = buildBoundedInterviewCard({ ask, assumptions: [] });
    const active = await runBoundedInterview({ ask, card, askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'everyone', concurrency: 'surge' } }) });
    expect(writeDesignCards(project, { card, selections: active.selections })).toBe(true);
    const path = join(project, '.elanous', 'design', 'cards.json');
    expect(JSON.parse(readFileSync(path, 'utf8')).questions.asked).toContainEqual({ question: 'How many people will use it at once?', answer: 'A sudden surge' });
    const inactive = await runBoundedInterview({ ask, card, askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'link', concurrency: 'surge' } }) });
    expect(writeDesignCards(project, { card, selections: inactive.selections })).toBe(true);
    expect(JSON.parse(readFileSync(path, 'utf8')).questions.asked.some((row: { question: string }) => row.question === 'How many people will use it at once?')).toBe(false);
  } finally { rmSync(project, { recursive: true, force: true }); }
});

test('accepts private live endpoints but refuses public or signed addresses', () => {
  const project = mkdtempSync(join(tmpdir(), 'design-cards-address-'));
  try {
    const path = join(project, '.elanous', 'design', 'cards.json');
    for (const live of ['http://100.64.0.2:4321', 'http://127.0.0.1:4321', 'http://192.168.1.2:4321']) {
      expect(writeDesignCards(project, { live })).toBe(true);
      expect(JSON.parse(readFileSync(path, 'utf8')).app.live).toBe(live);
    }
    for (const live of ['http://8.8.8.8:4321', 'https://public.invalid', 'http://100.64.0.2:4321/?signature=x',
      'http://100.64.0.2:4321/path', 'http://user:pass@100.64.0.2:4321']) {
      expect(writeDesignCards(project, { live })).toBe(true);
      expect(JSON.parse(readFileSync(path, 'utf8')).app.live).toBeUndefined();
    }
  } finally { rmSync(project, { recursive: true, force: true }); }
});

test('retains the recorded rationale for an assumed recommended answer', async () => {
  const project = mkdtempSync(join(tmpdir(), 'design-cards-reason-'));
  try {
    const card = buildBoundedInterviewCard({ ask: 'Make a list', assumptions: [], questions: [{
      id: 'storage', prompt: 'Where to store data?', recommendedOptionId: 'local', options: [
        { id: 'local', label: 'Local', rationale: 'Works without a network.' }, { id: 'remote', label: 'Remote' },
      ],
    }] });
    const answer = await runBoundedInterview({ ask: 'Make a list', card });
    expect(writeDesignCards(project, { card: answer.card, selections: answer.selections, assumptions: answer.resolvedAssumptions })).toBe(true);
    const doc = JSON.parse(readFileSync(join(project, '.elanous', 'design', 'cards.json'), 'utf8'));
    expect(doc.questions.assumed).toEqual([{ statement: 'assumed: Where to store data? -> Local', reason: 'Works without a network.' }]);
    expect(writeDesignCards(project, { card: answer.card, selections: answer.selections, assumptions: [{ source: 'assumed', statement: 'assumed: Interview choice: Where to store data? -> Local' }] })).toBe(true);
    const planningDoc = JSON.parse(readFileSync(join(project, '.elanous', 'design', 'cards.json'), 'utf8'));
    expect(planningDoc.questions.assumed).toEqual([{ statement: 'assumed: Interview choice: Where to store data? -> Local', reason: 'Works without a network.' }]);
  } finally { rmSync(project, { recursive: true, force: true }); }
});

test('concurrent repeated snapshots survive an interrupted temporary write', async () => {
  const project = mkdtempSync(join(tmpdir(), 'design-cards-race-'));
  try {
    const directory = join(project, '.elanous', 'design');
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, '.cards-interrupted.tmp'), '{broken');
    const module = new URL('./cards-file.ts', import.meta.url).href;
    const program = `import { writeDesignCards } from ${JSON.stringify(module)}; for (let i=0; i<30; i++) if (!writeDesignCards(process.argv[1], {preview:'http://100.64.0.2:4321', live:'https://app--owner.elanous.app', undo:true})) process.exit(1);`;
    const first = Bun.spawn([process.execPath, '-e', program, project], { stdout: 'ignore', stderr: 'pipe' });
    const second = Bun.spawn([process.execPath, '-e', program, project], { stdout: 'ignore', stderr: 'pipe' });
    expect(await Promise.all([first.exited, second.exited])).toEqual([0, 0]);
    expect(JSON.parse(readFileSync(join(directory, 'cards.json'), 'utf8'))).toEqual({
      questions: { asked: [], assumed: [] },
      app: { preview: 'http://100.64.0.2:4321', live: 'https://app--owner.elanous.app', undo: true },
    });
    expect(readFileSync(join(directory, '.cards-interrupted.tmp'), 'utf8')).toBe('{broken');
  } finally { rmSync(project, { recursive: true, force: true }); }
});

test('the undo event calls rollback with its safe question and ignores other events', async () => {
  const questions: string[] = [];
  const event = new CustomEvent('elanous:app-undo', { detail: { question: 'Restore version 2?' } });
  expect(await handleAppUndo(event, question => { questions.push(question); })).toBe(true);
  expect(questions).toEqual(['Restore version 2?']);
  expect(await handleAppUndo(new Event('other'), () => undefined)).toBe(false);
  expect(await handleAppUndo(new CustomEvent('elanous:app-undo', { detail: { question: 'https://secret.invalid/?token=x' } }), () => undefined)).toBe(true);
  expect(questions).toEqual(['Restore version 2?']);
});

test('a missing project or a symlinked design folder is refused', () => {
  const project = mkdtempSync(join(tmpdir(), 'design-cards-'));
  try {
    symlinkSync(tmpdir(), join(project, '.elanous'));
    expect(writeDesignCards(project, {})).toBe(false);
    expect(writeDesignCards(join(project, 'missing'), {})).toBe(false);
  } finally { rmSync(project, { recursive: true, force: true }); }
});

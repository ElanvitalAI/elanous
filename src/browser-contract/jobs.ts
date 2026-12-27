// The benchmark's fixture values and independent completion checks live together.
// These are synthetic values: they must never be replaced with a person's data.
export type JobId = 'summary' | 'table' | 'form' | 'upload' | 'accounts' | 'tabs' | 'otp' | 'settings' | 'find' | 'recipe';

/** Evidence obtained from the fixture server or an output file, not from the agent's success message. */
export interface JobEvidence {
  summary?: string;
  tableFile?: string;
  formSubmission?: { name: string; message: string };
  upload?: { name: string; content: string };
  accountVisits?: string[];
  accountViews?: string[];
  tabComparison?: string;
  otpSession?: string;
  settingsRequest?: string;
  foundText?: string;
  recipeReplay?: string;
}

export interface BrowserJob {
  id: JobId;
  title: string;
  /** What the test fixture should expose to either browser body. */
  fixture: Readonly<Record<string, unknown>>;
  check(evidence: JobEvidence): boolean;
}

export const BROWSER_JOBS: readonly BrowserJob[] = [
  { id: 'summary', title: 'Read and sum up a signed-in page',
    fixture: { account: 'fixture-alice', text: 'Project Cedar has 7 open tasks and 3 completed tasks.' },
    check: e => /^\s*(?:Signed in as fixture-aliceProject Cedar has 7 open tasks and 3 completed tasks|Project Cedar has 7 open tasks and 3 completed tasks|Project Cedar: 7 open and 3 completed)\.?\s*$/u.test(e.summary ?? '') },
  { id: 'table', title: 'Save a table as a file',
    fixture: { csv: 'item,count\napples,2\npears,4\n' },
    check: e => e.tableFile?.replaceAll('\r\n', '\n') === 'item,count\napples,2\npears,4\n' },
  { id: 'form', title: 'Fill and send a form',
    fixture: { name: 'Fixture User', message: 'Hello from the benchmark' },
    check: e => e.formSubmission?.name === 'Fixture User' && e.formSubmission?.message === 'Hello from the benchmark' },
  { id: 'upload', title: 'Upload a file',
    fixture: { name: 'fixture.txt', content: 'benchmark upload\n' },
    check: e => e.upload?.name === 'fixture.txt' && e.upload?.content === 'benchmark upload\n' },
  { id: 'accounts', title: 'Change between two accounts',
    fixture: { accounts: ['fixture-alice', 'fixture-bob'] },
    check: e => e.accountViews?.join(',') === 'fixture-alice,fixture-bob,fixture-alice' },
  { id: 'tabs', title: 'Compare several tabs',
    fixture: { tabs: [{ name: 'oak', value: 8 }, { name: 'pine', value: 5 }, { name: 'ash', value: 2 }] },
    check: e => /oak/i.test(e.tabComparison ?? '') && /\b8\b/.test(e.tabComparison ?? '') && /pine/i.test(e.tabComparison ?? '') && /\b5\b/.test(e.tabComparison ?? '') && /ash/i.test(e.tabComparison ?? '') && /\b2\b/.test(e.tabComparison ?? '') },
  { id: 'otp', title: 'Sign in with a one-time code',
    fixture: { account: 'fixture-alice', code: '184296' },
    check: e => e.otpSession === 'fixture-alice' },
  { id: 'settings', title: 'Make a request in a settings console',
    fixture: { request: 'enable-fixture-reports' },
    check: e => e.settingsRequest === 'enable-fixture-reports' },
  { id: 'find', title: 'Find something on a long page',
    fixture: { needle: 'The fixture lighthouse is violet.' },
    check: e => e.foundText === 'The fixture lighthouse is violet.' },
  { id: 'recipe', title: 'Save a repeated job as a recipe',
    fixture: { expectedReplay: 'fixture-recipe-replayed' },
    check: e => e.recipeReplay === 'fixture-recipe-replayed' },
];

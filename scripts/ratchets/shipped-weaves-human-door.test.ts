// OUR-WEAVES-ASK-BEFORE-THEY-PUBLISH — a member's weave with an outside step and no person before it is refused at launch. A weave we ship is not:
// this list is what holds ours. A new one that would be refused turns this red, so the exception cannot grow in silence.
import { expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { lintWeaveHumanDoors } from '../../src/graph-v2/schema.js';

const repo = resolve(import.meta.dir, '../..');
/** The weave, the steps it runs without an ask, and why that is right. */
const KNOWN: Readonly<Record<string, readonly [steps: string, why: string]>> = {
  'graphs/demo/design-one-line/design-one-line.yaml': ['show-cards', 'shows the drafts to the person who asked, before the pick'],
  'graphs/journey/ta-journey.yaml': ['derail-repair', 'the repair turn of a task agent inside its own work folder'],
  'graphs/units/web-app.yaml': ['execute', 'builds inside the work folder; the caller asks before anything goes out'],
  'graphs/work/ops-action.yaml': ['execute', 'one operations step of an order that was allowed before it started (grid/ops-step.ts)'],
  'plugins/absorb/graph/absorb-brief.yaml': ['notify-brief-hold, notify', 'tells the owner the result of the owner\'s own order'],
  'plugins/absorb/graph/absorb-build.yaml': ['simulate', 'a trial that publishes nothing'],
  'plugins/app-publish-preview/graph/app-publish-preview.yaml': ['preview, require-link, preview-link', 'the preview and its link come before the ask; the publish comes after it'],
  'plugins/app-publish-preview/graph/app-publish-rollback.yaml': ['undo, notify', 'takes back the member\'s own publish, on the member\'s own order'],
  'plugins/release-win-smoke/graphs/release-win-smoke.yaml': ['install, version, capture', 'tries our release on our test PC'],
  'plugins/web-build-template/graph/web-build-template.yaml': ['preview, preview-link', 'the preview and its link come before the ask; the publish comes after it'],
};

function unasked(root: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const top of ['graphs', 'plugins']) for (const name of readdirSync(join(root, top), { recursive: true }) as string[]) {
    if (!/\.ya?ml$/u.test(name) || name.includes('node_modules')) continue;
    const text = readFileSync(join(root, top, name), 'utf8');
    if (!text.includes('elanous.dev/graph/v2')) continue;
    const issues = lintWeaveHumanDoors(text);
    if (issues.length) found[`${top}/${name.replaceAll('\\', '/')}`] = issues.map(issue => issue.path.replace(/^nodes\./u, '')).join(', ');
  }
  return found;
}

test('every shipped weave with an outside step before an ask is on the list, with its steps and a reason', () => {
  expect(unasked(repo)).toEqual(Object.fromEntries(Object.entries(KNOWN).map(([file, [steps]]) => [file, steps])));
  for (const [, why] of Object.values(KNOWN)) expect(why.length).toBeGreaterThan(20);
}, 60_000);

test('the publish of our two publishing weaves is never on the list', () => {
  for (const [steps] of Object.values(KNOWN)) expect(steps.split(', ').some(step => step === 'promote' || step === 'app-publish')).toBe(false);
});

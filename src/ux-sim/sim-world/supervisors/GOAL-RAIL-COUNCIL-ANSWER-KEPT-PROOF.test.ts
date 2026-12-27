import { expect, test } from 'bun:test';
import { landingPolicy } from '../../../loops/rail-landing-policy.js';
import { mainCheck, scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';

const SECRET = 'src/secret/codex-cli-mirror.ts';
const p = landingPolicy(), due = p.spacing_min;

for (const answer of ['approve', 'timeout'] as const) test('main keeps moving while the council is asked · ' + (answer === 'approve' ? 'approve still installs the asked range' : 'a timeout installs no security file'), async () => {
  const s = scene();
  s.land(0, SECRET);
  await s.tick(due);
  const [card] = s.ledger.list({ status: 'open' });
  expect(s.ledger.show(card!.id).scqa.c).toContain(SECRET);
  const asked = s.main();
  s.land(due + 1);
  await s.tick(due + 2);
  s.land(due + 3, 'src/auth/access.ts');
  await s.tick(due + 4);
  expect(s.ledger.list({ status: 'open' }).map(c => c.id)).toEqual([card!.id]); // one question, not one per landing
  if (answer === 'approve') s.ledger.decide(card!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read ' + SECRET);
  await s.tick(answer === 'approve' ? due + 5 : due + p.council.deadline_min);
  expect(s.decisions()).toEqual(answer === 'approve' ? ['council-approve'] : []); // RAIL-SECURITY-CARD-ASKS-AGAIN: no answer is no approval
  expect(s.calls.map(c => c.sha)).toEqual(answer === 'approve' ? [asked] : []); // the tail nobody was asked about waits
}, 60000);

test('the question names the newest GREEN commit, and that commit is what gets installed', async () => {
  const s = scene(0, false);
  s.land(0, SECRET);
  const green = s.main();
  s.land(1, 'src/auth/access.ts');
  await s.tick(due + 1);
  expect(s.ledger.list({ status: 'open' })).toEqual([]); // nothing is GREEN yet: nothing could be installed
  mainCheck(s.dir, 'green', green);
  await s.tick(due + 3);
  const [card] = s.ledger.list({ status: 'open' });
  expect(card!.title).toContain(green.slice(0, 12));
  expect(s.ledger.show(card!.id).scqa.c).not.toContain('src/auth/access.ts');
  mainCheck(s.dir, 'green', s.main());
  s.ledger.decide(card!.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read ' + SECRET);
  await s.tick(due + 5);
  expect(s.calls.map(c => c.sha)).toEqual([green]);
}, 60000);

test('a GREEN part without risk installs at once while the risky tail waits', async () => {
  const s = scene(0, false);
  s.land(0);
  const green = s.main();
  s.land(1, SECRET);
  mainCheck(s.dir, 'green', green);
  await s.tick(due + 1);
  expect(s.decisions()).toEqual(['auto']);
  expect(s.calls.map(c => c.sha)).toEqual([green]);
  expect(s.ledger.list({ status: 'open' })).toEqual([]);
}, 60000);

test('after a reject the same reason waits until the next regular question', async () => {
  const s = scene();
  s.land(0, SECRET);
  await s.tick(due);
  const [first] = s.ledger.list({ status: 'open' });
  s.land(due + 1);
  s.ledger.decide(first!.id, 'b', { kind: 'auto', agent: 'OP', delegation: 'simulation' });
  await s.tick(due + 2);
  expect(s.decisions()).toEqual(['reject']);
  await s.tick(due + 4);
  expect(s.ledger.list({ status: 'open' })).toHaveLength(0);
  await s.tick(2 * due);
  const open = s.ledger.list({ status: 'open' });
  expect(open).toHaveLength(1);
  expect(open[0]!.id).not.toBe(first!.id);
  expect(s.calls).toEqual([]);
}, 60000);

// RAIL-ASKS-AFTER-ROLLBACK (12-23): the approved commit could not be installed on HQ and was rolled back. The repair landed, and nobody could be asked about it.
test('an approved commit that was rolled back lets go of the question, and the repair gets its own', async () => {
  const s = scene();
  const approve = (id: string, m: number) => { s.ledger.decide(id, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read ' + SECRET); return s.tick(m); };
  s.land(0);
  await s.tick(due);
  s.info.commit = s.main(); s.info.installedAt = new Date(Date.UTC(2026, 11, 19, 0, due)).toISOString();
  const first = s.calls.length, t = 2 * due + 1;
  expect(first).toBe(1);
  s.land(due + 1, SECRET);
  const bad = s.main();
  await s.tick(t);
  const card = s.ledger.list({ status: 'open' })[0]!.id;
  s.ledger.decide(card, 'a', { kind: 'auto', agent: 'OP', delegation: 'simulation' }, 'read ' + SECRET);
  await s.tick(t + 1, { hqFail: 'the checkout is dirty' });
  expect(s.calls).toHaveLength(first);
  await s.tick(t + 3);
  expect(s.ledger.list({ status: 'open' })).toEqual([]); // the same commit is not asked about again
  s.land(t + 4); // the repair, with no security file of its own
  await s.tick(t + 5);
  const next = s.ledger.list({ status: 'open' })[0]!;
  expect(next.id).not.toBe(card);
  expect(next.title).toContain(s.main().slice(0, 12));
  expect(s.ledger.show(next.id).scqa.c).toContain(SECRET);
  expect(s.calls).toHaveLength(first); // nothing installs before the new answer
  await approve(next.id, t + 6);
  expect(s.calls.slice(first).map(c => c.sha)).toEqual([s.main()]);
  expect(s.main()).not.toBe(bad);
}, 90000);

// RAIL-COUNCIL-SEES-LOGIN-FILES: D-20261222-02 listed three security files; two more in the same range were found only by reading it by hand.
for (const file of ['src/agent-mission/codex-cli-home.ts', 'graphs/policies/security-review.yaml', 'src/acp/codex-auth.ts', 'src/nexus/api/outbound-tokens.ts'])
  test('a file that picks an account or decides who reviews asks the council · ' + file, async () => {
    const s = scene();
    s.land(0, file);
    await s.tick(due);
    const [card] = s.ledger.list({ status: 'open' });
    expect(s.ledger.show(card!.id).scqa.c).toContain(file);
    expect(s.calls).toEqual([]);
  }, 60000);

test('a design token is not a login token', async () => {
  const s = scene();
  s.land(0, 'src/design/css-root-tokens.ts');
  await s.tick(due);
  expect(s.decisions()).toEqual(['auto']);
}, 60000);

// INSTALL-GATE-DESKTOP-SECURITY-FILES: the files of #51488 and #51489, which went out on 12-23 without a question, and one of each other kind.
for (const file of ['apps/desktop/src/browser-pane.ts', 'apps/desktop/src/supervised-hand.ts', 'src/rtcu/approved-window.ts', 'src/rtcu/screen-entry.ts',
  'apps/desktop/src/native-hand-win.ps1', 'src/nexus/api/merge-approvals.ts', 'apps/desktop/src/win-sign-update.ts'])
  test('desktop security: a vault page, input on the screen or an update signature asks the council · ' + file, async () => {
    const s = scene();
    s.land(0, file);
    await s.tick(due);
    const [card] = s.ledger.list({ status: 'open' });
    expect(s.ledger.show(card!.id).scqa.c).toContain(file);
    expect(s.calls).toEqual([]);
  }, 60000);

test('desktop security: a layout file does not ask', async () => {
  const s = scene();
  s.land(0, 'apps/desktop/src/browser-pane-layout.ts');
  await s.tick(due);
  expect(s.decisions()).toEqual(['auto']);
}, 60000);

test('desktop security: every file the list names exists, so a rename cannot silently leave it', () => {
  const result = Bun.spawnSync(['git', 'ls-files', 'apps', 'src']);
  expect(result.exitCode).toBe(0);
  const files = result.stdout.toString().split('\n');
  const named = p.risky.security4_extra!.filter(g => !g.startsWith('{') && !g.includes('**/*') && /^(apps|src)\//.test(g)).flatMap(g => {
    const braces = /\{(.*)\}/.exec(g);
    return braces ? braces[1]!.split(',').map(n => g.replace(braces[0], n)) : [g];
  });
  expect(named).toContain('apps/desktop/src/browser-pane.ts');
  expect(named).toContain('apps/desktop/src/supervised-hand.ts');
  expect(named).toContain('apps/desktop/src/win-sign-update.ts');
  expect(named.filter(g => !files.some(f => new Bun.Glob(g).match(f)))).toEqual([]);
});

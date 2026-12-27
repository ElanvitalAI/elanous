// RTCU-DESKTOP-SCENARIO-SUITE — the scene. Test universe = recorded screens (one JSON per OS × flow under ctx.universeRoot) and a
// fake vault, fed through the shipped suite runner (runDesktopScenarioSuite → the ledger of flow receipts ⊕ one gate table).
//   U1  a synthetic release candidate (cut sha) → 10 flows × Windows · macOS = 20 flow-receipt rows ⊕ 1 gate-table row in the ledger
//       (one flow failing: the other 19 still pass, the table names the failed flow and the last frame hash)
//   E1  a flow that throws → fail row, the rest continue · no host for an OS → its 10 rows are «missing» (verdict missing, no pass) ·
//       login = vault injection only (the screen never sees the credential, a failed injection → needs-human) · menu entries are
//       judged against the OS's own declaration · the same cut again appends new rows (the old lines stay byte-identical)
//   C1  declaration: a typing step, a credential key, vault_login without `credential: vault` are refused
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { createRun, markDone, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { desktopAtCut, readLedger, DESKTOP_SCENARIO_LEDGER, loadSuite, menuEntriesFor, parseSuite, runDesktopScenarioSuite, type FlowReceipt, type Screen, type Vault } from '../../../land-graph/desktop-scenario-suite.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SUITE_YAML = resolve(import.meta.dir, '../../../../graphs/policies/desktop-scenarios/suite.yaml');
const SECRET = 'S3CR3T-vault-only-literal';
const USERNAME = 'scene-account-alex-4826';
const FAIL_FRAME_HASH = '9314dff5986d4d4f85528b721970e72cdac32cc8355525bc0d026335bb0940bf'; // sha256('LAST-FRAME-darwin-auto-update-offer')
const FLOWS = ['atelier-3d-card', 'auto-update', 'chat-turn', 'first-run', 'first-run-korean-name', 'login', 'menu-two-level', 'press-icon-while-open', 'right-browser', 'wsl'];
const AT = () => new Date('2026-12-21T00:00:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-DESKTOP-SCENARIO-SUITE',
  title: 'Desktop scenario suite: ten first-class flows x Windows and macOS per release candidate -> 20 receipts and one gate table',
  async run(ctx) {
    const diffs: string[] = [];
    const expectEq = (what: string, got: unknown, want: unknown) => {
      if (JSON.stringify(got) !== JSON.stringify(want)) diffs.push(`${what}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
    };
    const suite = loadSuite();

    // Test universe: recorded screen steps and observed menu snapshots; vault stays separate.
    const rec = join(ctx.universeRoot, 'recordings');
    const tape = {
      'first-run': ['launch', 'first-window', 'no-wsl'], login: ['open-sign-in', 'signed-in'],
      'chat-turn': ['composer', 'send', 'answer'], 'right-browser': ['open', 'pane', 'close'],
      'atelier-3d-card': ['open-work', 'card'], 'auto-update': ['launch-a', 'offer', 'restart-b'],
    };
    for (const [os, wsl] of Object.entries({ win32: ['add', 'back'], darwin: ['chat'] })) {
      mkdirSync(join(rec, os), { recursive: true });
      for (const [flow, keys] of Object.entries({ ...tape, wsl,
        'first-run-korean-name': ['launch', 'account-question', 'no-failed-step', 'eln-in-terminal', 'eln-answers'],
        'press-icon-while-open': ['launch', 'first-window', 'other-window', 'other-in-front', 'press-again', 'in-front', 'no-error'] })) {
        const steps = Object.fromEntries(keys.map(id => [id, { ok: true, frame: `frame:${os}:${flow}:${id}` }]));
        if (os === 'darwin' && flow === 'auto-update') steps.offer = { ok: false, frame: 'LAST-FRAME-darwin-auto-update-offer' };
        writeFileSync(join(rec, os, `${flow}.json`), JSON.stringify(steps));
      }
    }
    const seenActions: string[] = [];
    const seenFrames: string[] = [];
    const screen = (throwOn?: string): Screen => ({
      async play(os, flow, step) {
        seenActions.push(step.do);
        if (throwOn === `${os}/${flow}`) throw SECRET;
        if (step.do === 'menu') return { ok: true, frame: `menu:${os}`, menuEntries: menuEntriesFor(os, parse(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/desktop-app-menu.yaml'), 'utf8'))) };
        const row = (JSON.parse(readFileSync(join(rec, os, `${flow}.json`), 'utf8')) as Record<string, { ok: boolean; frame: string }>)[step.id];
        if (row) seenFrames.push(row.frame);
        return row;
      },
    });
    const injected: string[] = [];
    const injectedUsers: string[] = [];
    const account = { username: USERNAME, secret: SECRET };
    const vault = (ok = true): Vault => ({
      async inject(ref, os) {
        injectedUsers.push(account.username);
        injected.push(`${os}:${ref}`); return ok; },
    });
    const dir = join(ctx.universeRoot, 'desktop-scenario-suite');
    const ledgerText = () => readFileSync(join(dir, DESKTOP_SCENARIO_LEDGER), 'utf8');
    const facts = suite.os.map((os, i) => ({ host: String(i + 1), health: 'healthy' as const,
      tags: [suite.hosts[os]!], hq: false, paid: false, paidApproved: false }));
    const both = Object.fromEntries(suite.os.map((os, i) => [os, facts[i]!.host]));
    const base = { dir, now: AT };

    // U1 — release candidate A: 20 receipts + 1 gate table, one flow failing.
    const stateRoot = ctx.universeRoot;
    const version = '0.4.23';
    const cut = 'a1b2c3d4e5f6';
    const clock = { rehearsalAt: '2026-12-20T20:00:00Z', cutAt: '2026-12-20T23:00:00Z', publishAt: '2026-12-21T04:00:00Z' };
    createRun(stateRoot, { version, quick: true, clock, prepDir: join(stateRoot, 'prepared') }, AT());
    writeFileSync(join(stateRoot, 'cut.sha'), cut);
    markDone(stateRoot, version, 'cut', 'REL', cut, AT());
    const replay = screen();
    const login = vault();
    const deps: ExecDeps = {
      stateRoot, now: AT, mode: () => 'live', detect: async () => null, alive: () => true,
      post: () => '', start: () => 1,
      probes: { now: AT, watch: async () => null, mtimeMs: () => null, readJson: () => null, readLines: () => [],
        cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
        publishedVersions: async () => [], installedVersion: async () => null },
      desktopAtCut: (sha, path) => desktopAtCut(sha, path, facts, async (host, req) => {
        expectEq('host binding', host, both[req.os]);
        expectEq('cut binding', req.cut, cut);
        if (req.step.do === 'vault_login') return { ok: await login.inject(req.step.accountRef!, req.os), frame: 'injected' };
        return replay.play(req.os, req.flow, req.step);
      }),
    };
    const tick = await tickRelease(version, deps);
    await tickRelease(version, deps);
    const rows = readLedger(dir);
    const table = rows.find(r => r.kind === 'gate-table');
    if (!table) return simWorldFailure('No desktop gate table after cut', 'release hook missing');
    expectEq('gate input', tick.events.filter(e => e.kind === 'desktop-gate-input').map(e => e.table), [table]);
    const a = { receipts: rows.filter(r => r.kind === 'flow-receipt'), table, runId: table.runId };
    const lines1 = ledgerText().split('\n').filter(Boolean);
    expectEq('U1 ledger rows', lines1.length, 21);
    expectEq('U1 receipt rows', a.receipts.length, 20);
    expectEq('U1 kinds', [lines1.filter(l => (JSON.parse(l) as { kind: string }).kind === 'flow-receipt').length, lines1.filter(l => (JSON.parse(l) as { kind: string }).kind === 'gate-table').length], [20, 1]);
    for (const os of ['win32', 'darwin']) expectEq(`U1 flows on ${os}`, a.receipts.filter(r => r.os === os).map(r => r.flow).sort(), FLOWS);
    expectEq('U1 backends', [a.receipts.find(r => r.os === 'win32')!.backend, a.receipts.find(r => r.os === 'darwin')!.backend], ['uia', 'ax']);
    expectEq('U1 counts', a.table.counts, { pass: 19, fail: 1, missing: 0, 'needs-human': 0 });
    expectEq('U1 verdict', a.table.verdict, 'fail');
    expectEq('U1 table rows', a.table.rows.length, 20);
    const failed = a.table.rows.filter(r => r.result === 'fail');
    expectEq('U1 failed row', failed, [{ slot: 1, flow: 'auto-update', os: 'darwin', result: 'fail', failedStep: 'offer', lastFrameHash: FAIL_FRAME_HASH }]);
    expectEq('U1 passing rows carry no frame hash', a.table.rows.filter(r => r.result === 'pass' && r.lastFrameHash).length, 0);
    expectEq('U1 run id', [a.runId, a.table.runId], [1, 1]);

    // E1 login — vault injection only: the screen replays no vault step, no typing exists, the secret never reaches a row.
    expectEq('E1 vault refs', injected.sort(), suite.os.map(os => `${os}:${suite.flows.find(f => f.id === 'login')!.steps[os]!.find(s => s.do === 'vault_login')!.accountRef}`).sort());
    expectEq('E1 screen actions never include a credential step', seenActions.filter(x => x === 'vault_login' || x === 'type').length, 0);
    expectEq('E1 secret absent from ledger and frames', [ledgerText().includes(SECRET), seenFrames.join('\n').includes(SECRET)], [false, false]);
    expectEq('C1 username supplied to vault on both OS', injectedUsers, suite.os.map(() => USERNAME));
    expectEq('C1 username absent from ledger and frames', [ledgerText().includes(USERNAME), seenFrames.join('\n').includes(USERNAME)], [false, false]);
    expectEq('E1 no credential-ish key in the ledger', /"(password|username|secret|token|user)"/i.test(ledgerText()), false);
    const nh = await runDesktopScenarioSuite({ ...base, cut: 'c0ffee123456', hosts: both, screen: screen(), vault: vault(false) });
    expectEq('E1 failed vault → login needs-human on both OS', nh.receipts.filter(r => r.result === 'needs-human').map(r => `${r.os}/${r.flow}/${r.failedStep}`).sort(), ['darwin/login/vault-sign-in', 'win32/login/vault-sign-in']);
    expectEq('E1 failed vault does not stop the others', nh.table.counts, { pass: 17, fail: 1, missing: 0, 'needs-human': 2 });

    // E1 same cut again → new rows, old lines untouched.
    const again = await runDesktopScenarioSuite({ ...base, cut: 'a1b2c3d4e5f6', hosts: both, screen: screen(), vault: vault() });
    const lines3 = ledgerText().split('\n').filter(Boolean);
    expectEq('E1 rerun appends 21 more rows', lines3.length, 21 + 21 + 21);
    expectEq('E1 rerun keeps the first rows byte-identical', lines3.slice(0, 21), lines1);
    expectEq('E1 rerun run id', again.runId, 2);

    // E1 no host for macOS → its 10 flows are missing, never pass.
    const absent = await runDesktopScenarioSuite({ ...base, cut: 'abcdef012345', hosts: { win32: both.win32 }, screen: screen(), vault: vault() });
    expectEq('E1 absent host rows', absent.receipts.filter(r => r.os === 'darwin').map(r => r.result), Array(10).fill('missing'));
    expectEq('E1 absent host never a pass', absent.receipts.filter(r => r.os === 'darwin' && r.result === 'pass').length, 0);
    expectEq('E1 present host still runs', absent.receipts.filter(r => r.os === 'win32' && r.result === 'pass').length, 10);
    expectEq('E1 absent host verdict', absent.table.verdict === 'pass', false);

    // E1 one flow throws → fail row, the other 19 continue.
    const thrown = await runDesktopScenarioSuite({ ...base, cut: 'deadbeef0123', hosts: both, screen: screen('win32/chat-turn'), vault: vault() });
    expectEq('E1 thrown flow', thrown.receipts.filter(r => r.result === 'fail').map(r => `${r.os}/${r.flow}:${r.reason}`).sort(),
      ['darwin/auto-update:step offer did not hold', 'win32/chat-turn:screen driver failed']);
    expectEq('E1 thrown flow leaves the rest', thrown.table.counts.pass, 18);

    // C2 — no false green: a terminal that opened but gave no answer, or an app that was in front all along, fails on every OS.
    for (const [flow, held] of [['first-run-korean-name', 'eln-answers'], ['press-icon-while-open', 'other-in-front']] as const) {
      const replayed = screen();
      const broken = await runDesktopScenarioSuite({ ...base, dir: join(dir, flow), cut: 'fa15e6ee1234', hosts: both, vault: vault(), screen: {
        async play(os, f, step) {
          const row = await replayed.play(os, f, step);
          return f === flow && step.id === held && row ? { ...row, ok: false } : row;
        },
      } });
      expectEq(`C2 ${flow} without ${held}`, broken.receipts.filter(x => x.flow === flow).map(x => `${x.os}/${x.result}/${x.failedStep}`).sort(),
        [`darwin/fail/${held}`, `win32/fail/${held}`]);
    }

    const fleet = await desktopAtCut(cut, dir, [
      ...facts, { ...facts[0]!, host: String(facts.length + 1) }, { ...facts[1]!, registryHealth: 'down' },
      { ...facts[0]!, hq: true }, { ...facts[1]!, paid: true },
    ], async (_, req) => {
      if (req.step.do === 'vault_login') throw new Error(SECRET);
      return replay.play(req.os, req.flow, req.step);
    });
    expectEq('fleet fanout, offline, throwing vault', fleet.counts, { pass: 26, fail: 1, missing: 10, 'needs-human': 3 });
    const disconnected = await desktopAtCut(cut, dir, facts, async () => undefined);
    expectEq('offline transport cannot pass a declaration-only menu', disconnected.counts.missing, 20);
    expectEq('exceptions stay private', ledgerText().includes(SECRET), false);
    await runDesktopScenarioSuite({ ...base, cut: 'facebead1234', hosts: both, screen: screen(), vault: {
      async inject() { throw new Error(USERNAME); },
    } });
    expectEq('C1 vault exception username absent from ledger and frames', [ledgerText().includes(USERNAME), seenFrames.join('\n').includes(USERNAME)], [false, false]);

    // E1 menu — the OS's own declaration.
    const menuFlow = (t: { receipts: FlowReceipt[] }, os: string) => t.receipts.find(r => r.os === os && r.flow === 'menu-two-level')!.result;
    expectEq('E1 menu per OS passes on its own expectation', [menuFlow(a, 'win32'), menuFlow(a, 'darwin')], ['pass', 'pass']);
    expectEq('E1 wsl per OS', [a.receipts.find(r => r.os === 'win32' && r.flow === 'wsl')!.result, a.receipts.find(r => r.os === 'darwin' && r.flow === 'wsl')!.result], ['pass', 'pass']);
    const doc = parse(readFileSync(SUITE_YAML, 'utf8')) as { flows: Array<{ id: string; darwin: Array<Record<string, unknown>> }> };
    const wrong = structuredClone(doc);
    wrong.flows.find(f => f.id === 'menu-two-level')!.darwin = [{ id: 'declared', do: 'menu', present: ['File > Development environment > Linux side (WSL)…'], absent: [] }];
    const wrongRun = await runDesktopScenarioSuite({ ...base, cut: '0badc0de1234', hosts: both, screen: screen(), vault: vault(), suite: parseSuite(wrong) });
    const wrongDarwin = wrongRun.receipts.find(r => r.os === 'darwin' && r.flow === 'menu-two-level')!;
    expectEq('E1 an entry the OS does not declare fails there', [wrongDarwin.result, wrongDarwin.reason], ['fail', 'observed menu differs from OS expectations']);
    expectEq('E1 …and not on the other OS', menuFlow(wrongRun, 'win32'), 'pass');
    const layout = parse(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/desktop-app-menu.yaml'), 'utf8'));
    const win = menuEntriesFor('win32', layout);
    const mac = menuEntriesFor('darwin', layout);
    expectEq('E1 win32 shows the WSL entry', win.includes('File > Development environment > Linux side (WSL)…'), true);
    expectEq('E1 darwin hides the empty submenu and its entries', mac.filter(e => e.startsWith('File > Development environment')), []);
    expectEq('E1 platform filter on a synthetic declaration', menuEntriesFor('win32', { menus: [{ label: 'M', items: [{ action: 'a', label: 'Only mac', platforms: ['darwin'] }, { action: 'b', label: 'Everywhere' }] }] }), ['M > Everywhere']);

    // C1 declaration rules.
    const refused = (what: string, mutate: (d: typeof doc) => void, want: RegExp) => {
      const d = structuredClone(doc);
      mutate(d);
      try { parseSuite(d); diffs.push(`C1 ${what}: accepted`); } catch (e) { if (!want.test((e as Error).message)) diffs.push(`C1 ${what}: wrong refusal ${(e as Error).message}`); }
    };
    refused('missing login injection', d => { d.flows.find(f => f.id === 'login')!.darwin.splice(1, 1); }, /inject once/);
    refused('typing step', d => { d.flows[0]!.darwin[0] = { id: 'x', do: 'type', selector: 's' }; }, /is not one of/);
    refused('credential key', d => { d.flows[0]!.darwin[0] = { id: 'x', do: 'click', selector: 's', password: 'p' }; }, /refused/);
    refused('vault_login without credential: vault', d => { d.flows[0]!.darwin[0] = { id: 'x', do: 'vault_login', account_ref: 'r' }; }, /credential: vault/);
    try { await runDesktopScenarioSuite({ ...base, cut: 'not-a-sha', hosts: both, screen: screen(), vault: vault() }); diffs.push('C1 bad cut accepted'); } catch { /* refused */ }
    expectEq('C1 login flow declares the vault', suite.flows.find(f => f.id === 'login')!.credential, 'vault');

    ctx.recorder.event('suite', { receipts: a.receipts.length, verdict: a.table.verdict, rerun: again.runId });
    ctx.recorder.event('simkit.metric', { tasks: 20, completed: a.table.counts.pass, hints: 0 });
    return diffs.length ? simWorldFailure(diffs.slice(0, 6).join(' | '), 'suite expectations differ') : { ok: true };
  },
}];

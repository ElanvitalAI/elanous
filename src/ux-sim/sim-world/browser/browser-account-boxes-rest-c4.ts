import assert from 'node:assert/strict';
// Three real entry points over the same file-backed profile book and synthetic Aside device.
import { Command } from 'commander';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { BROWSER_CONTRACT_RUNTIMES, setBrowserContract } from '../../../tool-runtime/browser-contract-runtimes.js';
import { profileSitesWorld } from '../desktop/browser-profile-sites.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type NamedBoxResult = {
  readonly ok: boolean;
  readonly created: boolean;
  readonly partition: string;
  readonly asideProfile: string;
};

const prScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-ACCOUNT-BOXES-REST-C4',
  title: 'The same named browser box is reused by contract, command and chat',
  async run(ctx) {
    const world = profileSitesWorld(ctx.universeRoot);
    world.desktop.up = false;
    world.consent.answer = true;
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('browser-box.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
    };
    const url = 'https://shop.example/';
    const act = BROWSER_CONTRACT_RUNTIMES.find(runtime => runtime.id === 'browser_act')!;
    const command = async (profile: string) => {
      let line = '', exit = 0;
      const program = new Command();
      registerDesktopVerbs(program.command('browser'), value => { line = value; }, code => { exit = code; }, {});
      await program.parseAsync(['node', 'eln', 'browser', '--profile', profile, 'open', url, '--local', '--no-wait', '--json']);
      return { ...JSON.parse(line), exit };
    };
    setBrowserContract(world.contract);
    try {
      const first: Record<string, unknown> = await world.contract.act({ action: 'open', profile: 'shop-a', args: { url } });
      check('contract opens the named box', [first.ok, first.created, first.partition, first.asideProfile], [true, true, 'persist:elanous-browser-shop-a', 'elanous-shop-a']);
      world.signIn('aside:elanous-shop-a', 'shop.example', 'account-a');
      const cli = await command('shop-a');
      const chat = await act.run({ action: 'open', profile: 'shop-a', url }, { surface: 'tui' } as never) as NamedBoxResult;
      check('command and chat reuse the same partition', [cli.ok, cli.exit, cli.created, cli.partition, cli.asideProfile, chat.ok, chat.created, chat.partition, chat.asideProfile], [true, 0, false, 'persist:elanous-browser-shop-a', 'elanous-shop-a', true, false, 'persist:elanous-browser-shop-a', 'elanous-shop-a']);
      check('all three doors use the same live jar and retain its cookie', world.loads.slice(0, 3), [
        { jar: 'aside:elanous-shop-a', host: 'shop.example', account: null },
        { jar: 'aside:elanous-shop-a', host: 'shop.example', account: 'account-a' },
        { jar: 'aside:elanous-shop-a', host: 'shop.example', account: 'account-a' },
      ]);
      const other = await command('shop-b');
      check('another named box stays separate', [other.ok, other.created, other.partition, world.loads.at(-1)?.jar, world.loads.at(-1)?.account], [true, true, 'persist:elanous-browser-shop-b', 'aside:elanous-shop-b', null]);
      const before = world.loads.length;
      world.aside.up = false;
      const unavailable = await command('shop-a');
      check('unavailable box does not fall back to shared cookies', [unavailable.ok, unavailable.exit, world.loads.length - before], [false, 1, 0]);
      check('only the two named boxes exist', world.book.list().map(p => p.name).sort(), ['shop-a', 'shop-b']);
    } finally { setBrowserContract(null); }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];

const mainScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-ACCOUNT-BOXES-REST-C4',
  title: 'Browser entry points share isolated account boxes',
  async run(ctx) {
    const w = profileSitesWorld(ctx.universeRoot);
    // This scene exercises the Aside fallback; the separate desktop scene covers desktop-first routing.
    w.desktop.up = false;
    w.consent.answer = true;
    const url = 'https://shop.example.com/';
    const chat = BROWSER_CONTRACT_RUNTIMES.find(r => r.id === 'browser_act')!;
    const command = async (profile: string) => {
      const said: string[] = [];
      const browser = new Command('browser').exitOverride();
      registerDesktopVerbs(browser, line => said.push(line), () => {}, {});
      await browser.parseAsync(['--profile', profile, 'open', url, '--local', '--no-wait', '--json'], { from: 'user' });
      return JSON.parse(said[0]!);
    };
    setBrowserContract(w.contract);
    try {
      w.signIn('aside:elanous-alpha', 'shop.example.com', 'alice');
      w.signIn('aside:elanous-bravo', 'shop.example.com', 'bob');
      const direct = await w.contract.act({ action: 'open', profile: 'alpha', args: { url } });
      const cli = await command('alpha');
      const tool: Record<string, unknown> = await chat.run({ action: 'open', profile: 'alpha', url }, { surface: 'tui' });
      for (const result of [direct, cli, tool]) {
        assert.equal(result.ok, true);
        assert.equal(result.partition, 'persist:elanous-browser-alpha');
        assert.equal(result.asideProfile, 'elanous-alpha');
        assert.match(String(result.output), /signed in as alice/);
      }
      assert.deepEqual(w.loads.map(load => [load.jar, load.account]), [
        ['aside:elanous-alpha', 'alice'], ['aside:elanous-alpha', 'alice'], ['aside:elanous-alpha', 'alice'],
      ]);
      const other = await command('bravo');
      assert.equal(other.partition, 'persist:elanous-browser-bravo');
      assert.equal(other.asideProfile, 'elanous-bravo');
      assert.match(String(other.output), /signed in as bob/);
      assert.deepEqual(w.loads[3], { jar: 'aside:elanous-bravo', host: 'shop.example.com', account: 'bob' });
      const refused = await w.contract.act({ action: 'open', profile: 'alpha', owner: 'other', args: { url } });
      assert.deepEqual([refused.ok, refused.reason], [false, 'owned']);
      w.aside.failNext = true;
      const failed = await command('alpha');
      assert.equal(failed.ok, false);
      assert.equal((await command('alpha')).partition, 'persist:elanous-browser-alpha');
      assert.equal(w.loads.length, 5);
      w.aside.up = false;
      for (const down of [
        await w.contract.act({ action: 'open', profile: 'alpha', args: { url } }),
        await command('alpha'),
        await chat.run({ action: 'open', profile: 'alpha', url }, { surface: 'tui' }) as Record<string, unknown>,
      ]) {
        assert.equal(down.ok, false);
        assert.equal(down.code, 'no-body');
        assert.equal(down.partition, 'persist:elanous-browser-alpha');
      }
      w.aside.up = true;
      ctx.recorder.event('browser.account-boxes-entry-points', { sameBox: true, distinctBoxes: true, ownerRefused: true, retry: true, downPartition: true });
      return { ok: true };
    } catch (error) {
      if (error instanceof assert.AssertionError) return simWorldFailure(error.message);
      throw error;
    } finally {
      setBrowserContract(null);
    }
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-ACCOUNT-BOXES-REST-C4',
  title: 'Browser entry points share isolated account boxes',
  async run(ctx) {
    const pr = await prScenarios[0]!.run(ctx);
    if (!pr.ok) return pr;
    return mainScenarios[0]!.run(ctx);
  },
}];

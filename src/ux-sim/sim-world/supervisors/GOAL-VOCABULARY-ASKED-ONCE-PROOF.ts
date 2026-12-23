// VOCABULARY-ASKED-ONCE · the real command runner and its real live ports against an installed CLI that writes down every call.
// S: 12-23 11:46 a guardian round took 569 s, and 114 s of it was `eln self entrances --json`, asked again before every command its brain
//    picked. The rounds before and after it were cut at the 600 s limit.
// Q: does one round ask once, and does it still ask again when the install changes, so a command the new build lacks is refused?
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveProfilePorts } from '../../../kit/agent-rights/live.js';
import { agentRightsFor, runProfileCommand } from '../../../kit/agent-rights/profile.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-VOCABULARY-ASKED-ONCE-PROOF', title: 'A round asks the installed CLI for its command list once per install',
  async run(ctx) {
    const path = process.env.PATH;
    try {
      const home = join(ctx.universeRoot, 'install'), work = join(ctx.universeRoot, 'work'), log = join(ctx.universeRoot, 'calls');
      for (const d of [join(home, 'bin'), work]) mkdirSync(d, { recursive: true });
      const build = (name: string, verb: string) => {
        mkdirSync(join(home, 'versions', name), { recursive: true });
        writeFileSync(join(home, 'versions', name, 'list'), JSON.stringify({ entrances: [['msg'], ['msg', verb]].map(p => ({ path: p, aliases: [], options: [] })) }));
      };
      // the installer's order: the new link beside the old one, then one rename
      const use = (name: string) => { symlinkSync(join('versions', name), join(home, 'next')); renameSync(join(home, 'next'), join(home, 'current')); };
      // like the installed launcher: one file that never changes and runs whatever `current` is
      writeFileSync(join(home, 'bin', 'eln'), `#!/bin/sh\necho "$1 $2" >> '${log}'\n[ "$1 $2" = "self entrances" ] || { echo "ran $*"; exit 0; }\n[ -e '${home}/broken' ] && exit 1\ncat '${home}/current/list'\n[ -x '${home}/switch' ] && '${home}/switch'\nexit 0\n`, { mode: 0o755 });
      build('one', 'thread'); build('two', 'conversation'); use('one');
      process.env.PATH = `${join(home, 'bin')}:${path ?? ''}`;
      const rights = agentRightsFor('steward-mail')!, eff = { ...rights, profile: { ...rights.profile, cwd: work } };
      let ports = liveProfilePorts(ctx.universeRoot, { sshHosts: [] });
      const round = async (...verbs: string[]) => {
        rmSync(log, { force: true });
        const said: string[] = [];
        for (const verb of verbs) said.push((await runProfileCommand(eff, { cmd: 'run', argv: ['eln', 'msg', verb, '401810'] }, ports, { agent: 'COS', by: 'OP' }))?.status ?? 'none');
        const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
        return { asked: calls.filter(x => x === 'self entrances').length, ran: calls.filter(x => x.startsWith('msg')).length, said };
      };
      // C1 six commands in one round: the list is asked for once, and all six run
      const six = await round('thread', 'thread', 'thread', 'thread', 'thread', 'thread');
      // C2 a new install in the middle: asked again, the command it dropped is refused and never started, the one it brought runs
      use('two'); const moved = await round('thread', 'conversation', 'conversation');
      // E1 the same build put back is a change too: what the link says now decides
      use('one'); const back = await round('conversation', 'thread');
      // E2 a list that could not be read is not kept: nothing runs, and the next command asks again
      ports = liveProfilePorts(ctx.universeRoot, { sshHosts: [] });
      writeFileSync(join(home, 'broken'), ''); const unread = await round('thread', 'thread'); rmSync(join(home, 'broken')); const readable = await round('thread', 'thread');
      // E4 the install switches while the list is being read: that list is thrown away and read again, so the dropped command never starts
      const flip = (...names: string[]) => writeFileSync(join(home, 'switch'), `#!/bin/sh\nn=$(cat '${home}/left'); set -- ${names.join(' ')}\n[ "$n" -gt 0 ] || exit 0\nshift $(($# - n)); echo $((n - 1)) > '${home}/left'\n[ "$1" = gone ] && rm -f '${home}/current' || ln -sfn "versions/$1" '${home}/current'\n`, { mode: 0o755 });
      const during = async (names: string[], verb: string) => {
        ports = liveProfilePorts(ctx.universeRoot, { sshHosts: [] }); use('one'); writeFileSync(join(home, 'left'), String(names.length)); flip(...names);
        const r = await round(verb); rmSync(join(home, 'switch')); return r;
      };
      const switched = await during(['two'], 'thread'), followed = await during(['two'], 'conversation');
      // E5 it switches again during the second read: refused, not guessed
      const restless = await during(['two', 'one'], 'thread'); use('one');
      // E5b the link is gone after the first read: a build that could be named and no longer can is refused, not taken on trust
      const vanished = await during(['gone'], 'thread'); use('one');
      // E6 a profile without its own folder reads by the same rule: a switched link is a new build there too
      const plain = { ...rights, profile: { ...rights.profile, cwd: undefined } };
      const bare = async (verb: string) => (await runProfileCommand(plain, { cmd: 'run', argv: ['eln', 'msg', verb, '401810'] }, ports, { agent: 'COS', by: 'OP' }))?.status;
      const folderless = [await bare('thread')]; use('two'); folderless.push(await bare('thread'), await bare('conversation')); use('one');
      // E3 without the link nobody can say which build the launcher runs, so it is asked every time
      const nameless = join(ctx.universeRoot, 'nameless'); mkdirSync(nameless, { recursive: true });
      writeFileSync(join(nameless, 'eln'), readFileSync(join(home, 'bin', 'eln')), { mode: 0o755 });
      process.env.PATH = `${nameless}:${path ?? ''}`; const unnamed = await round('thread', 'thread');
      const facts = { six, moved, back, unread, readable, unnamed, switched, followed, restless, vanished, folderless };
      ctx.recorder.event('rounds', facts);
      const done = 'done', refused = 'refused';
      assert.deepEqual(facts, {
        six: { asked: 1, ran: 6, said: Array(6).fill(done) }, moved: { asked: 1, ran: 2, said: [refused, done, done] }, back: { asked: 1, ran: 1, said: [refused, done] },
        unread: { asked: 2, ran: 0, said: [refused, refused] }, readable: { asked: 1, ran: 2, said: [done, done] }, unnamed: { asked: 2, ran: 2, said: [done, done] },
        switched: { asked: 2, ran: 0, said: [refused] }, followed: { asked: 2, ran: 1, said: [done] }, restless: { asked: 2, ran: 0, said: [refused] }, vanished: { asked: 1, ran: 0, said: [refused] },
        folderless: [done, refused, done],
      });
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e)); }
    finally { if (path === undefined) delete process.env.PATH; else process.env.PATH = path; }
  },
}];

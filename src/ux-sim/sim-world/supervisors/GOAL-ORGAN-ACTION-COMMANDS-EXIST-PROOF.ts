import { Command } from 'commander';
import { registerMsgCommands } from '../../../cli/msg-cli.js';
import { registerWorkCommands } from '../../../cli/work-cli.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { collectCommandEntrances } from '../../../self-dev/entrance-inventory.js';
import { agentRightsFor, profilePrompt, runProfileCommand, type ProfilePorts } from '../../../kit/agent-rights/profile.js';
import { commandSource } from '../../../kit/elan-organ/action-commands.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ORGAN-ACTION-COMMANDS-EXIST-PROOF',
  title: 'COS reconciles mail through the current Commander vocabulary',
  async run(ctx) {
    const cli = new Command().exitOverride();
    const output: string[] = [];
    let rc = 0;
    registerMsgCommands(cli, {
      openStore() {
        const store = new MsgStore(':memory:');
        store.db.run("INSERT INTO msg_messages(id,sender,recipient,body,kind,created_at) VALUES(401810,'OP','COS','reconcile alpha','info','2026-12-16T01:50:00Z')");
        return store;
      },
      out: { log: line => output.push(line), error: line => output.push(line) },
      setExitCode: code => { rc = code; },
    });
    registerWorkCommands(cli);
    let revision = 'before';
    const commands = commandSource(() => revision, () => collectCommandEntrances(cli));
    const rights = { ...agentRightsFor('steward-mail')!, commands };
    const calls: string[] = [];
    const act = (...argv: string[]) => runProfileCommand(rights, { cmd: 'run', argv: ['eln', ...argv] }, ports, { agent: 'COS', by: 'OP' });
    const ports: ProfilePorts = {
      hosts: () => [], realPath: x => x, backup: () => null, writeFile() {}, ledger() {},
      exec: (argv) => {
        calls.push(argv.join(' '));
        cli.parse(argv.slice(1), { from: 'user' });
        return { rc, out: output.join('\n') };
      },
    };
    const prompt = profilePrompt(rights);
    const bad = [await act('msg', 'read', '401810'), await act('work', 'show', 'CELL')];
    const reply = await act('msg', 'thread', '401810', '--json');
    cli.commands.find(c => c.name() === 'msg')!.commands.find(c => c.name() === 'thread')!.name('conversation');
    revision = 'after';
    bad.push(await act('msg', 'thread', '401810'));
    const refreshed = profilePrompt(rights);
    const facts = { calls, reply: reply?.line, gaps: bad.map(r => r?.line), refreshed: refreshed.includes('conversation') };
    ctx.recorder.event('organ.action.commands', facts);
    return prompt.includes('eln msg thread <id>') && prompt.includes('eln work who <cell>')
      && calls.length === 1 && calls[0] === 'eln msg thread 401810 --json'
      && reply?.status === 'done' && reply.line.includes('reconcile alpha') && !reply.line.includes('rc=2')
      && bad.every(r => r?.status === 'refused' && r.line.includes('vocabulary gap'))
      && facts.refreshed && !refreshed.includes('thread')
      ? { ok: true } : { ok: false, reason: 'organ action vocabulary mismatch', diff: JSON.stringify(facts) };
  },
}];

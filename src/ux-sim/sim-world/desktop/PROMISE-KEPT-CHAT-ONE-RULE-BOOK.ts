// PROMISE-KEPT-CHAT-ONE-RULE-BOOK — the shipped chat/terminal entry points share one rule-book source.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { handleProjectKnowledge } from '../../../nexus/api/project-knowledge-route.js';
import { getProjectKnowledge } from '../../../project/project-knowledge.js';
import { createProject } from '../../../project/project-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PANEL_EDIT = 'Always use the violet label.\n';
const AGENTS_EDIT = 'Prefer concise answers.\n';
const CLAUDE_EDIT = 'Keep safety checks visible.\n';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-CHAT-ONE-RULE-BOOK',
  title: 'Distinct chat and terminal instruction edits survive in one source',
  async run(ctx) {
    const config = join(ctx.universeRoot, 'config');
    setElanousConfigDir(config);
    const knowledge = getProjectKnowledge();
    try {
      const folder = join(ctx.universeRoot, 'workspace');
      mkdirSync(folder, { recursive: true });
      const project = createProject({ name: 'Example', primaryFolder: folder });
      const path = `/v1/projects/${project.id}/knowledge/instructions`;
      const response = await handleProjectKnowledge(new Request(`http://localhost${path}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: PANEL_EDIT }),
      }), path);
      if (response.status !== 200) return simWorldFailure(`chat edit failed: ${response.status}`);

      const resultFile = join(ctx.universeRoot, 'terminal-result.json');
      const cli = pathToFileURL(join(import.meta.dir, '../../../cli/agent-cli.ts')).href;
      const script = `
        const { runChatTurnCli } = await import(${JSON.stringify(cli)});
        await runChatTurnCli({ cfg: { llm: { provider: 'auto', model: '' }, chat: { toolDeny: [] } },
          userText: 'Read the project instructions', reuseActive: false, forceNew: true, json: true, enableTools: true,
          runTurn: async ({ systemPrompt, dispatchTool }) => {
            const edit = process.env.INSTRUCTION_EDIT || '';
            const result = edit ? await dispatchTool('Write', { file_path: process.env.INSTRUCTION_FILE, content: edit }) : null;
            await Bun.write(${JSON.stringify(resultFile)}, JSON.stringify({ prompt: systemPrompt || '', result }));
            return { text: 'ok', provider: 'test', model: 'test', meta: { id: 'sim' }, usedTokens: 0, droppedMessages: 0, memoryIds: [] };
          } });
      `;
      const terminal = async (file: 'AGENTS.md' | 'CLAUDE.md', edit: string) => {
        const child = Bun.spawn([process.execPath, '-e', script], { cwd: folder, env: { ...process.env,
          HOME: ctx.universeRoot, ELANOUS_CONFIG_DIR: config, ELANOUS_STATE_DIR: config, ELANOUS_STATE_DIR_SOURCE: 'explicit',
          INSTRUCTION_FILE: file, INSTRUCTION_EDIT: edit,
        }, stdout: 'pipe', stderr: 'pipe' });
        const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text(), new Response(child.stdout).text()]);
        if (code !== 0) throw new Error(`terminal failed (${code}): ${stderr}`);
        const result = JSON.parse(readFileSync(resultFile, 'utf8')) as { prompt: string; result: unknown };
        if (result.result && typeof result.result === 'object' && 'error' in result.result) throw new Error(`terminal edit failed: ${JSON.stringify(result.result)}`);
        return result.prompt;
      };

      const firstTerminalPrompt = await terminal('AGENTS.md', AGENTS_EDIT);
      const secondTerminalPrompt = await terminal('CLAUDE.md', CLAUDE_EDIT);
      const nextTerminalPrompt = await terminal('CLAUDE.md', '');
      const agents = readFileSync(join(folder, 'AGENTS.md'), 'utf8');
      const claude = readFileSync(join(folder, 'CLAUDE.md'), 'utf8');
      const actual = {
        chatEditInTerminal: firstTerminalPrompt.includes(PANEL_EDIT.trim()),
        terminalEditInChat: secondTerminalPrompt.includes(AGENTS_EDIT.trim()),
        bothTerminalEditsInNextTerminal: nextTerminalPrompt.includes(CLAUDE_EDIT.trim()) && nextTerminalPrompt.includes(AGENTS_EDIT.trim()),
        filesKeepTheirOwnWords: agents === AGENTS_EDIT && claude === CLAUDE_EDIT,
        panelRuleStillRead: nextTerminalPrompt.includes(PANEL_EDIT.trim()),
      };
      const expected = { chatEditInTerminal: true, terminalEditInChat: true, bothTerminalEditsInNextTerminal: true, filesKeepTheirOwnWords: true, panelRuleStillRead: true };
      ctx.recorder.event('desktop.check', { name: 'Chat and terminal brains read one shared instruction source without losing edits', actual, expected, agents, claude, nextTerminalPrompt });
      return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : simWorldFailure(JSON.stringify(actual), 'a rule file was changed, or a reader misses one');
    } finally {
      knowledge.close();
      resetElanousConfigDir();
    }
  },
}];

// CHAT-ONE-RULE-BOOK — both interfaces read the next session's project context.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { handleProjectKnowledge } from '../../../nexus/api/project-knowledge-route.js';
import { getProjectKnowledge } from '../../../project/project-knowledge.js';
import { createProject } from '../../../project/project-store.js';
import { resolveSessionProjectContext } from '../../../project/session-context.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-ONE-RULE-BOOK',
  title: 'Project instruction edits reach the next chat and terminal brain',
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
        body: JSON.stringify({ text: 'Always use the violet label.' }),
      }), path);
      if (response.status !== 200) return simWorldFailure(`chat edit failed: ${response.status}`);
      const resultFile = join(ctx.universeRoot, 'terminal-result.json');
      const cli = pathToFileURL(join(import.meta.dir, '../../../cli/agent-cli.ts')).href;
      const script = `
        const { runChatTurnCli } = await import(${JSON.stringify(cli)});
        let prompt = '';
        await runChatTurnCli({ cfg: { llm: { provider: 'auto', model: '' }, chat: { toolDeny: [] } },
          userText: 'Update the project instructions', reuseActive: false, forceNew: true, json: true, enableTools: true,
          runTurn: async ({ sessionId, systemPrompt, dispatchTool }) => {
            prompt = systemPrompt || '';
            const result = process.env.INSTRUCTION_FILE ? await dispatchTool('Write', { file_path: process.env.INSTRUCTION_FILE, content: process.env.INSTRUCTION_TEXT }) : null;
            await Bun.write(${JSON.stringify(resultFile)}, JSON.stringify({ prompt, result }));
            return { text: 'ok', provider: 'test', model: 'test', meta: { id: sessionId }, usedTokens: 0, droppedMessages: 0, memoryIds: [] };
          } });
      `;
      const terminal = async (file = '', text = '') => {
        const child = Bun.spawn([process.execPath, '-e', script], { cwd: folder, env: { ...process.env,
          HOME: ctx.universeRoot, ELANOUS_CONFIG_DIR: config, ELANOUS_STATE_DIR: config, ELANOUS_STATE_DIR_SOURCE: 'explicit', INSTRUCTION_FILE: file, INSTRUCTION_TEXT: text,
        }, stdout: 'pipe', stderr: 'pipe' });
        const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text(), new Response(child.stdout).text()]);
        if (code !== 0) throw new Error(`terminal failed (${code}): ${stderr}`);
        const reading = JSON.parse(readFileSync(resultFile, 'utf8')) as { prompt: string; result: unknown };
        if (reading.result && typeof reading.result === 'object' && 'error' in reading.result) throw new Error(`terminal edit failed: ${JSON.stringify(reading.result)}`);
        return reading;
      };
      const first = await terminal('AGENTS.md', 'Prefer concise answers.\n');
      const chat = resolveSessionProjectContext(undefined, project.id)?.instructions ?? '';
      const next = await terminal();
      const actual = {
        chatEditInTerminal: first.prompt.includes('Always use the violet label.'),
        terminalEditInChat: chat.includes('Prefer concise answers.'),
        bothInChat: chat.includes('Always use the violet label.') && chat.includes('Prefer concise answers.'),
        bothInTerminal: next.prompt.includes('Always use the violet label.') && next.prompt.includes('Prefer concise answers.'),
      };
      const expected = { chatEditInTerminal: true, terminalEditInChat: true, bothInChat: true, bothInTerminal: true };
      ctx.recorder.event('desktop.check', { name: 'Two edits survive across the real chat and CLI turn paths', actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure(JSON.stringify(actual), 'instruction edits missing from a reader');

      // A second rule file: every reader sees both, and each file keeps exactly what was written into it.
      await terminal('CLAUDE.md', 'Keep safety checks visible.\n');
      const reconciled = resolveSessionProjectContext(undefined, project.id)?.instructions ?? '';
      const agents = readFileSync(join(folder, 'AGENTS.md'), 'utf8');
      const claude = readFileSync(join(folder, 'CLAUDE.md'), 'utf8');
      const shared = {
        filesKeepTheirOwnWords: agents === 'Prefer concise answers.\n' && claude === 'Keep safety checks visible.\n',
        allEditsInChat: ['Always use the violet label.', 'Prefer concise answers.', 'Keep safety checks visible.'].every(text => reconciled.includes(text)),
        claudeEditInChat: reconciled.includes('Keep safety checks visible.'),
        claudeEditInTerminal: (await terminal()).prompt.includes('Keep safety checks visible.'),
      };
      const sharedExpected = { filesKeepTheirOwnWords: true, allEditsInChat: true, claudeEditInChat: true, claudeEditInTerminal: true };
      ctx.recorder.event('desktop.check', { name: 'Both instruction names reconcile through one source', actual: shared, expected: sharedExpected });
      return JSON.stringify(shared) === JSON.stringify(sharedExpected) ? { ok: true } : simWorldFailure(JSON.stringify(shared), 'a rule file was changed, or a reader misses one');
    } finally {
      knowledge.close();
      resetElanousConfigDir();
    }
  },
}];

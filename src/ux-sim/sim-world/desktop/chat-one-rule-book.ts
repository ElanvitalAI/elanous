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
            const result = process.env.EDIT_INSTRUCTIONS === '1' ? await dispatchTool('Write', { file_path: 'AGENTS.md', content: 'Prefer concise answers.\\n' }) : null;
            await Bun.write(${JSON.stringify(resultFile)}, JSON.stringify({ prompt, result }));
            return { text: 'ok', provider: 'test', model: 'test', meta: { id: sessionId }, usedTokens: 0, droppedMessages: 0, memoryIds: [] };
          } });
      `;
      const terminal = async (edit: boolean) => {
        const child = Bun.spawn([process.execPath, '-e', script], { cwd: folder, env: { ...process.env,
          HOME: ctx.universeRoot, ELANOUS_CONFIG_DIR: config, ELANOUS_STATE_DIR: config, ELANOUS_STATE_DIR_SOURCE: 'explicit', EDIT_INSTRUCTIONS: edit ? '1' : '0',
        }, stdout: 'pipe', stderr: 'pipe' });
        const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text(), new Response(child.stdout).text()]);
        if (code !== 0) throw new Error(`terminal failed (${code}): ${stderr}`);
        const reading = JSON.parse(readFileSync(resultFile, 'utf8')) as { prompt: string; result: unknown };
        if (reading.result && typeof reading.result === 'object' && 'error' in reading.result) throw new Error(`terminal edit failed: ${JSON.stringify(reading.result)}`);
        return reading;
      };
      const first = await terminal(true);
      const chat = resolveSessionProjectContext(undefined, project.id)?.instructions ?? '';
      const next = await terminal(false);
      const actual = {
        chatEditInTerminal: first.prompt.includes('Always use the violet label.'),
        terminalEditInChat: chat.includes('Prefer concise answers.'),
        bothInChat: chat.includes('Always use the violet label.') && chat.includes('Prefer concise answers.'),
        bothInTerminal: next.prompt.includes('Always use the violet label.') && next.prompt.includes('Prefer concise answers.'),
      };
      const expected = { chatEditInTerminal: true, terminalEditInChat: true, bothInChat: true, bothInTerminal: true };
      ctx.recorder.event('desktop.check', { name: 'Two edits survive across the real chat and CLI turn paths', actual, expected });
      return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : simWorldFailure(JSON.stringify(actual), 'instruction edits missing from a reader');
    } finally {
      knowledge.close();
      resetElanousConfigDir();
    }
  },
}];

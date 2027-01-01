// STOP-NEVER-WAITS-FOR-THE-SERVICE — the shipped chat page with a service that never answers, answers late, answers at once, loses the line or
// refuses the stop; a second press; a new chat without a session. The screen stops within about two seconds in every case.
import type { SimWorldScenario } from '../types.js';

const CASES = [
  'a service that never answers: the screen stops within about two seconds',
  'a second press stops the screen at once',
  'a slow service: the screen has stopped, and the stop is sent as soon as the service names the chat',
  'a service that answers: one stop is sent and the screen stops with it',
  'a new chat without a session: the stop reaches the chat the service made, and the next message goes there',
  'a new chat: a message sent before the service named the first one stays in its own chat',
  'a stop that fails is told in the language of the person, and the screen stops all the same',
  'an answer that had ended by itself is no failure',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STOP-NEVER-WAITS-FOR-THE-SERVICE',
  title: 'Stop ends the screen at once or within two seconds, whatever the service does',
  async run(ctx) {
    const proc = Bun.spawn({
      cmd: [process.execPath, 'test', 'apps/pwa/src/components/chat/ChatLayout.stop-at-once.test.tsx', 'apps/pwa/src/lib/chat-stop.test.ts'],
      cwd: process.cwd(), env: { ...process.env, HOME: ctx.universeRoot, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    const output = stdout + stderr, missing = CASES.filter((name) => !output.includes(`(pass) ${name}`));
    if (exit !== 0 || missing.length) return { ok: false, diff: `exit ${exit}, not passed: ${missing.join(' · ')}\n${output.slice(-4_000)}` }; // not-policy: length of a report
    ctx.recorder.event('chat.stop.cases', { passed: CASES.length });
    return { ok: true };
  },
}];

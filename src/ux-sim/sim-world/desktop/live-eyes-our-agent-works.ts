// LIVE-EYES-OUR-AGENT-WORKS — the shipped live-talk door delegates to one subscription chat and keeps the whole answer there.
import { createLiveEyesDoors, type LiveTalkPicture } from '../../../../apps/pwa/src/lib/live-eyes/doors.js';
import type { AgentTaskInput, AgentTaskResult, ChatTaskSnapshot, LiveAgentChat } from '../../../../apps/pwa/src/lib/live-eyes/ask-agent.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type FakeTask = { input: AgentTaskInput; state: ChatTaskSnapshot; resolve: (result: AgentTaskResult) => void; completion: Promise<AgentTaskResult> };

const picture = (id: string): LiveTalkPicture => ({
  id, mimeType: 'image/png', width: 640, height: 480, maskedData: `masked-${id}`, redactions: 2,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-OUR-AGENT-WORKS',
  title: 'Live talk gives work to our own agent and says the result',
  async run(ctx) {
    const tasks = new Map<string, FakeTask>();
    const requestIds = new Map<string, string>();
    const speech: string[] = [];
    const shown: string[] = [];
    const opened: string[] = [];
    const answers: Array<{ taskId: string; text: string }> = [];
    const subscriptionDispatches: string[] = [];
    const storedResults = new Map<string, string>();
    const conversationTurns: Array<{ text: string; atMs: number }> = [];
    const EIGHT_SECONDS_MS = 8_000; // wait-reason: SimKit models the made-up agent's eight-second completion without sleeping.
    let clockMs = 0; // wait-reason: the scene owns a deterministic fake clock.
    const advanceClock = (durationMs: number): void => { clockMs += durationMs; };
    const chat: LiveAgentChat = {
      async sendTask(input) {
        const existing = requestIds.get(input.requestId);
        if (existing) {
          const task = tasks.get(existing)!;
          return { taskId: existing, completion: task.completion };
        }
        const taskId = `task-${tasks.size + 1}`;
        let resolve!: (result: AgentTaskResult) => void;
        const completion = new Promise<AgentTaskResult>((done) => { resolve = done; });
        const task: FakeTask = { input, resolve, completion, state: { taskId, sessionId: input.sessionId, phase: 'queued', progress: 0 } };
        tasks.set(taskId, task);
        requestIds.set(input.requestId, taskId);
        subscriptionDispatches.push(taskId);
        void completion.then((result) => {
          task.state = { ...task.state, phase: 'completed', progress: 100, result: result.fullResult };
          storedResults.set(taskId, result.fullResult);
        });
        return { taskId, completion };
      },
      async readTask(taskId) { return tasks.get(taskId)!.state; },
      async answerTask(taskId, text) {
        answers.push({ taskId, text });
        const task = tasks.get(taskId)!;
        task.state = { ...task.state, phase: 'running', question: undefined, progress: 50 };
      },
      async findTask(requestId) {
        const taskId = requestIds.get(requestId);
        return taskId ? tasks.get(taskId)!.state : undefined;
      },
    };
    const doors = createLiveEyesDoors({
      chat,
      output: { speak: (text) => speech.push(text), showOnly: (text) => shown.push(text) },
      openChat: async () => { opened.push('chat-new'); return 'chat-new'; },
    });

    const workStartedAtMs = clockMs;
    const first = await doors.request({ requestId: 'prices-1', text: '이 가격들 표로 만들어 줘', picture: picture('one') });
    const task = tasks.get(first.taskId)!;
    const sentBeforeCompletion = opened.length === 1 && task.input.sessionId === opened[0] && task.input.text === '이 가격들 표로 만들어 줘'
      && task.input.picture.maskedData === 'masked-one' && task.input.picture.redactions === 2
      && subscriptionDispatches[0] === first.taskId;
    if (!sentBeforeCompletion) return simWorldFailure('C1 expected the task text and one masked picture in the open chat before completion', JSON.stringify(task.input));
    const continued = speech.length === 0 && first.phase === 'running';
    conversationTurns.push({ text: '그리고 할인율도 알려 줘', atMs: clockMs });
    const talkContinuedWhileRunning = conversationTurns.some((turn) => turn.atMs < EIGHT_SECONDS_MS) && first.phase === 'running';
    if (!continued || !talkContinuedWhileRunning) return simWorldFailure('C2 expected the person to continue talking while the chat task was running', JSON.stringify({ speech, first, conversationTurns }));

    const waitingSentence = doors.progressSentence(await doors.progress(first.taskId));
    const queued = waitingSentence === 'It is waiting in the open chat.';
    const busyVoice = speech.includes(waitingSentence);
    ctx.recorder.event('live-eyes.busy', { waitingSentence, queued, busyVoice });
    if (!queued || !busyVoice) return simWorldFailure('E1 expected the voice to say that the busy chat is waiting', JSON.stringify({ waitingSentence, speech }));

    task.state = { ...task.state, phase: 'waiting', question: 'Which currency should I use?' };
    const asked = await doors.progress(first.taskId);
    const questionSpoken = speech.includes('Which currency should I use?') && doors.progressSentence(asked) === 'The agent asks: Which currency should I use?';
    if (!questionSpoken) return simWorldFailure('E2 expected the agent question to be spoken', JSON.stringify({ speech, asked }));
    await doors.answer(first.taskId, '원화로 해 줘');
    const sameChatAnswer = answers.length === 1 && answers[0]!.taskId === first.taskId && answers[0]!.text === '원화로 해 줘';
    if (!sameChatAnswer) return simWorldFailure('E2 expected the answer to return to the same chat task', JSON.stringify(answers));

    task.state = { ...task.state, phase: 'running', progress: 80 };
    const progress = await doors.progress(first.taskId);
    const progressAnswer = doors.progressSentence(progress) === 'It is working in the chat (80%).';
    if (!progressAnswer) return simWorldFailure('C2 expected progress to come from the chat state', doors.progressSentence(progress));

    advanceClock(EIGHT_SECONDS_MS);
    task.resolve({ fullResult: 'Price table: apples 10, pears 20.', spokenSummary: 'The price table is ready.' });
    const workFinishedAtMs = clockMs;
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    const complete = await doors.progress(first.taskId);
    const resultSaid = speech.includes('The price table is ready.') && doors.progressSentence(complete) === 'It is done. The full result is in the chat.';
    const fullResultInChat = storedResults.get(first.taskId) === 'Price table: apples 10, pears 20.' && complete.result === 'Price table: apples 10, pears 20.';
    if (!resultSaid) return simWorldFailure('C1 expected the subscription chat result summary to be spoken', JSON.stringify({ speech, complete }));
    if (!fullResultInChat) return simWorldFailure('C1 expected the subscription chat to store the full result', JSON.stringify({ complete, storedResult: storedResults.get(first.taskId) }));

    const privateTask = await doors.request({ requestId: 'private-1', text: '이 결과는 옆 사람에게 들리면 안 돼', picture: picture('two') });
    const privateRecord = tasks.get(privateTask.taskId)!;
    privateRecord.resolve({ fullResult: 'Private result: 42.', spokenSummary: 'Private result: 42.', privateResult: true });
    await Promise.resolve(); await Promise.resolve();
    const privateOnlyShown = shown.includes('Private result: 42.') && !speech.includes('Private result: 42.');
    if (!privateOnlyShown) return simWorldFailure('C3 expected a private result to be shown without speech', JSON.stringify({ speech, shown }));

    const duplicate = await Promise.all([
      doors.request({ requestId: 'same-request', chatId: 'chat-open', text: '같은 요청', picture: picture('three') }),
      doors.request({ requestId: 'same-request', chatId: 'chat-open', text: '같은 요청', picture: picture('three') }),
    ]);
    const exactlyOne = [...tasks.values()].filter((item) => item.input.requestId === 'same-request').length === 1
      && duplicate[0]!.taskId === duplicate[1]!.taskId;
    if (!exactlyOne) return simWorldFailure('E1 expected a repeated live-talk request to run once; observed duplicate task records', JSON.stringify(duplicate));

    const C1 = sentBeforeCompletion && resultSaid && fullResultInChat;
    const C2 = continued && talkContinuedWhileRunning && queued && progressAnswer;
    const C3 = privateOnlyShown;
    const E1 = queued && busyVoice;
    const E2 = questionSpoken && sameChatAnswer;
    const U1 = opened[0] === task.input.sessionId && task.input.text === '이 가격들 표로 만들어 줘' && talkContinuedWhileRunning && resultSaid && storedResults.get(first.taskId) === 'Price table: apples 10, pears 20.' && workFinishedAtMs - workStartedAtMs === EIGHT_SECONDS_MS;
    ctx.recorder.event('live-eyes.conditions', { C1, C2, C3, E1, E2, U1 });
    if (!U1) return simWorldFailure('U1 expected the first open chat task to keep the talk going and finish after eight seconds', JSON.stringify({ opened, elapsedMs: workFinishedAtMs - workStartedAtMs, talkContinuedWhileRunning, resultSaid, storedResult: storedResults.get(first.taskId) }));
    return { ok: true };
  },
}];

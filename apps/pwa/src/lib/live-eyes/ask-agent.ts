export type AgentTaskPhase = 'queued' | 'running' | 'waiting' | 'completed' | 'failed';

export interface MaskedPicture {
  readonly id: string;
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
  readonly maskedData: string;
  readonly redactions: number;
}

export interface AgentTaskInput {
  readonly requestId: string;
  readonly sessionId: string;
  readonly text: string;
  readonly picture: MaskedPicture;
}

export interface ChatTaskSnapshot {
  readonly taskId: string;
  readonly sessionId: string;
  readonly phase: AgentTaskPhase;
  readonly progress?: number;
  readonly question?: string;
  readonly result?: string;
  readonly error?: string;
}

export interface AgentTaskResult {
  readonly fullResult: string;
  readonly spokenSummary: string;
  readonly privateResult?: boolean;
}

export interface LiveAgentChat {
  /** This is the existing subscription-backed chat agent, not a new model. */
  sendTask(input: AgentTaskInput): Promise<{ taskId: string; completion: Promise<AgentTaskResult> }>;
  /** Read the task state from the chat, rather than guessing from a local timer. */
  readTask(taskId: string): Promise<ChatTaskSnapshot>;
  /** Answers the agent in the same chat and task. */
  answerTask(taskId: string, answer: string): Promise<void>;
  /** Lets a retry after a cut recover a task already recorded by the chat. */
  findTask?(requestId: string): Promise<ChatTaskSnapshot | undefined>;
}

export interface LiveEyesOutput {
  speak(text: string): void;
  showOnly(text: string): void;
}

export interface AgentTaskView extends ChatTaskSnapshot {
  readonly requestId: string;
}

interface TaskRecord {
  readonly requestId: string;
  snapshot: ChatTaskSnapshot;
  terminal: boolean;
  readSequence: number;
  announcedQuestion?: string;
  announcedProgress?: string;
}

const KNOWN_PHASES: readonly AgentTaskPhase[] = ['queued', 'running', 'waiting', 'completed', 'failed'];
const isPhase = (value: unknown): value is AgentTaskPhase => typeof value === 'string' && KNOWN_PHASES.includes(value as AgentTaskPhase);
const copy = (task: TaskRecord): AgentTaskView => ({ ...task.snapshot, requestId: task.requestId });
const validResult = (result: AgentTaskResult): boolean => typeof result.fullResult === 'string' && result.fullResult.trim().length > 0
  && typeof result.spokenSummary === 'string' && result.spokenSummary.trim().length > 0;

/** The brain-layer bridge: one subscription chat does the work, while this layer owns live progress and speech policy. */
export function createAgentAsker(chat: LiveAgentChat, output: LiveEyesOutput) {
  const tasks = new Map<string, TaskRecord>();
  const requestTasks = new Map<string, string>();
  const requests = new Map<string, Promise<AgentTaskView>>();

  const remember = (requestId: string, snapshot: ChatTaskSnapshot): TaskRecord => {
    const task: TaskRecord = { requestId, snapshot, terminal: snapshot.phase === 'completed' || snapshot.phase === 'failed', readSequence: 0 };
    tasks.set(snapshot.taskId, task);
    return task;
  };

  const fail = (task: TaskRecord, error: unknown): void => {
    if (task.terminal) return;
    task.terminal = true;
    task.snapshot = { ...task.snapshot, phase: 'failed', error: error instanceof Error ? error.message : String(error) };
  };

  const settle = async (task: TaskRecord, completion: Promise<AgentTaskResult>): Promise<void> => {
    try {
      const result = await completion;
      if (!validResult(result)) throw new Error('empty agent result');
      task.snapshot = { ...task.snapshot, phase: 'completed', progress: 100, result: result.fullResult };
      task.terminal = true;
      if (result.privateResult) output.showOnly(result.fullResult);
      else output.speak(result.spokenSummary);
    } catch (error) {
      fail(task, error);
    }
  };

  async function request(input: AgentTaskInput): Promise<AgentTaskView> {
    const existing = requests.get(input.requestId);
    if (existing) return existing;
    const knownTaskId = requestTasks.get(input.requestId);
    if (knownTaskId) {
      const known = tasks.get(knownTaskId);
      if (known) return copy(known);
    }
    const run = (async (): Promise<AgentTaskView> => {
      const recovered = await chat.findTask?.(input.requestId);
      if (recovered) {
        requestTasks.set(input.requestId, recovered.taskId);
        return copy(remember(input.requestId, recovered));
      }
      const sent = await chat.sendTask(input);
      if (!sent.taskId || typeof sent.completion?.then !== 'function') throw new Error('chat did not accept the task');
      requestTasks.set(input.requestId, sent.taskId);
      const task = remember(input.requestId, { taskId: sent.taskId, sessionId: input.sessionId, phase: 'running', progress: 0 });
      void settle(task, sent.completion);
      return copy(task);
    })();
    requests.set(input.requestId, run);
    try { return await run; } finally { requests.delete(input.requestId); }
  }

  async function progress(taskId: string): Promise<AgentTaskView> {
    const task = tasks.get(taskId);
    if (!task) throw new Error('unknown task');
    const sequence = ++task.readSequence;
    if (task.terminal) return copy(task);
    try {
      const observed = await chat.readTask(taskId);
      if (sequence !== task.readSequence || task.terminal) return copy(task);
      if (!isPhase(observed.phase)) throw new Error('unknown chat task state');
      task.snapshot = { ...observed, taskId, sessionId: task.snapshot.sessionId };
      if (observed.phase === 'completed' || observed.phase === 'failed') task.terminal = true;
      if (observed.phase === 'queued') {
        const waitingSentence = progressSentence(copy(task));
        if (waitingSentence !== task.announcedProgress) {
          task.announcedProgress = waitingSentence;
          output.speak(waitingSentence);
        }
      }
      if (observed.phase === 'waiting' && observed.question && observed.question !== task.announcedQuestion) {
        task.announcedQuestion = observed.question;
        output.speak(observed.question);
      }
      return copy(task);
    } catch (error) {
      fail(task, error);
      return copy(task);
    }
  }

  async function answer(taskId: string, text: string): Promise<AgentTaskView> {
    const task = tasks.get(taskId);
    if (!task) throw new Error('unknown task');
    if (!text.trim()) throw new Error('empty agent answer');
    try {
      await chat.answerTask(taskId, text.trim());
      if (!task.terminal) task.snapshot = { ...task.snapshot, phase: 'running', question: undefined, error: undefined };
    } catch (error) {
      fail(task, error);
    }
    return copy(task);
  }

  function progressSentence(view: AgentTaskView): string {
    switch (view.phase) {
      case 'queued': return 'It is waiting in the open chat.';
      case 'running': return `It is working in the chat${typeof view.progress === 'number' ? ` (${view.progress}%).` : '.'}`;
      case 'waiting': return view.question ? `The agent asks: ${view.question}` : 'The agent is waiting for an answer in the chat.';
      case 'completed': return 'It is done. The full result is in the chat.';
      case 'failed': return `It failed in the chat${view.error ? `: ${view.error}` : '.'}`;
    }
  }

  return { request, progress, answer, progressSentence };
}

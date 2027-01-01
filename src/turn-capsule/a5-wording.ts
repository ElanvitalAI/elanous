// CAPSULE-A5 — 모델 계약 문구(OP 결정 #89815 · 내부 문서 `TURN-CAPSULE-EVENTS` §3.2-A5):
// 20261118-92460 한 갈래 문구(A3 #38772~#38779 착지 반영) — 스위치 없는 단일 A5 상수.
// 명시적 배경 실행은 새 턴 사건으로 결과를 전달하며 폴링 도구는 즉시 상태만 본다.

export interface A5Wordings {
  readonly agentOutputDescription: string;
  readonly agentOutputTimeoutParam: string;
  readonly agentOutputWaitHint: string;
  readonly agentLaunchContract: string;
  readonly agentWaitForSlot: string;
  readonly agentRunInBackground: string;
  readonly shellPollDescription: string;
  readonly runShellMode: string;
}

export const A5: A5Wordings = {
  agentOutputDescription: "Peek at the current state of a background AgentTask by id. Pairs with Agent background launches. block=false (default) returns immediately: retrievalStatus='not_ready' while the task is still pending/running, else the terminal result. block=true waits up to timeoutMs for terminal state and returns retrievalStatus='timeout' if the wait elapses — a completed task always returns its result. The default flow is fire-and-forget: once a background task is launched, finish this turn — the result arrives on its own as a new turn event (<task-notification> for follow-up, one chat line for supplement). Do not loop on this tool waiting for completion.",
  agentOutputTimeoutParam: "Upper bound on one blocking peek when block=true, clamped to the hard cap. Keep it short: this is a status check, not a wait for the result — the result arrives on its own as a new turn event. Ignored when block=false.",
  agentOutputWaitHint: "end your turn — the result arrives on its own as a new turn event (<task-notification>)",
  agentLaunchContract: "and hand off long investigations; set run_in_background=true to launch in the background — the spawn returns immediately and the worker's final message arrives on the next turn as a <task-notification>. Contract: once launched, finish this turn — do not poll for the child. End that turn with one line naming what is running and what it will deliver; never end it by saying the work could not be done. Delivery differs by completion_delivery: \"follow-up\" (default) results arrive as a new turn event (<task-notification>); \"supplement\" results arrive as one concise chat line and never reopen a TUI turn.\nFor parallel research, prefer completion_delivery=\"supplement\" and budget_minutes=8: ask each child for its best verified evidence within the budget; late results appear as one chat line without reopening a TUI turn. At the fan-out ceiling (sized from this host's RAM and CPU, at least 11 live background agents) a new launch runs on a worker host when one is free — its result still arrives here as one <task-notification> by task id — else waits on the shared admission queue by default and spawns as soon as a slot reopens; only an explicit wait_for_slot=false gets the immediate \"NOT SPAWNED\" refusal.\n\nThe sub-agent inherits the parent-provided tool catalog by default (Agent recursion is removed) and its own turn budget (default 20). It returns ONE final message: synchronously by default, or as a <task-notification> user message (or one supplement chat line) in background mode. Pass everything the worker needs (data, persona, framing) inside `prompt` — the worker ",
  agentWaitForSlot: "Only meaningful with run_in_background. Default true: when the per-session fan-out ceiling (sized from this host's RAM and CPU, at least 11 live background agents) is full and no worker host is free, this launch waits on the shared admission queue and spawns as soon as a live background agent finishes. Waiting subagent spawns (ones that name a subagent_type) are admitted before general-purpose ones; launches of the same class keep arrival order. Pass false explicitly to skip the queue and get the immediate \"NOT SPAWNED\" refusal — then re-issue the launch later.",
  agentRunInBackground: "Default false: waits for the child up to a cap, then detaches it. When true, returns the spawn handle immediately instead of waiting for completion. The child keeps running; its final message arrives in your next turn as a <task-notification> user message. When false, the call waits for the child only up to a cap, then detaches it — the detached child's result still arrives as a <task-notification>. Use for long-running explorations (multi-minute research, 10+ tool calls) so you can keep working in parallel.",
  shellPollDescription: "Read the current state of a shell-runner handle by id — immediate status only. Returns status, elapsed, and exit code if the command has resolved. Does not block. A backgrounded command finishes on its own and its completion arrives as a new turn event — do not poll in a loop waiting for it to finish.",
  runShellMode: "Shell-runner mode. Omit for the legacy argv-only path. 'inline' captures command output; 'bg' registers it for later ShellPoll (completion also arrives on its own as a turn event — do not poll in a loop).",
};
export function a5Wordings(): A5Wordings { return A5; }

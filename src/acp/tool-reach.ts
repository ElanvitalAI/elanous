// CODING-AGENT-ASKS — every tool of the daemon's widest surface («webterm») is either asked about before it runs
// by name (tool-approval.ts) or has its line here. A test fails on a tool that has neither: a new tool cannot slip in unnoticed.
// «OPEN:» = it can start a program, write outside its own records or use the network, and nobody is asked today.

export const NOT_ASKED: Readonly<Record<string, string>> = {
  // Reads, or shows something in this chat.
  Read: 'reads a file', Grep: 'searches files', NotesSearch: 'reads the notes folder', NotesRead: 'reads a note',
  Plan: 'shows a plan', MarkStepDone: 'marks a plan step', AskUserQuestion: 'asks the person', app_card: 'shows a card',
  KnowledgeQuery: 'reads knowledge packs', capability_search: 'reads the list of abilities', author_weave: 'draws a draft card; applies nothing',
  propose_schedule: 'shows a card the person confirms', AcpSessionList: 'reads stored sessions', AcpSessionStatus: 'reads a session',
  AcpSessionJoin: 'reads what a session said', AcpSessionClose: 'ends a turn of a session', AcpSessionCancel: 'ends a turn of a session',
  WebTerminalList: 'reads the terminal list', WebTerminalSnapshot: 'reads a screen', WebTerminalScreenshot: 'reads a screen', LiveCameraFrame: 'reads the frame the person is sending',
  PtyShellPoll: 'reads output', PtyShellList: 'reads the list', PtyShellSnapshot: 'reads a screen', PtyShellScreenshot: 'reads a screen', PtyShellResize: 'resizes a screen', PtyShellKill: 'ends a terminal',
  memory_recall: 'reads memory', self_recall: 'reads memory', context_now: 'reads records', ops_status: 'reads records', logs_query: 'reads logs', app_code: 'reads the source of Elanous and logs', coo_admin: 'reads tasks',
  release_status: 'reads records', ops_seats: 'reads records', decisions_pending: 'reads records', proact_meter: 'reads records', elanous_skills_list: 'reads the skill list',
  autopilot_missions: 'reads and refines its own records', creative_cost: 'asks a price', creative_account: 'reads the account', creative_jobs: 'reads jobs', app_build_plan: 'asks a model for a plan',
  // Writes only Elanous's own records.
  NoteKeep: 'adds a note to the person\'s own Saved list on this computer; changes no other', memory_save: 'saves a memory the person asked for', mission_decide: 'writes a decision record', session_manage: 'reads and manages stored chats',
  remind_me: 'sets or takes back a reminder on the person\'s own phone, as they asked; no AI runs when it rings',
  NotificationQuietHours: 'owner-only setting of its own notices', release_change: 'asks the person itself before it writes', app_create: 'writes a new artifact file of its own',
  film_trim: 'shows the person the table of cuts and asks itself; writes one new film beside the old one',
  // Looks on the network.
  PlacesNear: 'reads nearby places',
  WebSearch: 'searches the public web', BrowserRead: 'fetches a page to read', BrowserNavigate: 'opens a page in its own browser', watch_promise: 'looks at an address again later', fact_check: 'looks up public sources',
  PagePicture: 'takes one picture of the public web or of this chat; any other file is asked about in the chat',
  EditPicture: 'takes one picture of this chat to the person\'s own ChatGPT or Google account (nothing paid by use) and adds a new one; the old one stays',
  firecrawl: 'OPEN: fetches and crawls a site through a paid service',
  // Starts a coding AI: asked about in the person's own chat (coding-agent-ask.ts); other roads are as before.
  SpawnCodingAgentHeadless: 'asked in the chat: starts a coding AI', DriveCodingAgentHeadless: 'asked in the chat: starts a coding AI',
  SelfImplement: 'asked in the chat: starts the harness', app_fix: 'asked in the chat: hands a repair to the fleet', ElanousHold: 'asked in the chat: starts an Elanous terminal',
  AcpSessionCreate: 'asked in the chat: starts a coding AI', AcpSessionResume: 'asked in the chat: starts a coding AI again',
  AcpSessionSpawnSub: 'asked in the chat: starts a coding AI', AcpSessionStartBackground: 'asked in the chat: starts a coding AI',
  AcpPlanThenExecute: 'asked in the chat, once for the whole plan', AcpSessionSend: 'asked in the chat unless the person said yes to that session',
  PtyControl: 'typing and ending are asked about in the chat; looking is not', RelayShellPrompt: 'asks the person and types their answer',
  // Starts work, writes outside, or sends — and nobody is asked today.
  convene_organ: 'told in one line with the way to stop it: starts an agent team', work_together: 'told in one line: starts a bounded group of local reading members', se_build: 'told in one line when a build is stopped', skill_exec: 'told in one line: runs a skill, whose own tools ask',
  app_build: 'OPEN: builds and publishes an app (its own approval step, not checked here)', app_deploy: 'OPEN: publishes an app (its own approval step, not checked here)',
  creative_generate: 'OPEN: spends credits (its own checks, not checked here)', creative_workflow: 'OPEN: spends credits (its own checks, not checked here)',
  creative_widget_generate: 'OPEN: starts a creative job (its own checks, not checked here)', creative_upload: 'asked in the owner chat: sends a file outside', creative_soul_id: 'asked in the owner chat to train (spends); listing is not',
  PagePart: 'OPEN: makes a page take bookings from others', schedule_manage: 'asked in the owner chat to delete a job, or when its command sends, pays or deletes; else told in one line', ElsControl: 'OPEN: controls els panes',
};

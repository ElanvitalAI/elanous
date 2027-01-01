// TERMINAL-TEAM — what the one line of the chat can do with a terminal of a team; the line itself reads the record of the run.
//   POST /v1/terminal-teams { session, team, do: 'stop' }            ends the team, or closes the terminals it left open
//   POST /v1/terminal-teams { session, team, do: 'show', member }    brings that member's terminal forward
//   POST /v1/terminal-teams { session, team, do: 'ended' }           names the terminals of a team that is over which may go
//   POST /v1/terminal-teams { session, team, do: 'close-ended', terminals }   closes those of them that the person was shown
// Only the person's own page: it cannot start a team and cannot type for the person.

export interface TerminalTeamsDeps {
  readonly authorize: (req: Request) => boolean;
  readonly stop: (session: string, team: string) => Promise<{ readonly ok: boolean } | null>;
  readonly ended: (session: string, team: string, close?: readonly string[]) => Promise<{ readonly ok: boolean; readonly ended: readonly { readonly name: string; readonly terminalId: string }[] } | null>;
  readonly show: (session: string, team: string, member: string) => Promise<{ readonly ok: boolean } | null>;
}

export async function handleTerminalTeams(req: Request, deps: TerminalTeamsDeps): Promise<Response> {
  if (!deps.authorize(req)) return Response.json({ error: 'unauthorized' }, { status: 401 });
  if (req.method !== 'POST') return Response.json({ error: 'method-not-allowed' }, { status: 405 });
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  const { session, team, member } = body ?? {};
  if (typeof session !== 'string' || typeof team !== 'string') return Response.json({ error: 'session and team are missing' }, { status: 400 });
  const done = body?.do === 'stop' ? await deps.stop(session, team)
    : body?.do === 'ended' ? await deps.ended(session, team)
    : body?.do === 'close-ended' && Array.isArray(body.terminals) ? await deps.ended(session, team, body.terminals.map(String))
    : body?.do === 'show' && typeof member === 'string' ? await deps.show(session, team, member) : undefined;
  if (done === undefined) return Response.json({ error: 'do is stop, show, ended or close-ended' }, { status: 400 });
  return done ? Response.json(done) : Response.json({ error: 'There is no such team in this chat.' }, { status: 404 });
}

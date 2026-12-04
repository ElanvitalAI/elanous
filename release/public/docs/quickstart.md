# Quickstart

From an installed `elanous` to a first change made for you. The first time takes a few steps: open a new shell (or `source` your shell profile) so `elanous` is on your PATH, sign in with the ChatGPT device code (open the link it shows and type the code by hand), and answer first-time setup the first time you run `elanous` — it asks again which model provider to use and asks for your Obsidian vault path. After that, one sentence starts the work. Signing in to GitHub (`gh`) lets it open pull requests.

## 1. See what is missing

If you have not installed Elanous yet, follow the [installation guide](install.md) for your operating system first. Open a new terminal after installation so `elanous` is on your PATH.

```bash
elanous doctor
```

`doctor` is a report, not a gate: it exits 0 even with nothing configured. For each credential it says whether it resolves, where it came from, what it unlocks, and whether a free fallback exists. Its readiness section names anything that would trip you up next, with one command each; `elanous doctor --fix` shows the repairs it can make for you, and `--fix --yes` applies them.

Read the readiness report before proceeding. If the command is not found, return to the [installation guide](install.md) and check your PATH. If the report identifies a setup step needed for the task you want to run, resolve it before continuing; optional integrations can be configured when you need them.

## 2. Sign in to a model

The main path is a **subscription**, not an API key:

```bash
elanous login openai-codex                     # ChatGPT device-code sign-in
elanous login status                           # which providers have tokens
# with the default llm.provider=auto, a ChatGPT sign-in is used first
```

Other choices (xAI Grok, OpenRouter for Kimi / GLM / Qwen, Anthropic, Gemini, a local model) are in [providers](providers.md).

## 3. Ask for a change

Go to the project you want changed and say what you want in one sentence:

```bash
cd ~/my-project
elanous harness say "add a Usage section to the README with the three commands a new user runs"
```

What happens:

1. elanous writes a goal from your sentence,
2. works on it in a separate git worktree (your working tree is not touched),
3. runs the project's tests for the files it changed,
4. reviews its own change and reworks it if the review finds problems,
5. finishes with a pull request (when the repository has a GitHub remote and `gh` is signed in) or with a branch you can merge yourself (no remote).

Add `--no-auto-merge` if you want to merge pull requests yourself. Add `--dry-run` to see the plan without starting.

Running the harness on a repository other than elanous itself is new and not fully measured yet (see [harness › Other repositories](harness.md#other-repositories)) — start with `--dry-run`, and use `--no-auto-merge` so you review and merge the pull request yourself.

## 4. Talk to it directly

```bash
elanous ask "what does src/app.ts do?"   # one question, one answer
elanous agent "why is the build failing?" # one turn with file and shell tools
elanous                                    # the terminal UI
```

## 5. Open the web app (optional)

To use the web app, start the local daemon and open its link. This is separate from asking a question in the terminal above.

```bash
elanous nexus run      # start the daemon; the web app is served with it
elanous nexus show     # prints the web app link (usually http://127.0.0.1:31415/app/)
```

Or run `elanous start` — it looks for a model (offering sign-in if it finds none), starts the daemon if needed and opens the web app. Add `--tui` for the terminal UI instead.

On first open it takes you to model setup. See [Web app](pwa.md).

## Where to look next

- [commands](commands.md) — the commands you will actually use
- [configuration](configuration.md) — where settings live and how to change them
- [troubleshooting](troubleshooting.md) — messages that look like one thing and mean another

## 0.3.39: choose a safe first task

This release adds a user path for extending and checking Elanous before you let a definition run in a real workflow:

1. Install a plugin only after reviewing its declared capabilities: [Plugins](plugins.md).
2. For your own agent or bundle, inspect and lint the YAML before using it: [YAML definitions](yaml-definitions.md).
3. Use a simulation world or the bundle simulator to check supported behavior in isolation: [Simulation worlds](simulation-worlds.md). Bundle simulation installs supported units into a temporary universe; it does **not** start a runtime or run a judge.
4. Sign in to an eligible subscription and inspect routing before configuring paid fallbacks: [Subscription-first setup](codex-subscription.md#subscription-first).
5. Review the loop-agent fleet and its audit trail before changing supervision: [Loop agents](loop-agents.md#agent-definitions-and-auditing).

A successful lint or simulation is evidence for the check it ran, not proof that a live integration, production runtime, or unrelated configuration is ready. See [Elanous 0.3.39](0.3.39.md) for the release summary.

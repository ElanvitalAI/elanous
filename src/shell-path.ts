// The PATH this process was started with — what the person's shell has — captured before ensure-bin-path widens process.env.PATH for
// elanous' own subprocesses. No side effects: ensure-bin-path imports it first (ESM evaluates it before the widening), and
// `eln doctor --onboarding` judges «on PATH» against it (12-10 minih clean macOS user: `claude` in ~/.local/bin read «on PATH» while a
// new terminal said «command not found»).
export const SHELL_PATH_AT_START: string | undefined = process.env.PATH;

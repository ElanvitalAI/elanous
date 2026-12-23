// Shared data shapes for scenario orchestration and transport.
export type Install = { args: string[]; dir: string; exe: string; uninstall_display_re: string };
export type Capture = { fps: number; stop_timeout_sec: number; mask_name_re: string; vision?: 'uia-v1' };
export type DeploySettings = { installer: string; install: Install; capture?: Capture };

export type Step = {
  id: string; action: 'launch' | 'wait_window' | 'click' | 'invoke' | 'type' | 'expect' | 'run_cli';
  timeout_sec: number; timeout_key?: string; target: string | { title_re: string; control_type?: string; auto_id?: string; name?: string };
  new_only?: boolean; skip?: string;
  window?: { title_re: string };
  expect?: { exists?: boolean; value?: string; absent_re?: string; rc?: number };
  irreversible: boolean; approved?: boolean; needs_human?: 'uac'; text?: string;
};
export interface ScenarioTransport {
  /** Read-only preflight. A failure may select another host before any deployment. */
  probe?(): Promise<void>;
  deploy(steps: Step[], settings: DeploySettings): Promise<void>;
  run(): AsyncIterable<string>;
  fetch(artifacts: string[]): Promise<void>;
  /** Called after every run, however it ended. True only when the remote work is confirmed to have ended; the host stays locked otherwise. */
  stop(): Promise<boolean>;
}

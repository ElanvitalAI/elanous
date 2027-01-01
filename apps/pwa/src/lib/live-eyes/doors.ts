import { createAgentAsker, type AgentTaskInput, type AgentTaskView, type LiveAgentChat, type LiveEyesOutput, type MaskedPicture } from './ask-agent';
import { agentWorkSentence } from './agent-work-rule';

export interface LiveTalkPicture {
  readonly id: string;
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
  /** Already captured by the camera path; this is the only image data allowed into the chat. */
  readonly maskedData: string;
  readonly redactions: number;
  readonly wholeScreen?: boolean;
  readonly containsCredentials?: boolean;
}

export interface LiveTalkRequest {
  readonly requestId: string;
  readonly text: string;
  readonly picture: LiveTalkPicture;
  readonly chatId?: string;
}

export interface LiveEyesDoors {
  request(request: LiveTalkRequest): Promise<AgentTaskView>;
  progress(taskId: string): Promise<AgentTaskView>;
  answer(taskId: string, text: string): Promise<AgentTaskView>;
  progressSentence(view: AgentTaskView): string;
}

/** Reject unsafe camera payloads and expose only the privacy-masked picture to the subscription chat. */
export function maskPicture(picture: LiveTalkPicture): MaskedPicture {
  if (picture.wholeScreen) throw new Error('whole-screen pictures are not allowed');
  if (picture.containsCredentials) throw new Error('pictures containing credentials are not allowed');
  if (!picture.id || !picture.mimeType || !picture.maskedData) throw new Error('a masked picture is required');
  return {
    id: picture.id,
    mimeType: picture.mimeType,
    width: picture.width,
    height: picture.height,
    maskedData: picture.maskedData,
    redactions: picture.redactions,
  };
}

/** The live-talk door. It chooses the open chat or creates one, then delegates to that chat's existing agent. */
export function createLiveEyesDoors(options: {
  readonly chat: LiveAgentChat;
  readonly output: LiveEyesOutput;
  readonly openChat: () => Promise<string>;
}): LiveEyesDoors {
  const asker = createAgentAsker(options.chat, options.output);
  return {
    async request(request: LiveTalkRequest): Promise<AgentTaskView> {
      const text = agentWorkSentence(request.text);
      const sessionId = request.chatId ?? await options.openChat();
      if (!sessionId) throw new Error('no chat is available');
      const input: AgentTaskInput = {
        requestId: request.requestId,
        sessionId,
        text,
        picture: maskPicture(request.picture),
      };
      return asker.request(input);
    },
    progress: asker.progress,
    answer: asker.answer,
    progressSentence: asker.progressSentence,
  };
}

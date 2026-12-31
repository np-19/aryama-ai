import type { ChatMessage } from '../types/api';
import { type StagedAttachment } from '../store/useChatStore';
import { type NormalizedHistoryMessage, type RawHistoryMessage } from '../lib/messages';

export interface TurnErrorDetails {
  retryable: boolean;
  requestId: string | null;
}
export interface TurnAttachmentInput {
  file?: File;
  existingFileId?: string;
  name?: string;
  size?: number | null;
  isImage?: boolean;
  is_image?: boolean;
  url?: string | null;
  previewFile?: File | null;
}

export interface ChatTurnOptions {
  truncateFromMessageId?: string | null;
  skipSaveUserMessage?: boolean;
  isRetry?: boolean;
  earlier?: NormalizedHistoryMessage[] | null;
}

export type ChatTurnAttachment = File | TurnAttachmentInput | StagedAttachment;

export interface TurnAttachment {
  file?: File;
  existingFileId?: string;
  name: string;
  size?: number;
  isImage: boolean;
  url: string | null;
}

export interface TurnRequest {
  text: string;
  attachments: TurnAttachment[];
  temporaryMemory: boolean;
}

export type FailedTurnState =
  | { kind: 'send'; request: TurnRequest; userMsgId?: string }
  | { kind: 'edit'; messageId: string; text: string }
  | { kind: 'regenerate' };

export interface UseChatTurnParams {
  sessionId: string | null;
  activeSpaceId: string | null;
  authenticated: boolean;
  history: Array<RawHistoryMessage | ChatMessage> | undefined;
}

export interface UseChatTurnResult {
  messages: NormalizedHistoryMessage[];
  turnError: string | null;
  turnErrorDetails: TurnErrorDetails | null;
  setTurnError: React.Dispatch<React.SetStateAction<string | null>>;
  handleSend: (
    text: string,
    attachmentsOrFile?: ChatTurnAttachment | ChatTurnAttachment[],
    options?: { truncateFromMessageId?: string | null; temporaryMemory?: boolean }
  ) => boolean;
  handleEditPrompt: (messageId: string, nextContent: string) => void;
  handleRegenerate: () => void;
  handleRetry: () => void;
  handleShowVersion: (messageId: string) => void;
  switchingVersion: boolean;
}

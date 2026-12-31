import { create } from 'zustand';
import type { TurnUsage } from '../types/api';
import type { MemoryUsedLike } from '../lib/inspector';

export interface StagedAttachment {
  id: string;
  file?: File;
  existingFileId?: string;
  name?: string;
  size?: number;
  type?: string;
  isImage?: boolean;
  previewUrl?: string | null;
  staged?: boolean;
  [key: string]: unknown;
}

export interface StreamingTool {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result: unknown;
  status: 'running' | 'completed' | 'failed';
  duration_ms: number | null;
  engine?: string | null;
}

export interface TurnSnapshot {
  content: string;
  reasoning: string | null;
  reasoningDurationMs: number | null;
  tools: StreamingTool[];
  images: string[];
  usage: TurnUsage | null;
  memoriesUsed: MemoryUsedLike[];
}

export interface ChatState {
  selectedModel: string | null;
  thinkingMode: string;
  selectedModelSpaceId: string | null | undefined;
  thinkingOverride: string | null;
  setSelectedModel: (selectedModel: string | null, selectedModelSpaceId?: string | null) => void;
  setThinkingMode: (thinkingOverride: string | null) => void;
  restoreGuestChoices: () => void;
  saveGuestChoices: (model: string | null | undefined, thinking: string | null | undefined) => void;

  prompt: string;
  setPrompt: (prompt: string) => void;

  attachments: StagedAttachment[];
  addAttachments: (newItems?: StagedAttachment[]) => void;
  removeAttachment: (id: string) => void;
  clearAttachments: () => void;

  isStreaming: boolean;
  streamingContent: string;
  // The model's thinking before it answers (reasoning models). Live only, not saved.
  streamingReasoning: string;
  reasoningStartedAt: number | null;
  reasoningEndedAt: number | null;
  activePrompt: string;
  activeAttachments: StagedAttachment[];
  currentTools: StreamingTool[];
  currentImages: string[];
  currentMemoriesUsed: MemoryUsedLike[];
  activeSessionId: string | null;
  setActiveSessionId: (activeSessionId: string | null) => void;
  setCurrentMemoriesUsed: (currentMemoriesUsed: MemoryUsedLike[]) => void;
  currentUsage: TurnUsage | null;
  abortController: AbortController | null;

  startTurn: (prompt?: string, attachments?: StagedAttachment[]) => void;
  appendToken: (text: string) => void;
  appendReasoning: (text: string) => void;
  replaceStreamingContent: (text: string) => void;
  addToolStart: (payload: { tool: string; args?: Record<string, unknown> }) => void;
  addToolEnd: (payload: {
    tool: string;
    args?: Record<string, unknown>;
    result?: unknown;
    duration_ms?: number | null;
    error?: unknown;
    engine?: string | null;
  }) => void;
  updateStreamingUI: (payload: { id: string; tier?: string; title?: string; code?: string }) => void;
  addImage: (url: string) => void;
  setCurrentUsage: (currentUsage: TurnUsage | null) => void;
  setAbortController: (abortController: AbortController | null) => void;
  abortStream: () => void;
  getTurnSnapshot: () => TurnSnapshot;
  resetTurn: () => void;
}

const createId = (): string =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `tool-${Date.now()}-${Math.random().toString(16).slice(2)}`;

function readGuestChoices(): { selectedModel: string | null; thinkingMode: string } {
  try {
    return {
      selectedModel: localStorage.getItem('bench.selectedModel'),
      thinkingMode: localStorage.getItem('bench.thinkingMode') || 'balanced'
    };
  } catch {
    return { selectedModel: null, thinkingMode: 'balanced' };
  }
}

export const useChatStore = create<ChatState>((set, get) => ({
  ...readGuestChoices(),
  selectedModelSpaceId: undefined,
  thinkingOverride: null,
  setSelectedModel: (selectedModel, selectedModelSpaceId) =>
    set({ selectedModel, selectedModelSpaceId }),
  setThinkingMode: (thinkingOverride) => set({ thinkingOverride }),
  restoreGuestChoices: () =>
    set({
      ...readGuestChoices(),
      selectedModelSpaceId: undefined,
      thinkingOverride: null
    }),
  saveGuestChoices: (model, thinking) => {
    try {
      if (model && !model.startsWith('connected:')) localStorage.setItem('bench.selectedModel', model);
      if (thinking) localStorage.setItem('bench.thinkingMode', thinking);
    } catch {
      // Guest chat can still work without browser storage.
    }
  },

  prompt: '',
  setPrompt: (prompt) => set({ prompt }),

  attachments: [],
  addAttachments: (newItems = []) =>
    set((state) => ({
      attachments: [...state.attachments, ...newItems].slice(0, 10)
    })),
  removeAttachment: (id) =>
    set((state) => {
      const target = state.attachments.find((item) => item.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return { attachments: state.attachments.filter((item) => item.id !== id) };
    }),
  clearAttachments: () => {
    const current = get().attachments || [];
    current.forEach((item) => {
      if (item?.previewUrl) URL.revokeObjectURL(item.previewUrl);
    });
    set({ attachments: [] });
  },

  isStreaming: false,
  streamingContent: '',
  // The model's thinking before it answers (reasoning models). Live only, not saved.
  streamingReasoning: '',
  reasoningStartedAt: null,
  reasoningEndedAt: null,
  activePrompt: '',
  activeAttachments: [],
  currentTools: [],
  currentImages: [],
  currentMemoriesUsed: [],
  activeSessionId: null,
  setActiveSessionId: (activeSessionId) => set({ activeSessionId }),
  setCurrentMemoriesUsed: (currentMemoriesUsed) => set({ currentMemoriesUsed }),
  currentUsage: null,
  abortController: null,

  startTurn: (prompt = '', attachments = []) =>
    set({
      isStreaming: true,
      streamingContent: '',
      streamingReasoning: '',
      reasoningStartedAt: null,
      reasoningEndedAt: null,
      activePrompt: prompt || '',
      activeAttachments: Array.isArray(attachments) ? attachments : [],
      currentTools: [],
      currentImages: [],
      currentMemoriesUsed: [],
      currentUsage: null,
      abortController: null
    }),

  appendToken: (text) =>
    set((state) => ({
      streamingContent: state.streamingContent + text,
      // The first answer token ends the thinking.
      reasoningEndedAt:
        state.reasoningStartedAt && !state.reasoningEndedAt ? Date.now() : state.reasoningEndedAt
    })),
  appendReasoning: (text) =>
    set((state) => ({
      streamingReasoning: state.streamingReasoning + text,
      reasoningStartedAt: state.reasoningStartedAt ?? Date.now(),
      // Thinking again after a tool call: count it as one stretch.
      reasoningEndedAt: null
    })),
  // The backend trimmed the reply (it was stuck repeating itself).
  replaceStreamingContent: (text) => set({ streamingContent: text }),

  addToolStart: ({ tool, args }) =>
    set((state) => ({
      reasoningEndedAt:
        state.reasoningStartedAt && !state.reasoningEndedAt ? Date.now() : state.reasoningEndedAt,
      currentTools: [
        ...state.currentTools,
        {
          id: createId(),
          name: tool,
          args: args || {},
          result: null,
          status: 'running',
          duration_ms: null
        }
      ]
    })),

  addToolEnd: ({ tool, args, result, duration_ms, error, engine }) =>
    set((state) => {
      const tools = [...state.currentTools];
      let target = -1;
      for (let index = tools.length - 1; index >= 0; index -= 1) {
        if (tools[index].name === tool && tools[index].status === 'running') {
          target = index;
          break;
        }
      }
      if (target === -1) return state;
      const resultObj =
        result && typeof result === 'object' && !Array.isArray(result)
          ? (result as Record<string, unknown>)
          : null;
      const firstArrItem =
        Array.isArray(result) && result[0] && typeof result[0] === 'object'
          ? (result[0] as Record<string, unknown>)
          : null;
      const detectedEngine =
        engine ||
        (typeof firstArrItem?.engine === 'string' ? firstArrItem.engine : null) ||
        (typeof resultObj?.engine === 'string' ? resultObj.engine : null) ||
        null;
      const nextArgs =
        args && typeof args === 'object' && Object.keys(args).length > 0 ? args : tools[target].args;
      tools[target] = {
        ...tools[target],
        args: nextArgs,
        result,
        duration_ms: duration_ms ?? null,
        engine: detectedEngine,
        status: error ? 'failed' : 'completed'
      };
      return { currentTools: tools };
    }),

  updateStreamingUI: ({ id, tier, title, code }) =>
    set((state) => {
      const tools = [...state.currentTools];
      let target = -1;
      for (let index = tools.length - 1; index >= 0; index -= 1) {
        if (tools[index].name === 'render_inline_ui' && tools[index].status === 'running') {
          const existingResult = tools[index].result as { ui_block?: { id?: string } } | null;
          if (!existingResult?.ui_block?.id || existingResult.ui_block.id === id) {
            target = index;
            break;
          }
        }
      }
      const nextResult = {
        ok: true,
        streaming: true,
        ui_block: { id, tier, title, code }
      };
      if (target === -1) {
        tools.push({
          id: createId(),
          name: 'render_inline_ui',
          args: { tier, title },
          result: nextResult,
          status: 'running',
          duration_ms: null
        });
      } else {
        tools[target] = { ...tools[target], result: nextResult };
      }
      return { currentTools: tools };
    }),

  addImage: (url) =>
    set((state) => ({ currentImages: [...state.currentImages, url] })),

  setCurrentUsage: (currentUsage) => set({ currentUsage }),

  setAbortController: (abortController) => set({ abortController }),

  abortStream: () => {
    const controller = get().abortController;
    if (controller) controller.abort();
  },

  getTurnSnapshot: () => {
    const state = get();
    const reasoning = state.streamingReasoning.trim() || null;
    const reasoningDurationMs =
      reasoning && state.reasoningStartedAt
        ? Math.max(0, (state.reasoningEndedAt || Date.now()) - state.reasoningStartedAt)
        : null;
    return {
      content: state.streamingContent,
      reasoning,
      reasoningDurationMs,
      tools: state.currentTools,
      images: state.currentImages,
      usage: state.currentUsage,
      memoriesUsed: state.currentMemoriesUsed
    };
  },

  resetTurn: () =>
    set({
      isStreaming: false,
      streamingContent: '',
      streamingReasoning: '',
      reasoningStartedAt: null,
      reasoningEndedAt: null,
      activePrompt: '',
      activeAttachments: [],
      currentTools: [],
      currentImages: [],
      currentMemoriesUsed: [],
      currentUsage: null,
      abortController: null
    })
}));

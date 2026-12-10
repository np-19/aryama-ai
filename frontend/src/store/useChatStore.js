import { create } from 'zustand';

const createId = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `tool-${Date.now()}-${Math.random().toString(16).slice(2)}`;

export const useChatStore = create((set, get) => ({
  selectedModel:
    typeof window !== 'undefined'
      ? localStorage.getItem('bench.selectedModel')
      : null,
  setSelectedModel: (model) => {
    if (typeof window !== 'undefined') {
      if (model && !model.startsWith('connected:')) localStorage.setItem('bench.selectedModel', model);
      else localStorage.removeItem('bench.selectedModel');
    }
    set({ selectedModel: model });
  },

  // How hard reasoning models think: fast | balanced | deep. Ignored by other models.
  thinkingMode:
    typeof window !== 'undefined'
      ? localStorage.getItem('bench.thinkingMode') || 'balanced'
      : 'balanced',
  setThinkingMode: (thinkingMode) => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('bench.thinkingMode', thinkingMode);
    }
    set({ thinkingMode });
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
  // Starts from the URL so a temporary link doesn't flash the normal screen first;
  // AppShell keeps it in sync (and turns it off for guests).
  isTemporaryChat:
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('temporary-chat') === 'true',
  setIsTemporaryChat: (isTemporaryChat) => set({ isTemporaryChat }),
  // Personalized temporary chats read memory (never write it). Default on, as in ChatGPT.
  temporaryPersonalized:
    typeof window !== 'undefined'
      ? localStorage.getItem('bench.temporaryPersonalized') !== 'false'
      : true,
  setTemporaryPersonalized: (temporaryPersonalized) => {
    try {
      localStorage.setItem('bench.temporaryPersonalized', String(Boolean(temporaryPersonalized)));
    } catch {
      /* ignore */
    }
    set({ temporaryPersonalized: Boolean(temporaryPersonalized) });
  },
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

  addToolEnd: ({ tool, result, duration_ms, error, engine }) =>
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
      const detectedEngine =
        engine ||
        (Array.isArray(result) && result[0]?.engine) ||
        (typeof result === 'object' && result?.engine) ||
        null;
      tools[target] = {
        ...tools[target],
        result,
        duration_ms,
        engine: detectedEngine,
        status: error ? 'failed' : 'completed'
      };
      return { currentTools: tools };
    }),

  addImage: (url) =>
    set((state) => ({ currentImages: [...state.currentImages, url] })),

  setCurrentUsage: (currentUsage) => set({ currentUsage }),

  setStreaming: (isStreaming) => set({ isStreaming }),
  setAbortController: (abortController) => set({ abortController }),

  abortStream: () => {
    const controller = get().abortController;
    if (controller) controller.abort();
  },

  getTurnSnapshot: () => {
    const state = get();
    return {
      content: state.streamingContent,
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

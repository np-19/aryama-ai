export const APP_NAME = 'Aryama';
export const QUICK_CHAT_PATH = '/quick-chat';

/**
 * Validates post-login redirect targets to internal workspace paths, rewriting legacy URLs.
 */
export const safeReturnPath = (path: unknown): string => {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) return '/';
  if (path === '/app' || path === '/spaces') return '/';
  if (path.startsWith('/app/')) return `/c/${path.slice(5)}`;
  if (path === `${QUICK_CHAT_PATH}/history`) return QUICK_CHAT_PATH;
  if (
    path === '/' ||
    path === '/files' ||
    path === QUICK_CHAT_PATH ||
    path.startsWith('/s/') ||
    path.startsWith('/c/') ||
    path.startsWith('/uc/')
  ) {
    return path;
  }
  return '/';
};

export interface ToolMetaEntry {
  label: string;
  running?: string;
  short: string;
}

export const TOOL_META: Record<string, ToolMetaEntry> = {
  calculator: { label: 'Calculator', short: 'CALC' },
  clock: { label: 'Clock & Time', short: 'TIME' },
  search_web: { label: 'Web search', short: 'WEB' },
  discover_apps: { label: 'Connected apps', running: 'Checking connected apps', short: 'APPS' },
  list_my_repositories: { label: 'My repositories', running: 'Listing repositories', short: 'REPOS' },
  read_my_repository: { label: 'Repository overview', running: 'Reading repository', short: 'REPO' },
  fetch_web_page: { label: 'Article reader', short: 'READ' },
  execute_python_code: { label: 'Python sandbox', short: 'CODE' },
  search_knowledge_base: { label: 'Space sources', short: 'RAG' },
  read_space_source: { label: 'Inspect file', running: 'Inspecting file', short: 'DOC' },
  repo_grep: { label: 'Repo search', running: 'Searching repository', short: 'REPO' },
  repo_list_files: { label: 'Repo files', running: 'Listing repo files', short: 'REPO' },
  repo_read_file: { label: 'Repo file', running: 'Reading repo file', short: 'REPO' },
  repo_list_commits: { label: 'Repo commits', running: 'Checking commits', short: 'REPO' },
  repo_get_pr_or_issue: { label: 'Repo issues & PRs', running: 'Reading issue/PR', short: 'REPO' },
  github_search_code: { label: 'GitHub search', running: 'Searching repository', short: 'GH' },
  github_list_tree: { label: 'GitHub tree', running: 'Listing repo tree', short: 'GH' },
  github_read_file: { label: 'GitHub file', running: 'Reading repo file', short: 'GH' },
  github_list_commits: { label: 'GitHub commits', running: 'Checking commits', short: 'GH' },
  github_get_pr_or_issue: { label: 'GitHub issues & PRs', running: 'Reading issue/PR', short: 'GH' },
  remember_fact: { label: 'Remember fact', short: 'MEM' },
  forget_fact: { label: 'Forget fact', short: 'MEM' },
  update_space_progress: { label: 'Update progress', running: 'Updating progress', short: 'PROG' },
  get_space_progress: { label: 'Check progress', running: 'Checking progress', short: 'PROG' },
  search_past_conversations: { label: 'Past conversations', short: 'HIST' },
  compact_context: { label: 'Compacted conversation', running: 'Compacting conversation', short: 'CTX' },
  get_ui_spec: { label: 'UI spec', running: 'Loading UI spec', short: 'UI' },
  render_inline_ui: { label: 'Interactive visual', running: 'Building interactive visual', short: 'UI' },
  manage_artifact: { label: 'Artifact', running: 'Updating artifact', short: 'ART' }
};

// `running` gives the label while the call is in progress, when it reads differently.
export const toolLabel = (name: string, status?: string): string =>
  (status === 'running' && TOOL_META[name]?.running) || TOOL_META[name]?.label || name || 'Tool';

/** Status line while a tool runs, e.g. "Web search running" or "Compacting conversation". */
export const toolRunningText = (name: string): string =>
  TOOL_META[name]?.running || `${toolLabel(name)} running`;

export const toolShort = (name: string): string => TOOL_META[name]?.short || 'TOOL';

const UTILITY_TOOLS = new Set(['clock', 'calculator', 'get_ui_spec']);
export const isUtilityTool = (name: string): boolean => UTILITY_TOOLS.has(name);

export const MEMORY_CATEGORIES = ['preference', 'background', 'constraint', 'general'] as const;

export const DOC_ACCEPT = '.pdf,.docx,.xlsx,.pptx,.csv,.tsv,.txt,.md,.json,.py,.ts,.tsx,.js,.jsx,.html,.css,.yml,.yaml,.png,.jpg,.jpeg,.webp,.gif';
const IMAGE_ACCEPT = 'image/*';
export const ALL_UPLOAD_ACCEPT = `${IMAGE_ACCEPT},${DOC_ACCEPT}`;
export const MAX_CHAT_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_CHAT_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_CHAT_ATTACHMENT_BYTES = 64 * 1024 * 1024;
export const MAX_CHAT_PROMPT_CHARS = 32_000;
export function chatInputLimitError(
  text: string,
  attachments: ReadonlyArray<{ size?: number; file?: File }>,
  authenticated: boolean,
): string | null {
  if (authenticated && text.length > MAX_CHAT_PROMPT_CHARS && Array.from(text).length > MAX_CHAT_PROMPT_CHARS) {
    return 'Chat prompts are limited to 32,000 characters.';
  }
  const bytes = attachments.reduce((total, item) => total + (item.size ?? item.file?.size ?? 0), 0);
  return bytes > MAX_CHAT_ATTACHMENT_BYTES ? 'Chat attachments are limited to 64 MiB total per message.' : null;
}

export const MAX_SPACE_FILE_BYTES = 100 * 1024 * 1024;
export const SPACE_FILE_SIZE_ERROR = 'This file exceeds the 100 MiB limit.';
export const MAX_UPLOAD_FILES = 10;

export const INSPECTOR_OVERLAY_QUERY = '(max-width: 1023px)';

export const MOBILE_QUERY = '(max-width: 767px)';

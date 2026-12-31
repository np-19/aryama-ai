export interface User {
  id: string;
  email: string;
  name?: string | null;
  memory_enabled?: boolean;
  memory_learning?: boolean;
  memory_history?: boolean;
  memory_share?: boolean;
}

export interface AuthResponse {
  access_token: string;
  accessToken?: string;
  refresh_token?: string | null;
  refreshToken?: string | null;
  token_type?: string;
  user: User;
  claimed_session_id?: string | null;
  claimedSessionId?: string | null;
}

export interface ModelSpec {
  id: string;
  name: string;
  provider: string;
  model_name: string;
  description?: string;
  context_window?: number;
  supports_vision?: boolean;
  supports_tools?: boolean;
  supports_thinking?: boolean;
  connection_id?: string | null;
  is_default?: boolean;
}

export interface AttachmentMeta {
  id?: string;
  name: string;
  type?: string;
  mime_type?: string;
  size?: number;
  url?: string;
  download_path?: string;
  preview_url?: string;
  storage_key?: string;
  document_id?: string;
  file_id?: string;
  linked_file?: boolean;
  deleted?: boolean;
  ocr_used?: boolean;
  ocr_warnings?: string[];
}

export interface ToolCallRecord {
  id?: string;
  name: string;
  args?: Record<string, unknown>;
  result?: unknown;
  status?: string;
  duration_ms?: number;
}

export interface TurnUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  cached_tokens?: number;
  estimated_cost_usd?: number;
  [key: string]: unknown;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'model' | 'assistant' | 'system';
  content: string;
  created_at?: string;
  turn_seq?: number;
  parent_id?: string | null;
  is_selected?: boolean;
  is_active?: boolean;
  model_id?: string | null;
  thinking_content?: string | null;
  reasoning?: string | null;
  tool_calls?: ToolCallRecord[];
  attachments?: AttachmentMeta[];
  usage?: TurnUsage | null;
  stop_reason?: string | null;
  metadata?: Record<string, unknown> | null;
  sibling_count?: number;
  sibling_index?: number;
  sibling_ids?: string[];
}

export interface ChatSession {
  id: string;
  title: string;
  space_id?: string | null;
  model_id?: string | null;
  created_at?: string;
  updated_at?: string;
  temporary?: boolean;
  temporary_until?: string | null;
  messages?: ChatMessage[];
}

export interface SpaceDocument {
  id: string;
  source_id?: string | null;
  filename: string;
  mime_type?: string;
  file_type?: string;
  file_size?: number;
  size_bytes?: number | null;
  chunk_count?: number;
  chunks_count?: number;
  total_pages?: number;
  ocr_used?: boolean;
  ocr_warnings?: string[];
  created_at?: string;
}

export type StorageOrigin = 'space_file' | 'chat_document' | 'chat_image' | 'generated_output';

export interface StorageOriginBreakdown {
  bytes: number;
  count: number;
}

export interface StorageSummary {
  used_bytes: number;
  pending_bytes: number;
  quota_bytes: number;
  file_count: number;
  pending_count: number;
  max_files: number;
  by_origin: Record<StorageOrigin, StorageOriginBreakdown>;
}

export interface UserFileItem {
  id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  origin: StorageOrigin;
  is_image: boolean;
  space_id?: string | null;
  space_name?: string | null;
  session_id?: string | null;
  session_title?: string | null;
  document_id?: string | null;
  message_id?: string | null;
  created_at: string;
  download_path: string;
  can_save_to_space: boolean;
}

export interface UserFilesResponse {
  items: UserFileItem[];
  total: number;
  has_more: boolean;
  summary: StorageSummary;
}

export type SpaceSourceKind = 'file' | 'url' | 'note' | 'github_repo';

export type SpaceSourceStatus = 'queued' | 'syncing' | 'ready' | 'error' | 'disconnected';

export type SpaceProgressLevel = 'planned' | 'introduced' | 'practicing' | 'covered' | 'independent';

export interface SpaceProgressItem {
  id: string;
  space_id: string;
  topic_key: string;
  topic: string;
  section: string;
  level: SpaceProgressLevel;
  notes: string;
  next_step: string;
  next?: string;
  source_session_id?: string | null;
  exclusive_session_id?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface SpaceSource {
  id: string;
  space_id: string;
  connection_id?: string | null;
  document_id?: string | null;
  kind: SpaceSourceKind;
  title: string;
  config: Record<string, unknown>;
  status: SpaceSourceStatus;
  sync_cursor?: string | null;
  item_count: number;
  error_message?: string | null;
  last_synced_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExternalConnection {
  id: string;
  provider: string;
  auth_type: string;
  account_login: string;
  installation_id?: string | null;
  scopes: string[];
  created_at: string;
  updated_at: string;
}

export interface GitHubRepoItem {
  owner: string;
  repo: string;
  full_name: string;
  private: boolean;
  default_branch: string;
  description?: string | null;
  html_url: string;
  installation_id?: string;
}

export interface Space {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  system_instruction?: string;
  default_model_id?: string | null;
  always_search_kb?: boolean;
  strict_kb_only?: boolean;
  memory_mode?: 'default' | 'space' | 'off';
  documents?: SpaceDocument[];
  document_count?: number;
  created_at?: string;
  updated_at?: string;
}

export interface MemoryItem {
  id: string;
  fact: string;
  category: string;
  space_id?: string | null;
  space_name?: string | null;
  source_type?: string;
  confidence?: string;
  is_locked?: boolean;
  evidence_count?: number;
  expires_at?: string | null;
  last_confirmed_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface MemoryConflict {
  id: string;
  existing_memory_id: string;
  existing_fact: string;
  existing_category: string;
  proposed_fact: string;
  proposed_category: string;
  proposed_space_id?: string | null;
  created_at: string;
}

export interface UserPreferences {
  theme_mode?: 'system' | 'light' | 'dark' | null;
  app_palette?: 'bw' | 'mono' | 'soft' | 'rich' | null;
  accent?: 'blue' | 'teal' | 'green' | 'amber' | 'orange' | 'rose' | 'purple' | null;
  text_size?: 'small' | 'default' | 'large' | null;
  show_turn_tokens?: boolean | null;
  favorites?: string[] | null;
  last_model_id?: string | null;
  thinking_mode?: string | null;
}

export interface ChatSseEvent {
  type: string;
  text?: string;
  title?: string;
  message?: string;
  code?: string;
  retryable?: boolean;
  request_id?: string;
  session_id?: string;
  user_message_id?: string | null;
  message_id?: string | null;
  stop_reason?: string | null;
  usage?: TurnUsage;
  error?: string;
  detail?: string;
  [key: string]: unknown;
}

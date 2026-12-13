import type { MessageStatus } from './utils/statusIndicators';

export interface User {
  id: number;
  email: string;
  username: string | null;
  full_name: string | null;
  avatar_url: string | null;
  message_count: number;
  custom_system_instructions?: string;
}

export interface UserProfileData {
  fullName: string;
  email: string;
  avatar: string;
  avatarUrl?: string;
  customSystemInstructions?: string;
}

export interface Session {
  id: string | number;
  title: string;
  created_at: string;
  user_id: number | string;
}

export interface Attachment {
  type: 'image' | 'document' | 'file';
  data: string;
  mimeType?: string;
  name: string;
  cloudFileId?: string;
  storagePath?: string;
  downloadUrl?: string;
  sizeBytes?: number;
}

export interface GroundingSource {
  title?: string;
  url?: string;
  snippet?: string;
}

export interface ZipExportMetadata {
  exportId: string;
  uid: string;
  projectName: string;
  fileName: string;
  sha256: string;
  fileCount: number;
  totalBytes: number;
  filesSummary: Array<{ path: string; bytes: number }>;
  createdAt: string;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  attachments?: Attachment[];
  sources?: GroundingSource[];
  generationTimeMs?: number;
  perfStartTime?: number;
  reaction?: 'thumbs_up' | 'thumbs_down' | 'heart' | null;
  status?: MessageStatus | null;
  statusLabel?: string;
  zipExport?: {
    metadata: ZipExportMetadata;
    downloadUrl: string;
  };
  provider?: string;
  model?: string;
  modelTier?: 'atom' | 'volt' | 'turbo' | 'core' | 'code' | 'vision' | 'research' | 'apex' | string;
  botId?: string;
  botName?: string;
  thinkHarder?: boolean;
  fallbackUsed?: boolean;
  fallbackFrom?: string;
  suggestedProvider?: string;
  isError?: boolean;
  canRetry?: boolean;
}

export type ComposerMode =
  | 'standard'
  | 'browsing'
  | 'deep_research'
  | 'reasoning'
  | 'building_workflow'
  | 'study'
  | 'github';

export type SnippetColor = 'amber' | 'emerald' | 'sky' | 'purple' | 'rose';

export type MemoryCategory = 'preference' | 'project' | 'skill' | 'workflow' | 'other';

export interface Memory {
  id?: string;
  user_id: string;
  memory: string;
  category: MemoryCategory;
  importance: number;
  confidence: number;
  source: string;
  created_at: string;
  updated_at: string;
  relevanceScore?: number;
}

export interface UserPreferenceProfile {
  preferredLanguage: 'auto' | 'english' | 'hindi' | 'hinglish' | 'gujarati';
  responseLength: 'compact' | 'balanced' | 'detailed';
  technicalLevel: 'beginner' | 'intermediate' | 'advanced';
  explanationStyle: 'direct' | 'step_by_step' | 'examples_first';
  frequentlyUsedTools: string[];
  ongoingProjectContext: string;
  explicitRules?: Array<{
    id: string;
    rule: string;
    category: 'tone' | 'language' | 'formatting' | 'length' | 'workflow';
    updatedAt: string;
  }>;
  updatedAt: string;
}

export interface CrossChatSearchResult {
  chatId: string;
  chatTitle: string;
  messageId: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  relevanceScore: number;
  matchedQuery: string;
}

export interface WorkspacePackage {
  name: string;
  version: string;
  manager: 'npm' | 'pip';
  installedAt: string;
  workspaceId: string;
}

export interface AgentState {
  id: string;
  chatId: string;
  name: string;
  status: 'active' | 'executing' | 'refilling';
  tokensRemaining: number;
  tokensAllocated: number;
  refillAt: number;
  refillInMs: number;
  createdAt: string;
  lastActiveAt: string;
  installedPackages: WorkspacePackage[];
}

export interface NotebookSnippet {
  id: string;
  userId: string;
  text: string;
  note?: string;
  color?: SnippetColor;
  tag?: string;
  messageId?: string;
  sessionId?: string;
  sessionTitle?: string;
  createdAt: number;
}

export type GameDevTask = 'brainstorm' | 'code' | 'debug' | 'level' | 'asset' | 'math' | 'planning' | 'marketing' | 'video' | 'map3d' | 'platform2d';

export interface TaskConfig {
  id: GameDevTask;
  label: string;
  icon: string;
  prompt: string;
}

export interface UserSettings {
  account: {
    displayName: string;
    email: string;
    avatarUrl?: string;
    createdAt?: string;
    uid?: string;
  };
  workspace: {
    name: string;
    autosave: boolean;
    syncFrequency: 'realtime' | 'hourly' | 'daily';
    defaultExportFormat: 'json' | 'markdown' | 'pdf';
  };
  premium: {
    plan: 'free' | 'pro';
    status: 'active' | 'free';
    credits: number;
  };
  personalization: {
    aiStyle: 'concise' | 'balanced' | 'detailed' | 'coding';
    language: 'english' | 'hindi' | 'hinglish' | 'gujarati';
    responseLength: 'compact' | 'normal' | 'comprehensive';
    customInstructions: string;
    emojiFrequency?: 'none' | 'low' | 'medium' | 'high';
    enableEmoji: boolean;
    codeFirst: boolean;
    provider?: 'auto' | 'claude' | 'chatgpt' | 'gemini' | 'codex';
    allowFallback?: boolean;
    defaultModel?: 'atom' | 'volt' | 'turbo' | 'core' | 'code' | 'vision' | 'research' | 'apex';
  };
  memory: {
    enabled: boolean;
    autoExtract: boolean;
  };
  plugins: {
    webGrounding: boolean;
    librarySearch: boolean;
    codeSandbox: boolean;
    documentVision: boolean;
    minecraftEngine: boolean;
  };
  codex: {
    defaultLanguage: string;
    autoRunCode: boolean;
    showLineNumbers: boolean;
    fontSize: number;
    tabSize: number;
  };
  general: {
    theme: 'pure-black' | 'liquid-oled' | 'high-contrast';
    soundEnabled: boolean;
    enterSendsMessage: boolean;
    fastAnswers?: boolean;
    fontSize: 'sm' | 'base' | 'lg';
    reduceMotion: boolean;
  };
  usage: {
    totalMessages: number;
    flashMessages: number;
    proMessages: number;
    storageUsedBytes: number;
  };
  notifications: {
    enabled: boolean;
    chatDone: boolean;
    securityAlerts: boolean;
    soundAlerts: boolean;
  };
  voice: {
    voiceName: string;
    speechRate: number;
    autoSpeakResponse: boolean;
    voiceInputEnabled: boolean;
  };
  safety: {
    filterLevel: 'standard' | 'strict';
    safeSearch: boolean;
    promptInjectionShield: boolean;
  };
  location?: {
    enabled: boolean;
    shareWithAssistant: boolean;
    city: string;
    region: string;
    country: string;
    latitude?: number;
    longitude?: number;
    timezone?: string;
    permissionStatus: 'prompt' | 'granted' | 'denied' | 'unsupported';
    updatedAt?: string;
  };
}

export interface UploadItem {
  id: string;
  file: File;
  name: string;
  size: number;
  mimeType: string;
  type: 'image' | 'video' | 'pdf' | 'document' | 'audio' | 'code' | 'file';
  progress: number;
  status: 'pending' | 'uploading' | 'completed' | 'paused' | 'error';
  previewUrl?: string;
  data?: string;
  error?: string;
}

export type DynamicWidgetType =
  | 'options'
  | 'action_buttons'
  | 'progress'
  | 'table'
  | 'palette'
  | 'card'
  | 'chart'
  | 'stats'
  | 'controls'
  | 'form'
  | 'calculator'
  | 'timer'
  | 'converter'
  | 'planner'
  | 'color_picker'
  | 'terminal'
  | 'code_preview'
  | 'file_preview'
  | 'repo_info'
  | 'logs'
  | 'diagram'
  | 'timeline'
  | 'game_preview';

export interface WidgetControlField {
  id: string;
  label: string;
  kind: 'button' | 'slider' | 'switch' | 'checkbox' | 'radio' | 'select' | 'text' | 'date';
  value?: any;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  options?: Array<{ label: string; value: string }>;
  required?: boolean;
}

export interface DynamicWidgetData {
  type: DynamicWidgetType;
  widgetId?: string;
  title?: string;
  description?: string;
  options?: Array<{ label: string; value: string; description?: string; action?: string }>;
  progressPercent?: number;
  progressStep?: string;
  steps?: Array<{ label: string; status: 'completed' | 'current' | 'pending' }>;
  headers?: string[];
  rows?: Array<Array<string | number>>;
  colors?: Array<{ name: string; hex: string; role?: string }>;
  defaultColor?: string;
  chartType?: 'bar' | 'line' | 'area' | 'pie';
  chartData?: Array<{ label: string; value: number; color?: string; category?: string }>;
  unit?: string;
  stats?: Array<{ label: string; value: string | number; delta?: string; trend?: 'up' | 'down' | 'neutral' }>;
  badges?: string[];
  fields?: WidgetControlField[];
  submitLabel?: string;
  actionId?: string;
  calculatorMode?: 'standard' | 'scientific';
  initialExpression?: string;
  timerMode?: 'countdown' | 'stopwatch';
  initialSeconds?: number;
  converterCategory?: 'length' | 'weight' | 'temperature' | 'data' | 'speed';
  tasks?: Array<{ id: string; text: string; done: boolean; priority?: 'low' | 'medium' | 'high' }>;
  language?: string;
  code?: string;
  outputLines?: string[];
  repoMeta?: {
    name: string;
    description?: string;
    stars?: number;
    forks?: number;
    language?: string;
    url?: string;
    permissions?: string[];
  };
  nodes?: Array<{ id: string; label: string; detail?: string; status?: string }>;
  gameGenre?: string;
  gameHtml?: string;
  controlsHint?: string;
}

export interface PersonalAssistant {
  assistantId: string;
  userId: string;
  name: string;
  avatar: string;
  personality: 'balanced' | 'concise' | 'creative' | 'technical';
  language: 'english' | 'hinglish';
  learningProfile: {
    adaptationLevel: number;
    correctionsCount: number;
    interactionCount: number;
    lastActive: string;
  };
  customInstructions: string;
  workspacePreferences: {
    browserIsolation: boolean;
    voiceEnabled: boolean;
    autoMemory: boolean;
  };
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeNode {
  nodeId: string;
  userId: string;
  title: string;
  content: string;
  category: 'project' | 'fact' | 'preference' | 'skill' | 'file';
  connections?: string[];
  confidence: number;
  lastReinforced: string;
}

export type AgentTaskStatus = 
  | 'queued' 
  | 'running' 
  | 'waiting_permission' 
  | 'paused' 
  | 'completed' 
  | 'failed' 
  | 'cancelled';

export interface TaskLog {
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface TaskAttachment {
  name: string;
  size: number;
  mimeType: string;
  data?: string;
  url?: string;
}

export interface TaskArtifact {
  id: string;
  name: string;
  type: 'html' | 'javascript' | 'python' | 'css' | 'json' | 'text' | 'game' | 'code';
  content: string;
  previewAvailable?: boolean;
}

export interface AgentTask {
  id: string;
  userId: string;
  conversationId: string;
  conversationTitle?: string;
  title: string;
  status: AgentTaskStatus;
  progress: number;
  startedAt: string;
  updatedAt: string;
  logs: TaskLog[];
  attachedFiles: TaskAttachment[];
  generatedArtifacts: TaskArtifact[];
  pendingPermission?: {
    action: string;
    command: string;
    reason: string;
  };
  error?: string;
}

export interface UserUsageSummary {
  userId: string;
  creditsRemaining: number;
  creditsAllocated: number;
  refillAmount?: number;
  refillCooldownMs?: number;
  totalCreditsSpent?: number;
  dailyQuotaLimit: number;
  dailyQuotaUsed: number;
  dailyQuotaRemaining: number;
  refillTimestamp: number;
  refillAt?: number;
  refillInMs: number;
  conversationUsage: Record<string, number>;
  tier: 'guest' | 'free' | 'pro' | 'owner';
  dailyRequestsUsed?: number;
  dailyRequestLimit?: number;
  dailyTokensUsed?: number;
  dailyTokenLimit?: number;
  monthlyTokensUsed?: number;
  monthlyTokenLimit?: number;
  visionRequestsUsed?: number;
  visionDailyLimit?: number;
  toolCallsUsed?: number;
  toolDailyLimit?: number;
  totalRequests?: number;
  totalInputTokens?: number;
  totalOutputTokens?: number;
  totalTokens?: number;
  estimatedCostUsdTotal?: number;
  lastProvider?: string;
  lastModel?: string;
  lastLatencyMs?: number;
}

export interface UsageLedgerEntry {
  id: string;
  uid: string;
  provider: string;
  modelId: string;
  modelTier: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  creditsCharged?: number;
  inputTokenCost?: number;
  outputTokenCost?: number;
  toolCost?: number;
  toolsUsed?: string[];
  ttftMs: number;
  latencyMs: number;
  estimatedCostUsd: number;
  usedVision: boolean;
  usedTools: boolean;
  conversationId?: string;
  requestId?: string;
  timestamp: number;
}

export type PluginPermission =
  | 'READ_FILES'
  | 'WRITE_FILES'
  | 'NETWORK_ACCESS'
  | 'EXECUTE_COMMANDS'
  | 'DATABASE_ACCESS'
  | 'EXTERNAL_API_ACCESS';

export interface PluginItem {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  isEnabled: boolean;
  isInstalled: boolean;
  category: 'search' | 'tools' | 'devtools' | 'media' | 'repository';
  repoUrl?: string;
  permissionsRequired: Array<PluginPermission | string>;
  installedAt?: string;
  settings?: Record<string, any>;
}

export interface ArtifactCardData {
  id: string;
  title: string;
  language: string;
  explanation: string;
  code: string;
  previewType?: 'html' | 'game' | 'canvas' | 'none';
  sandboxRunnable?: boolean;
}

export type ProviderId = 'claude' | 'chatgpt' | 'gemini' | 'codex';
export type ProviderPreference = 'auto' | ProviderId;

export type ProviderVerificationStatus =
  | 'verified'
  | 'unverified'
  | 'missing_api_key'
  | 'missing_model_env'
  | 'auth_failed'
  | 'rate_limited'
  | 'unreachable';

export interface TaskRoutingPrefs {
  general: ProviderPreference;
  coding: ProviderPreference;
  research: ProviderPreference;
  file_editing: ProviderPreference;
  fallbackEnabled: boolean;
}

export interface AiConnectionInfo {
  provider: ProviderId;
  label: string;
  authMode: 'server_env_auto' | 'api_key_or_server_env';
  allowUserApiKeyInput: boolean;
  enabled: boolean;
  configured: boolean;
  keySource: 'server_env' | 'user_connection' | 'none';
  hasCustomKey: boolean;
  modelConfigured: boolean;
  modelIdConfigured: boolean;
  modelName: string;
  modelEnvVar: string;
  baseUrl?: string;
  verificationStatus: ProviderVerificationStatus;
  lastVerifiedAt?: string;
  lastError?: string;
  subscriptionNote: string;
}

export type PermissionScope =
  | 'project_files'
  | 'selected_folders'
  | 'file_creation'
  | 'file_modification'
  | 'file_deletion'
  | 'terminal_access'
  | 'package_installation'
  | 'git_operations'
  | 'network_access'
  | 'browser_access'
  | 'external_apis'
  | 'build_tools'
  | 'background_tasks'
  | 'notifications'
  | 'project_execution';

export type PermissionState = 'allowed' | 'ask' | 'denied' | 'workspace_only';

export interface PermissionScopeMeta {
  scope: PermissionScope;
  label: string;
  description: string;
  risk: 'low' | 'medium' | 'high';
  defaultState: PermissionState;
}

export interface PermissionRecord {
  uid: string;
  scopes: Record<PermissionScope, PermissionState>;
  selectedFolders: string[];
  updatedAt: string;
}

export interface WorkspaceFileEntry {
  name: string;
  path: string;
  size: number;
  isDirectory: boolean;
  modifiedAt: string;
}

export interface FileHistoryVersion {
  versionId: string;
  path: string;
  savedAt: string;
  size: number;
}

export interface WorkspaceProjectInfo {
  workspaceId: string;
  projectTypes: string[];
  manifests: string[];
  scripts: Record<string, string>;
  availableTools: Record<string, boolean>;
  hasGitRepo: boolean;
}

export interface GitWorkspaceStatus {
  isRepo: boolean;
  branch?: string;
  changedFiles: Array<{ status: string; path: string }>;
  diffPreview: string;
  recentCommits: string[];
}

export type AgentRunStageId =
  | 'understand'
  | 'inspect_project'
  | 'plan'
  | 'read_files'
  | 'edit_files'
  | 'install_deps'
  | 'run_checks'
  | 'report';

export interface AgentRunStage {
  id: AgentRunStageId;
  label: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
  startedAt?: string;
  completedAt?: string;
  elapsedMs?: number;
  summary?: string;
}

export interface AgentRunRecord {
  id: string;
  userId: string;
  workspaceId: string;
  goal: string;
  status: AgentTaskStatus;
  currentStage: AgentRunStageId;
  progress: number;
  stages: AgentRunStage[];
  logs: TaskLog[];
  modifiedFiles: Array<{ path: string; added: number; removed: number; diffPreview?: string }>;
  executedCommands: Array<{ command: string; exitCode: number; output: string }>;
  approvedScopes: string[];
  pendingPermission?: { action: string; command: string; reason: string };
  finalReport?: string;
  error?: string;
  startedAt: string;
  updatedAt: string;
}

export type IntegrationStatus =
  | 'not_connected'
  | 'connecting'
  | 'connected'
  | 'expired_reconnect_required'
  | 'error';

export type NotificationEventKey =
  | 'tokens_reset'
  | 'low_tokens'
  | 'response_ready'
  | 'upload_complete'
  | 'upload_failed'
  | 'storage_almost_full'
  | 'storage_full'
  | 'new_signin'
  | 'security_updated'
  | 'integration_attention';

export type NotificationCategory = 'tokens' | 'chat' | 'storage' | 'security' | 'integrations';

export interface NotificationFeedItem {
  id: string;
  uid: string;
  eventKey: NotificationEventKey;
  category: NotificationCategory;
  title: string;
  message: string;
  level: 'info' | 'success' | 'warning' | 'error';
  read: boolean;
  createdAt: string;
  dedupeKey?: string;
  metadata?: Record<string, any>;
}

export interface VoiceCatalogOption {
  id: string;
  voiceName: string;
  provider: 'gemini' | 'openai';
  providerLabel: string;
  label: string;
  gender: 'feminine' | 'masculine' | 'neutral';
  nature: string;
  description: string;
}

export interface AccountAgePolicy {
  ageTier: 'under_13' | 'teen' | 'adult';
  verificationStatus?: 'unverified' | 'verified_adult' | 'verified_teen' | 'blocked_under_13';
  teenSafetyMode: boolean;
  blocked: boolean;
  source?: 'claims' | 'server_policy' | 'identity_metadata' | 'default';
}


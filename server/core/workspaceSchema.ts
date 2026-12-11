import crypto from 'node:crypto';
import { JsonDocumentStore } from '../databaseAdapter';

export interface ProjectEntity {
  id: string;
  uid: string;
  name: string;
  rootWorkspaceId: string;
  detectedStack: string[];
  gitBranch?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceEntity {
  id: string;
  uid: string;
  projectId: string;
  workspaceId: string;
  lastIndexedAt?: string;
  fileCount: number;
  totalBytes: number;
  createdAt: string;
  updatedAt: string;
}

export interface SessionEntity {
  id: string;
  uid: string;
  workspaceId: string;
  correlationId: string;
  status: 'active' | 'idle' | 'closed';
  createdAt: string;
  lastActiveAt: string;
}

export interface MemoryRecordEntity {
  id: string;
  uid: string;
  workspaceId: string;
  projectId: string;
  scope: 'project' | 'user_preference' | 'architecture' | 'decision' | 'bug_fix';
  title: string;
  content: string;
  contentHash: string;
  tags: string[];
  version: number;
  relevanceBoost: number;
  createdAt: string;
  updatedAt: string;
  expiresAt?: string;
}

export interface FileMetadataEntity {
  id: string;
  uid: string;
  workspaceId: string;
  relativePath: string;
  sha256: string;
  sizeBytes: number;
  language: string;
  lineCount: number;
  lastModifiedAt: string;
  indexedAt: string;
}

export interface CodeChunkEntity {
  id: string;
  uid: string;
  workspaceId: string;
  fileId: string;
  relativePath: string;
  symbolName?: string;
  symbolKind: 'function' | 'class' | 'interface' | 'route' | 'module' | 'block';
  startLine: number;
  endLine: number;
  content: string;
  chunkHash: string;
  updatedAt: string;
}

export interface EmbeddingRecordEntity {
  id: string;
  uid: string;
  workspaceId: string;
  chunkId: string;
  dimensions: number;
  vector: number[];
  norm: number;
  model: string;
  updatedAt: string;
}

export interface MemoryRelationshipEntity {
  id: string;
  uid: string;
  workspaceId: string;
  fromId: string;
  toId: string;
  relationType: 'imports' | 'defines' | 'depends_on' | 'tests' | 'modifies' | 'related_to';
  weight: number;
  createdAt: string;
}

export interface MemoryVersionEntity {
  id: string;
  uid: string;
  memoryId: string;
  version: number;
  contentHash: string;
  content: string;
  savedAt: string;
}

export interface PersistedTaskEntity {
  id: string;
  uid: string;
  workspaceId: string;
  parentTaskId?: string;
  assignedAgent: string;
  status: string;
  dependencies: string[];
  payload: Record<string, any>;
  retryCount: number;
  maxRetries: number;
  validationResult?: { ok: boolean; details: string };
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PersistedJobEntity {
  id: string;
  uid: string;
  workspaceId: string;
  jobType: string;
  idempotencyKey?: string;
  status: 'PENDING' | 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'DEAD_LETTER';
  priority: number;
  attempts: number;
  maxAttempts: number;
  nextRunAt: number;
  payload: Record<string, any>;
  result?: any;
  error?: string;
  correlationId: string;
  createdAt: string;
  updatedAt: string;
}

export interface ToolRecordEntity {
  id: string;
  name: string;
  category: string;
  version: string;
  riskTier: 'read_only' | 'reversible_edit' | 'external_network' | 'destructive';
  registeredAt: string;
}

export interface AuditEventEntity {
  id: string;
  uid: string;
  workspaceId?: string;
  category: string;
  action: string;
  decision: string;
  riskTier?: string;
  correlationId?: string;
  details: string;
  timestamp: string;
}

export interface GitSnapshotEntity {
  id: string;
  uid: string;
  workspaceId: string;
  branch: string;
  commitHash: string;
  snapshotRef: string;
  reason: string;
  createdAt: string;
}

export interface BackupRecordEntity {
  id: string;
  uid: string;
  workspaceId: string;
  archivePath: string;
  sha256: string;
  sizeBytes: number;
  fileCount: number;
  verified: boolean;
  createdAt: string;
}

export interface SchemaMigrationRecord {
  id: string;
  version: string;
  description: string;
  appliedAt: string;
}

export interface PluginRegistryEntity {
  id: string;
  uid?: string;
  pluginId: string;
  name: string;
  version: string;
  source: 'builtin' | 'oauth' | 'custom' | 'mcp';
  authMethod: 'none' | 'api_key' | 'oauth2' | 'google_workspace' | 'mcp' | 'custom';
  manifest: Record<string, any>;
  status: string;
  updatedAt: string;
}

export interface PluginInstallationEntity {
  id: string;
  uid: string;
  pluginId: string;
  version: string;
  state: 'DISCOVERED' | 'VALIDATED' | 'INSTALLED' | 'AUTHORIZED' | 'CONNECTED' | 'INITIALIZED' | 'DISABLED' | 'ERROR' | 'DISCONNECTED';
  installedAt: string;
  updatedAt: string;
  lastError?: string;
  healthStatus?: 'healthy' | 'degraded' | 'offline';
  lastHealthCheckAt?: string;
}

export interface PluginConnectionEntity {
  id: string;
  uid: string;
  pluginId: string;
  authMethod: string;
  encryptedCredentials?: string;
  metadata?: Record<string, any>;
  connected: boolean;
  connectedAt?: string;
  updatedAt: string;
}

export interface PluginPermissionEntity {
  id: string;
  uid: string;
  pluginId: string;
  canonicalLevels: string[];
  scopes: string[];
  granted: boolean;
  updatedAt: string;
}

export interface McpServerEntity {
  id: string;
  uid: string;
  serverId: string;
  name: string;
  transport: 'streamable_http' | 'sse';
  endpointUrl: string;
  authType: 'none' | 'bearer' | 'api_key';
  encryptedAuth?: string;
  headerName?: string;
  status: 'connected' | 'disconnected' | 'error';
  serverInfo?: { name?: string; version?: string; protocolVersion?: string };
  tools: Array<{
    name: string;
    description: string;
    inputSchema: Record<string, any>;
  }>;
  lastError?: string;
  lastHealthCheckAt?: string;
  connectedAt: string;
  updatedAt: string;
}

export interface TokenTransactionEntity {
  id: string;
  transactionId: string;
  uid: string;
  type:
    | 'INITIAL_GRANT'
    | 'CONTINUOUS_REFILL'
    | 'CHAT_USAGE'
    | 'CODING_USAGE'
    | 'TOOL_USAGE'
    | 'MODEL_USAGE'
    | 'REFUND'
    | 'ADMIN_ADJUSTMENT';
  amount: number;
  previousBalance: number;
  newBalance: number;
  timestamp: string;
  requestId?: string;
  status: 'completed' | 'refunded' | 'failed';
  description?: string;
  metadata?: Record<string, any>;
}

export interface AuthorizationHistoryEntity {
  id: string;
  uid: string;
  action: string;
  targetType: 'permission' | 'plugin' | 'mcp' | 'oauth' | 'sensitive_operation';
  targetId: string;
  canonicalLevel?: string;
  decision: 'granted' | 'revoked' | 'denied' | 'confirmed' | 'failed';
  details?: string;
  timestamp: string;
}

export interface ToolExecutionEntity {
  id: string;
  requestId: string;
  uid: string;
  workspaceId: string;
  toolId: string;
  source: 'builtin' | 'plugin' | 'mcp';
  ok: boolean;
  durationMs: number;
  cached?: boolean;
  error?: string;
  timestamp: string;
}

export interface UserMemoryDomainEntity {
  id: string;
  uid: string;
  domain: 'conversation' | 'user_preference' | 'project' | 'task_history' | 'tool_history';
  workspaceId?: string;
  title: string;
  content: string;
  tags: string[];
  relevanceScore: number;
  createdAt: string;
  updatedAt: string;
}

export interface SystemSettingEntity {
  id: string;
  key: string;
  value: any;
  updatedAt: string;
}

export interface MonitoringMetricEntity {
  id: string;
  uid?: string;
  category: 'token' | 'plugin' | 'mcp' | 'provider' | 'agent' | 'system';
  metric: string;
  value: number;
  tags?: Record<string, string>;
  timestamp: string;
}

export interface WorkspaceSessionEntity {
  id: string;
  uid: string;
  workspaceId: string;
  title: string;
  status: 'active' | 'paused' | 'completed';
  activeTool?: string;
  openFiles: string[];
  browserSessionId?: string;
  sharedContextDigest: string;
  pendingTaskIds: string[];
  checkpointData: Record<string, any>;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationWorkflowEntity {
  id: string;
  uid: string;
  workspaceId: string;
  name: string;
  description?: string;
  status: 'active' | 'paused' | 'completed' | 'failed';
  scheduleIntervalMs?: number;
  cronExpression?: string;
  nextRunAt?: number;
  lastRunAt?: string;
  retryPolicy: { maxRetries: number; backoffMs: number };
  steps: Array<{
    stepId: string;
    name: string;
    actionType:
      | 'agent_task'
      | 'browser_open'
      | 'workspace_command'
      | 'memory_save'
      | 'connector_call'
      | 'conditional_branch'
      | 'sensitive_mutation';
    sensitive?: boolean;
    condition?: { variable: string; equals?: any; truthy?: boolean };
    payload: Record<string, any>;
  }>;
  variables: Record<string, any>;
  executedSensitiveStepIds: string[];
  runCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationLogEntity {
  id: string;
  uid: string;
  workflowId: string;
  runId: string;
  status: 'running' | 'completed' | 'paused' | 'failed' | 'skipped_sensitive';
  stepResults: Array<{
    stepId: string;
    name: string;
    status: string;
    outputSummary?: string;
    error?: string;
  }>;
  startedAt: string;
  completedAt?: string;
}

const SCHEMA_VERSION = '5.2.0';

class WorkspaceDatabaseRegistry {
  public readonly migrations = new JsonDocumentStore<SchemaMigrationRecord>('schema_migrations');
  public readonly projects = new JsonDocumentStore<ProjectEntity>('projects');
  public readonly workspaces = new JsonDocumentStore<WorkspaceEntity>('workspaces');
  public readonly sessions = new JsonDocumentStore<SessionEntity>('sessions');
  public readonly workspaceSessions = new JsonDocumentStore<WorkspaceSessionEntity>('workspace_sessions');
  public readonly memoryRecords = new JsonDocumentStore<MemoryRecordEntity>('memory_records');
  public readonly memoryVersions = new JsonDocumentStore<MemoryVersionEntity>('memory_versions');
  public readonly fileMetadata = new JsonDocumentStore<FileMetadataEntity>('file_metadata');
  public readonly codeChunks = new JsonDocumentStore<CodeChunkEntity>('code_chunks');
  public readonly embeddings = new JsonDocumentStore<EmbeddingRecordEntity>('embeddings');
  public readonly relationships = new JsonDocumentStore<MemoryRelationshipEntity>('relationships');
  public readonly tasks = new JsonDocumentStore<PersistedTaskEntity>('tasks');
  public readonly jobs = new JsonDocumentStore<PersistedJobEntity>('jobs');
  public readonly automationWorkflows = new JsonDocumentStore<AutomationWorkflowEntity>('automation_workflows');
  public readonly automationLogs = new JsonDocumentStore<AutomationLogEntity>('automation_logs');
  public readonly tools = new JsonDocumentStore<ToolRecordEntity>('tools');
  public readonly auditEvents = new JsonDocumentStore<AuditEventEntity>('audit_events');
  public readonly gitSnapshots = new JsonDocumentStore<GitSnapshotEntity>('git_snapshots');
  public readonly backups = new JsonDocumentStore<BackupRecordEntity>('backups');
  public readonly pluginRegistry = new JsonDocumentStore<PluginRegistryEntity>('plugin_registry');
  public readonly pluginInstallations = new JsonDocumentStore<PluginInstallationEntity>('plugin_installations');
  public readonly pluginConnections = new JsonDocumentStore<PluginConnectionEntity>('plugin_connections');
  public readonly pluginPermissions = new JsonDocumentStore<PluginPermissionEntity>('plugin_permissions');
  public readonly mcpServers = new JsonDocumentStore<McpServerEntity>('mcp_servers');
  public readonly tokenTransactions = new JsonDocumentStore<TokenTransactionEntity>('token_transactions');
  public readonly authorizationHistory = new JsonDocumentStore<AuthorizationHistoryEntity>('authorization_history');
  public readonly toolExecutions = new JsonDocumentStore<ToolExecutionEntity>('tool_executions');
  public readonly userMemoryEntries = new JsonDocumentStore<UserMemoryDomainEntity>('user_memory');
  public readonly systemSettings = new JsonDocumentStore<SystemSettingEntity>('system_settings');
  public readonly monitoringMetrics = new JsonDocumentStore<MonitoringMetricEntity>('monitoring_metrics');

  constructor() {
    this.ensureSchemaBootstrapped();
  }

  private ensureSchemaBootstrapped(): void {
    const existing = this.migrations.get('v5_0_0_init');
    if (!existing) {
      this.migrations.set('v5_0_0_init', {
        id: 'v5_0_0_init',
        version: '5.0.0',
        description: 'Initialized INFRA VOLT v5.0 relational workspace schema collections.',
        appliedAt: new Date().toISOString(),
      });
    }
    const existingV51 = this.migrations.get('v5_1_0_infra_core');
    if (!existingV51) {
      this.migrations.set('v5_1_0_infra_core', {
        id: 'v5_1_0_infra_core',
        version: SCHEMA_VERSION,
        description: 'Added plugin lifecycle, MCP registry, token transactions, authorization history, tool executions, and monitoring collections.',
        appliedAt: new Date().toISOString(),
      });
    }
  }

  public ensureProjectAndWorkspace(uid: string, workspaceId: string, detectedStack: string[] = []): {
    project: ProjectEntity;
    workspace: WorkspaceEntity;
  } {
    const safeUid = uid.replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeWs = workspaceId.replace(/[^a-zA-Z0-9_-]/g, '_') || 'default';
    const projectId = `proj_${safeUid}_${safeWs}`;
    const wsDocId = `ws_${safeUid}_${safeWs}`;
    const now = new Date().toISOString();

    let project = this.projects.get(projectId);
    if (!project) {
      project = {
        id: projectId,
        uid,
        name: safeWs,
        rootWorkspaceId: safeWs,
        detectedStack,
        createdAt: now,
        updatedAt: now,
      };
      this.projects.set(projectId, project);
    } else if (detectedStack.length > 0) {
      project = { ...project, detectedStack, updatedAt: now };
      this.projects.set(projectId, project);
    }

    let workspace = this.workspaces.get(wsDocId);
    if (!workspace) {
      workspace = {
        id: wsDocId,
        uid,
        projectId: project.id,
        workspaceId: safeWs,
        fileCount: 0,
        totalBytes: 0,
        createdAt: now,
        updatedAt: now,
      };
      this.workspaces.set(wsDocId, workspace);
    }
    return { project, workspace };
  }

  public recordAuditEvent(input: Omit<AuditEventEntity, 'id' | 'timestamp'>): AuditEventEntity {
    const id = `aud_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const entity: AuditEventEntity = {
      id,
      uid: input.uid,
      workspaceId: input.workspaceId,
      category: input.category,
      action: input.action,
      decision: input.decision,
      riskTier: input.riskTier,
      correlationId: input.correlationId,
      details: input.details.slice(0, 1000),
      timestamp: new Date().toISOString(),
    };
    this.auditEvents.set(id, entity);
    return entity;
  }

  public listByUser<T extends { uid: string }>(store: JsonDocumentStore<T>, uid: string, limit = 200): T[] {
    const out: T[] = [];
    for (const id of store.listIds()) {
      const item = store.get(id);
      if (item && item.uid === uid) {
        out.push(item);
        if (out.length >= limit) break;
      }
    }
    return out;
  }

  public listByWorkspace<T extends { uid: string; workspaceId: string }>(
    store: JsonDocumentStore<T>,
    uid: string,
    workspaceId: string,
    limit = 1000
  ): T[] {
    const out: T[] = [];
    for (const id of store.listIds()) {
      const item = store.get(id);
      if (item && item.uid === uid && item.workspaceId === workspaceId) {
        out.push(item);
        if (out.length >= limit) break;
      }
    }
    return out;
  }

  public deleteUserRelationalData(uid: string): { deletedCount: number } {
    let deletedCount = 0;
    const stores: Array<JsonDocumentStore<any>> = [
      this.projects,
      this.workspaces,
      this.sessions,
      this.workspaceSessions,
      this.memoryRecords,
      this.memoryVersions,
      this.fileMetadata,
      this.codeChunks,
      this.embeddings,
      this.relationships,
      this.tasks,
      this.jobs,
      this.automationWorkflows,
      this.automationLogs,
      this.auditEvents,
      this.gitSnapshots,
      this.backups,
      this.pluginInstallations,
      this.pluginConnections,
      this.pluginPermissions,
      this.mcpServers,
      this.tokenTransactions,
      this.authorizationHistory,
      this.toolExecutions,
      this.userMemoryEntries,
      this.monitoringMetrics,
    ];
    for (const store of stores) {
      for (const id of store.listIds()) {
        const item = store.get(id);
        if (item && item.uid === uid) {
          if (store.delete(id)) deletedCount += 1;
        }
      }
    }
    return { deletedCount };
  }

  public getDiagnostics() {
    return {
      schemaVersion: SCHEMA_VERSION,
      migrationsApplied: this.migrations.listIds().length,
      collections: {
        projects: this.projects.listIds().length,
        workspaces: this.workspaces.listIds().length,
        workspaceSessions: this.workspaceSessions.listIds().length,
        memoryRecords: this.memoryRecords.listIds().length,
        codeChunks: this.codeChunks.listIds().length,
        embeddings: this.embeddings.listIds().length,
        tasks: this.tasks.listIds().length,
        jobs: this.jobs.listIds().length,
        automationWorkflows: this.automationWorkflows.listIds().length,
        automationLogs: this.automationLogs.listIds().length,
        auditEvents: this.auditEvents.listIds().length,
        gitSnapshots: this.gitSnapshots.listIds().length,
        backups: this.backups.listIds().length,
        pluginRegistry: this.pluginRegistry.listIds().length,
        pluginInstallations: this.pluginInstallations.listIds().length,
        pluginConnections: this.pluginConnections.listIds().length,
        pluginPermissions: this.pluginPermissions.listIds().length,
        mcpServers: this.mcpServers.listIds().length,
        tokenTransactions: this.tokenTransactions.listIds().length,
        authorizationHistory: this.authorizationHistory.listIds().length,
        toolExecutions: this.toolExecutions.listIds().length,
        userMemoryEntries: this.userMemoryEntries.listIds().length,
        systemSettings: this.systemSettings.listIds().length,
        monitoringMetrics: this.monitoringMetrics.listIds().length,
      },
    };
  }
}

export const workspaceDb = new WorkspaceDatabaseRegistry();

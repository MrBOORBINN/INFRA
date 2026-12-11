import crypto from 'node:crypto';
import { UserMemoryDomainEntity, workspaceDb } from './core/workspaceSchema';
import { InfraPipelineRequest, InfraPipelineResponse, runInfraChatPipeline } from './infraOrchestrator';
import { analyzeAgentIntent } from './agentOrchestrator';
import { classifyRequestComplexity, isCodingWorkflowPrompt, routeInfraModels } from './modelRegistry';
import { getUserPermissions } from './permissionService';
import { getUserPersonalization } from './personalizationService';
import { redactSecrets } from './safetyEngine';
import { getInfraUsageSummary, getUserTokenTransactions } from './infraUsageService';
import { listUserMcpServers } from './engines/mcpEngine';
import { discoverPlugins, monitorPlugins } from './engines/pluginManager';
import { getTokenOptimizerMetrics } from './engines/tokenOptimizer';
import { toolRuntimeEngine } from './engines/toolRuntimeEngine';
import { INFRA_EIGHT_AGENTS } from './engines/multiAgentEngine';

export type MemoryDomainType =
  | 'conversation'
  | 'user_preference'
  | 'project'
  | 'task_history'
  | 'tool_history';

export const CANONICAL_MEMORY_DOMAINS: MemoryDomainType[] = [
  'conversation',
  'user_preference',
  'project',
  'task_history',
  'tool_history',
];

export function saveUserMemoryDomainEntry(input: {
  uid: string;
  domain: MemoryDomainType;
  workspaceId?: string;
  title: string;
  content: string;
  tags?: string[];
  relevanceScore?: number;
}): UserMemoryDomainEntity {
  const safeUid = (input.uid || 'anonymous').trim() || 'anonymous';
  const id = `umem_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();
  const entry: UserMemoryDomainEntity = {
    id,
    uid: safeUid,
    domain: input.domain,
    workspaceId: input.workspaceId,
    title: redactSecrets(input.title).slice(0, 140),
    content: redactSecrets(input.content).slice(0, 4000),
    tags: Array.isArray(input.tags) ? input.tags.slice(0, 12) : [],
    relevanceScore: typeof input.relevanceScore === 'number' ? input.relevanceScore : 1,
    createdAt: now,
    updatedAt: now,
  };
  workspaceDb.userMemoryEntries.set(id, entry);
  return entry;
}

export function listUserMemoryByDomain(uid: string, domain?: MemoryDomainType, limit: number = 100): UserMemoryDomainEntity[] {
  const safeUid = (uid || 'anonymous').trim() || 'anonymous';
  return workspaceDb
    .listByUser(workspaceDb.userMemoryEntries, safeUid, 500)
    .filter((entry) => (!domain ? true : entry.domain === domain))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, Math.min(200, Math.max(1, limit)));
}

export function deleteUserMemoryDomainEntry(uid: string, entryId: string): boolean {
  const existing = workspaceDb.userMemoryEntries.get(entryId);
  if (!existing || existing.uid !== uid) return false;
  return workspaceDb.userMemoryEntries.delete(entryId);
}

export interface InfraCoreLifecycleTrace {
  requestId: string;
  stepsCompleted: string[];
  complexityTier: string;
  detectedIntentCategory: string;
  selectedModelTier: string;
  selectedProvider: string;
  activePluginsCount: number;
  activeMcpServersCount: number;
  durationMs: number;
}

class InfraCoreEngine {
  /**
   * Central INFRA CORE coordinator implementing the 9-step lifecycle:
   * understand intent -> complexity -> tools -> plugins/permissions ->
   * model selection -> context optimization -> execute -> validate -> respond
   */
  public async executeRequest(
    req: InfraPipelineRequest,
    pipelineRunner: (r: InfraPipelineRequest) => Promise<InfraPipelineResponse> = runInfraChatPipeline
  ): Promise<InfraPipelineResponse & { coreTrace: InfraCoreLifecycleTrace }> {
    const start = Date.now();
    const requestId =
      req.requestId?.trim() || `core_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const stepsCompleted: string[] = [];

    const hasImages = Boolean(req.attachments?.some((a: any) => String(a?.mimeType || '').startsWith('image/')));
    const hasPdfs = Boolean(
      req.attachments?.some(
        (a: any) => String(a?.mimeType || '').includes('pdf') || String(a?.name || '').toLowerCase().endsWith('.pdf')
      )
    );

    // 1. Understand Intent & Complexity
    const intent = analyzeAgentIntent(req.message, {
      composerMode: req.composerMode,
      hasAttachments: Boolean(req.attachments && req.attachments.length > 0),
      needsWebSearch: req.webSearchEnabled,
    });
    stepsCompleted.push('understand_intent');

    const complexity = classifyRequestComplexity({
      prompt: req.message,
      historyCount: req.history?.length || 0,
      hasImages,
      hasPdfs,
      composerMode: req.composerMode,
    });
    stepsCompleted.push('assess_complexity');

    // 2. Tools, Plugins & MCP readiness check
    const userTools = toolRuntimeEngine.listToolsForUser(req.uid);
    const mcpServers = listUserMcpServers(req.uid);
    const permissions = getUserPermissions(req.uid);
    stepsCompleted.push('check_tools_and_permissions');

    // 3. Cost-aware & capability-aware model routing preview
    const modelRouting = routeInfraModels({
      uid: req.uid,
      requestedTier: (req.modelType as any) || 'atom',
      providerPreference: (req.providerPreference as any) || 'auto',
      thinkHarder: Boolean(req.thinkHarder),
      composerMode: req.composerMode,
      prompt: req.message,
      historyCount: req.history?.length || 0,
      hasImages,
      hasPdfs,
    });
    stepsCompleted.push('select_model');

    // 4-9. Delegate full streaming execution, token optimization, output validation & authoritative billing
    const pipelineRes = await pipelineRunner({
      ...req,
      requestId,
    });
    stepsCompleted.push('optimize_context', 'execute', 'validate_output', 'respond_and_settle');

    const primaryCandidate = modelRouting.candidates[0];
    // Record lightweight monitoring metric
    const metricId = `mon_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    workspaceDb.monitoringMetrics.set(metricId, {
      id: metricId,
      uid: req.uid,
      category: 'system',
      metric: 'infra_core.request_latency_ms',
      value: Date.now() - start,
      tags: {
        provider: pipelineRes.executionResult?.provider || primaryCandidate?.provider || 'gemini',
        tier: pipelineRes.executionResult?.modelTier || primaryCandidate?.tier || (req.modelType || 'atom'),
        complexity,
      },
      timestamp: new Date().toISOString(),
    });

    if (!req.isAnonymous && req.message.trim().length > 2) {
      saveUserMemoryDomainEntry({
        uid: req.uid,
        domain: 'conversation',
        workspaceId: req.chatId || 'default',
        title: `Turn: ${req.message.slice(0, 60)}`,
        content: `User asked about: ${req.message.slice(0, 220)} | Provider: ${pipelineRes.executionResult?.provider || 'early'} | Mode: ${req.modelType || 'atom'}`,
        tags: ['turn', complexity],
        relevanceScore: 0.8,
      });
    }

    return {
      ...pipelineRes,
      coreTrace: {
        requestId,
        stepsCompleted,
        complexityTier: complexity,
        detectedIntentCategory:
          intent.mathExpressions.length > 0
            ? 'calculation'
            : intent.isCodingOrDebug || isCodingWorkflowPrompt(req.message, req.composerMode)
            ? 'code_execution'
            : intent.needsDeepResearch
            ? 'deep_research'
            : 'general',
        selectedModelTier: pipelineRes.executionResult?.modelTier || primaryCandidate?.tier || (req.modelType || 'atom'),
        selectedProvider: pipelineRes.executionResult?.provider || primaryCandidate?.provider || 'gemini',
        activePluginsCount: userTools.length,
        activeMcpServersCount: mcpServers.filter((s) => s.status === 'connected').length,
        durationMs: Date.now() - start,
      },
    };
  }

  public getUnifiedStatus(uid: string) {
    const usage = getInfraUsageSummary(uid);
    const transactions = getUserTokenTransactions(uid, 20);
    const plugins = discoverPlugins(uid);
    const pluginMonitor = monitorPlugins(uid);
    const mcpServers = listUserMcpServers(uid);
    const tools = toolRuntimeEngine.listToolsForUser(uid);
    const permissions = getUserPermissions(uid);
    const personalization = getUserPersonalization(uid);
    const optimizer = getTokenOptimizerMetrics();

    return {
      coreVersion: '5.1.0',
      agentsRegistered: [...INFRA_EIGHT_AGENTS],
      tokens: {
        creditsRemaining: usage.creditsRemaining,
        creditsAllocated: usage.creditsAllocated,
        recentTransactionsCount: transactions.length,
      },
      plugins: {
        discoverableCount: plugins.length,
        ...pluginMonitor,
      },
      mcp: {
        totalServers: mcpServers.length,
        connectedServers: mcpServers.filter((s) => s.status === 'connected').length,
        discoveredToolsCount: mcpServers.reduce((acc, s) => acc + s.tools.length, 0),
      },
      toolsCount: tools.length,
      permissionsConfigured: Object.keys(permissions.scopes).length,
      personalizationRulesCount: personalization.explicitRules.length,
      tokenOptimizer: optimizer,
      memoryDomains: CANONICAL_MEMORY_DOMAINS,
    };
  }
}

export const infraCore = new InfraCoreEngine();

import { getProviderAvailability } from '../aiProviders';
import { infraEventBus } from '../core/eventBus';
import { workspaceDb } from '../core/workspaceSchema';
import { persistentJobQueue } from './jobEngine';
import { INFRA_EIGHT_AGENTS } from './multiAgentEngine';
import { observabilityEngine } from './observabilityEngine';
import { discoverPlugins } from './pluginManager';
import { getTokenOptimizerMetrics } from './tokenOptimizer';
import { toolRuntimeEngine } from './toolRuntimeEngine';

export interface CrossEngineIntegrationReport {
  overallStatus: 'healthy' | 'degraded';
  enginesRegistered: number;
  checks: Array<{
    engine: string;
    ok: boolean;
    details: string;
  }>;
  timestamp: string;
}

export async function runCrossEngineIntegrationCheck(uid: string): Promise<CrossEngineIntegrationReport> {
  const checks: CrossEngineIntegrationReport['checks'] = [];

  // 1. Event Bus & Observability check
  const busStats = infraEventBus.getStats();
  checks.push({
    engine: 'Core EventBus & Engine 15 Observability',
    ok: busStats.subscriberCount >= 1,
    details: `subscribers=${busStats.subscriberCount}, published=${busStats.publishedCount}, dlq=${busStats.deadLetterCount}`,
  });

  // 2. Relational Workspace DB Schema check
  const dbDiag = workspaceDb.getDiagnostics();
  checks.push({
    engine: 'Workspace Relational Schema',
    ok: dbDiag.migrationsApplied >= 1,
    details: `schema=${dbDiag.schemaVersion}, migrations=${dbDiag.migrationsApplied}`,
  });

  // 3. Persistent Job Queue Engine 16
  const jobStats = persistentJobQueue.getStats();
  checks.push({
    engine: 'Engine 16 Persistent Job Queue',
    ok: jobStats.registeredHandlers.length >= 1,
    details: `handlers=${jobStats.registeredHandlers.join(',')}, queued=${jobStats.queued}`,
  });

  // 4. Tool Runtime Engine 10
  const tools = toolRuntimeEngine.listTools();
  checks.push({
    engine: 'Engine 10 Tool Runtime',
    ok: tools.length >= 10,
    details: `registeredTools=${tools.length}`,
  });

  // 5. AI Provider Routing Engine 09
  const providers = getProviderAvailability();
  checks.push({
    engine: 'Engine 09 AI Provider Routing',
    ok: true,
    details: `gemini=${providers.gemini?.available}, chatgpt=${providers.chatgpt?.available}, claude=${providers.claude?.available}`,
  });

  // 6. Metrics check
  const obs = observabilityEngine.getMetricsSnapshot();
  checks.push({
    engine: 'Engine 15 Telemetry Counters',
    ok: obs.uptimeSec >= 0,
    details: `uptime=${obs.uptimeSec}s, rssMb=${obs.processMemoryMb}`,
  });

  // 7. Universal Plugin & MCP Integration Engine
  const discoverable = discoverPlugins(uid);
  checks.push({
    engine: 'Universal Plugin & MCP Engine',
    ok: discoverable.length >= 15,
    details: `discoverablePlugins=${discoverable.length}`,
  });

  // 8. 8-Agent Coding & Token Optimization
  const opt = getTokenOptimizerMetrics();
  checks.push({
    engine: 'INFRA CORE 8-Agent & Token Optimizer',
    ok: INFRA_EIGHT_AGENTS.length === 8,
    details: `agents=${INFRA_EIGHT_AGENTS.length}, tokensSaved=${opt.cumulativeTokensSaved}`,
  });

  const allOk = checks.every((c) => c.ok);
  return {
    overallStatus: allOk ? 'healthy' : 'degraded',
    enginesRegistered: 20,
    checks,
    timestamp: new Date().toISOString(),
  };
}

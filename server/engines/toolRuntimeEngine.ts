import crypto from 'node:crypto';
import { infraEventBus } from '../core/eventBus';
import { ToolExecutionEntity, ToolRecordEntity, workspaceDb } from '../core/workspaceSchema';
import { executeInfraPlugin, INFRA_PLUGIN_REGISTRY, InfraPluginPermissions } from '../infraPlugins';
import { checkOperationPermission, OperationRiskTier, PermissionScope } from '../permissionService';
import { redactSecrets } from '../safetyEngine';
import { invokeMcpTool, listDiscoveredMcpToolsForUser } from './mcpEngine';
import { discoverPlugins, executeUniversalPlugin } from './pluginManager';

export interface ToolParamSchema {
  type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  required?: boolean;
  maxLength?: number;
}

export interface RegisteredToolSpec {
  id: string;
  name: string;
  category: string;
  version: string;
  riskTier: OperationRiskTier;
  requiredScope?: PermissionScope;
  timeoutMs: number;
  schema: Record<string, ToolParamSchema>;
  execute: (args: Record<string, any>, ctx: { uid: string; workspaceId: string }) => Promise<any>;
}

export interface ToolInvokeResult {
  ok: boolean;
  toolId: string;
  requestId: string;
  source: 'builtin' | 'plugin' | 'mcp';
  data?: any;
  error?: string;
  cached?: boolean;
  durationMs: number;
}

class ToolRuntimeEngine {
  private registry = new Map<string, RegisteredToolSpec>();
  private idempotencyCache = new Map<string, { result: ToolInvokeResult; expiresAt: number }>();

  constructor() {
    this.bootstrapBuiltInTools();
  }

  private bootstrapBuiltInTools(): void {
    for (const plugin of INFRA_PLUGIN_REGISTRY) {
      this.registerTool({
        id: `plugin.${plugin.id}`,
        name: plugin.name,
        category: plugin.category,
        version: plugin.version,
        riskTier:
          plugin.id === 'safe_code_runner'
            ? 'destructive'
            : plugin.category === 'search' || plugin.category === 'media'
            ? 'external_network'
            : 'read_only',
        requiredScope:
          plugin.id === 'safe_code_runner'
            ? 'project_execution'
            : plugin.category === 'search'
            ? 'network_access'
            : undefined,
        timeoutMs: plugin.timeoutMs,
        schema: {},
        execute: async (args, ctx) => {
          const perms: InfraPluginPermissions = {
            webGrounding: true,
            librarySearch: true,
            codeSandbox: true,
            documentVision: true,
            memoryEnabled: true,
          };
          return await executeInfraPlugin(plugin.id, args, { uid: ctx.uid, permissions: perms });
        },
      });
    }

    this.registerTool({
      id: 'os.package.search',
      name: 'OS Package Registry Search',
      category: 'package_manager',
      version: '1.0.0',
      riskTier: 'external_network',
      requiredScope: 'network_access',
      timeoutMs: 8_000,
      schema: {
        query: { type: 'string', required: true, maxLength: 120 },
        manager: { type: 'string', required: false, maxLength: 16 },
      },
      execute: async (args) => {
        const { searchPackageRegistry } = await import('./packageManagerEngine');
        const mgr = args.manager === 'pip' ? 'pip' : 'npm';
        return await searchPackageRegistry(String(args.query), mgr);
      },
    });

    this.registerTool({
      id: 'os.browser.open',
      name: 'OS Browser Open & Extract',
      category: 'browser',
      version: '1.0.0',
      riskTier: 'external_network',
      requiredScope: 'browser_access',
      timeoutMs: 12_000,
      schema: {
        url: { type: 'string', required: true, maxLength: 1000 },
        sessionId: { type: 'string', required: false, maxLength: 80 },
      },
      execute: async (args, ctx) => {
        const { browserOpenUrl } = await import('./browserEngine');
        return await browserOpenUrl({
          uid: ctx.uid,
          workspaceId: ctx.workspaceId,
          url: String(args.url),
          sessionId: typeof args.sessionId === 'string' ? args.sessionId : undefined,
        });
      },
    });

    this.registerTool({
      id: 'os.agent.delegate',
      name: 'OS 8-Agent Coordinator Delegate',
      category: 'agents',
      version: '1.0.0',
      riskTier: 'reversible_edit',
      requiredScope: 'project_files',
      timeoutMs: 15_000,
      schema: {
        agent: { type: 'string', required: true, maxLength: 40 },
        action: { type: 'string', required: true, maxLength: 60 },
        input: { type: 'object', required: false },
        approved: { type: 'boolean', required: false },
      },
      execute: async (args, ctx) => {
        const { delegateToOsAgent } = await import('./osAgentCoordinator');
        return await delegateToOsAgent({
          uid: ctx.uid,
          workspaceId: ctx.workspaceId,
          task: {
            agent: args.agent as any,
            action: String(args.action),
            input: args.input && typeof args.input === 'object' ? args.input : {},
            approved: Boolean(args.approved),
          },
          deductTokens: false,
        });
      },
    });

    this.registerTool({
      id: 'os.template.apply',
      name: 'OS Built-in Template Materializer',
      category: 'templates',
      version: '1.0.0',
      riskTier: 'reversible_edit',
      requiredScope: 'file_creation',
      timeoutMs: 5_000,
      schema: {
        templateId: { type: 'string', required: true, maxLength: 60 },
        targetPath: { type: 'string', required: false, maxLength: 200 },
      },
      execute: async (args, ctx) => {
        const { applyOsTemplateToWorkspace } = await import('./osTemplatesEngine');
        return applyOsTemplateToWorkspace({
          uid: ctx.uid,
          workspaceId: ctx.workspaceId,
          templateId: String(args.templateId),
          targetPath: typeof args.targetPath === 'string' ? args.targetPath : undefined,
        });
      },
    });
  }

  public registerTool(spec: RegisteredToolSpec): void {
    this.registry.set(spec.id, spec);
    const entity: ToolRecordEntity = {
      id: spec.id,
      name: spec.name,
      category: spec.category,
      version: spec.version,
      riskTier: spec.riskTier,
      registeredAt: new Date().toISOString(),
    };
    workspaceDb.tools.set(spec.id, entity);
  }

  public listTools(): Array<Omit<RegisteredToolSpec, 'execute'>> {
    return Array.from(this.registry.values()).map(({ execute: _exec, ...rest }) => rest);
  }

  public listToolsForUser(uid: string): Array<
    Omit<RegisteredToolSpec, 'execute'> & {
      source: 'builtin' | 'plugin' | 'mcp';
      serverId?: string;
      pluginId?: string;
    }
  > {
    const out: Array<
      Omit<RegisteredToolSpec, 'execute'> & {
        source: 'builtin' | 'plugin' | 'mcp';
        serverId?: string;
        pluginId?: string;
      }
    > = this.listTools().map((t) => ({ ...t, source: 'builtin' }));

    for (const mcpTool of listDiscoveredMcpToolsForUser(uid)) {
      out.push({
        id: mcpTool.fqToolId,
        name: `${mcpTool.serverName}: ${mcpTool.name}`,
        category: 'mcp',
        version: '1.0.0',
        riskTier: 'external_network',
        requiredScope: 'external_apis',
        timeoutMs: 10_000,
        schema: {},
        source: 'mcp',
        serverId: mcpTool.serverId,
      });
    }

    for (const p of discoverPlugins(uid)) {
      if (p.manifest.source === 'custom' && p.installation?.state === 'INITIALIZED') {
        for (const op of p.manifest.operations) {
          out.push({
            id: `universal.${p.manifest.pluginId}.${op.name}`,
            name: `${p.manifest.name}: ${op.name}`,
            category: 'plugin',
            version: p.manifest.version,
            riskTier: op.readOnly === false ? 'reversible_edit' : 'external_network',
            requiredScope: 'external_apis',
            timeoutMs: 8_000,
            schema: {},
            source: 'plugin',
            pluginId: p.manifest.pluginId,
          });
        }
      }
    }

    return out;
  }

  public validateArgs(spec: RegisteredToolSpec, args: Record<string, any>): { valid: boolean; error?: string } {
    for (const [key, rules] of Object.entries(spec.schema)) {
      const val = args[key];
      if (rules.required && (val === undefined || val === null || val === '')) {
        return { valid: false, error: `Missing required parameter "${key}".` };
      }
      if (val !== undefined && val !== null) {
        if (rules.type === 'array' && !Array.isArray(val)) {
          return { valid: false, error: `Parameter "${key}" must be an array.` };
        }
        if (rules.type !== 'array' && typeof val !== rules.type) {
          return { valid: false, error: `Parameter "${key}" must be of type ${rules.type}.` };
        }
        if (rules.type === 'string' && rules.maxLength && String(val).length > rules.maxLength) {
          return { valid: false, error: `Parameter "${key}" exceeds maxLength ${rules.maxLength}.` };
        }
      }
    }
    return { valid: true };
  }

  private recordToolExecution(entity: Omit<ToolExecutionEntity, 'id' | 'timestamp'>): void {
    const id = `texec_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    workspaceDb.toolExecutions.set(id, {
      id,
      ...entity,
      timestamp: new Date().toISOString(),
    });
  }

  public async invoke(params: {
    toolId: string;
    uid: string;
    workspaceId?: string;
    args?: Record<string, any>;
    approved?: boolean;
    requestId?: string;
    idempotencyKey?: string;
    allowLocalhostForTest?: boolean;
  }): Promise<ToolInvokeResult> {
    const start = Date.now();
    const workspaceId = params.workspaceId || 'default';
    const requestId = params.requestId || `treq_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;

    if (params.idempotencyKey) {
      const idemKey = `${params.uid}:${params.toolId}:${params.idempotencyKey}`;
      const cached = this.idempotencyCache.get(idemKey);
      if (cached && cached.expiresAt > Date.now()) {
        return { ...cached.result, requestId, cached: true };
      }
    }

    // Dynamic MCP dispatch: mcp.<serverId>.<toolName>
    if (params.toolId.startsWith('mcp.')) {
      const parts = params.toolId.split('.');
      const serverId = parts[1] || '';
      const toolName = parts.slice(2).join('.');
      const res = await invokeMcpTool({
        uid: params.uid,
        serverId,
        toolName,
        args: params.args,
        approved: params.approved,
        allowLocalhostForTest: params.allowLocalhostForTest,
      });
      return {
        ok: res.ok,
        toolId: params.toolId,
        requestId,
        source: 'mcp',
        data: res.ok ? { text: res.contentText, raw: res.rawResult } : undefined,
        error: res.error,
        durationMs: res.durationMs,
      };
    }

    // Dynamic Universal Plugin dispatch: universal.<pluginId>.<operation>
    if (params.toolId.startsWith('universal.')) {
      const parts = params.toolId.split('.');
      const pluginId = parts[1] || '';
      const operation = parts.slice(2).join('.') || 'run';
      const res = await executeUniversalPlugin({
        uid: params.uid,
        pluginId,
        operation,
        args: params.args,
        approved: params.approved,
        allowLocalhostForTest: params.allowLocalhostForTest,
      });
      this.recordToolExecution({
        requestId,
        uid: params.uid,
        workspaceId,
        toolId: params.toolId,
        source: 'plugin',
        ok: res.ok,
        durationMs: res.durationMs,
        error: res.error,
      });
      return {
        ok: res.ok,
        toolId: params.toolId,
        requestId,
        source: 'plugin',
        data: res.data ?? res.text,
        error: res.error,
        durationMs: res.durationMs,
      };
    }

    const spec = this.registry.get(params.toolId);
    if (!spec) {
      return {
        ok: false,
        toolId: params.toolId,
        requestId,
        source: 'builtin',
        error: `Tool "${params.toolId}" not registered.`,
        durationMs: Date.now() - start,
      };
    }

    if (spec.requiredScope) {
      const perm = checkOperationPermission(params.uid, spec.requiredScope, {
        workspaceId,
        approved: params.approved,
      });
      if (!perm.allowed) {
        return {
          ok: false,
          toolId: spec.id,
          requestId,
          source: 'builtin',
          error: perm.reason || `Tool "${spec.id}" permission denied.`,
          durationMs: Date.now() - start,
        };
      }
    }

    const args = params.args || {};
    const val = this.validateArgs(spec, args);
    if (!val.valid) {
      return {
        ok: false,
        toolId: spec.id,
        requestId,
        source: 'builtin',
        error: val.error,
        durationMs: Date.now() - start,
      };
    }

    try {
      const data = await Promise.race([
        spec.execute(args, { uid: params.uid, workspaceId }),
        new Promise((_, reject) => setTimeout(() => reject(new Error(`Tool "${spec.id}" timed out`)), spec.timeoutMs)),
      ]);
      const durationMs = Date.now() - start;

      this.recordToolExecution({
        requestId,
        uid: params.uid,
        workspaceId,
        toolId: spec.id,
        source: 'builtin',
        ok: true,
        durationMs,
      });

      await infraEventBus.publish({
        domain: 'tool.runtime',
        eventType: 'tool.executed',
        uid: params.uid,
        workspaceId,
        payload: { toolId: spec.id, requestId, ok: true, durationMs },
      });

      const result: ToolInvokeResult = {
        ok: true,
        toolId: spec.id,
        requestId,
        source: 'builtin',
        data,
        durationMs,
      };

      if (params.idempotencyKey) {
        this.idempotencyCache.set(`${params.uid}:${params.toolId}:${params.idempotencyKey}`, {
          result,
          expiresAt: Date.now() + 60_000,
        });
      }

      return result;
    } catch (err: any) {
      const safeErr = redactSecrets(err?.message || String(err));
      const durationMs = Date.now() - start;
      this.recordToolExecution({
        requestId,
        uid: params.uid,
        workspaceId,
        toolId: spec.id,
        source: 'builtin',
        ok: false,
        durationMs,
        error: safeErr,
      });
      return {
        ok: false,
        toolId: spec.id,
        requestId,
        source: 'builtin',
        error: safeErr,
        durationMs,
      };
    }
  }

  public async invokeParallelBatch(
    uid: string,
    calls: Array<{ toolId: string; args?: Record<string, any>; idempotencyKey?: string }>,
    opts?: { workspaceId?: string; approved?: boolean; allowLocalhostForTest?: boolean }
  ): Promise<ToolInvokeResult[]> {
    const readOnlyCalls: typeof calls = [];
    const sequentialCalls: typeof calls = [];

    for (const c of calls.slice(0, 12)) {
      const spec = this.registry.get(c.toolId);
      if (spec && spec.riskTier === 'read_only') {
        readOnlyCalls.push(c);
      } else {
        sequentialCalls.push(c);
      }
    }

    const parallelResults = await Promise.all(
      readOnlyCalls.map((c) =>
        this.invoke({
          toolId: c.toolId,
          uid,
          workspaceId: opts?.workspaceId,
          args: c.args,
          approved: opts?.approved,
          idempotencyKey: c.idempotencyKey,
          allowLocalhostForTest: opts?.allowLocalhostForTest,
        })
      )
    );

    const seqResults: ToolInvokeResult[] = [];
    for (const c of sequentialCalls) {
      seqResults.push(
        await this.invoke({
          toolId: c.toolId,
          uid,
          workspaceId: opts?.workspaceId,
          args: c.args,
          approved: opts?.approved,
          idempotencyKey: c.idempotencyKey,
          allowLocalhostForTest: opts?.allowLocalhostForTest,
        })
      );
    }

    return [...parallelResults, ...seqResults];
  }
}

export const toolRuntimeEngine = new ToolRuntimeEngine();

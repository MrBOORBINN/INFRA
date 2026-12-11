import express from 'express';

export function buildInfraOpenApiSpec(serverOrigin?: string) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'INFRA VOLT Workspace Engine API',
      version: '5.2.0',
      description: 'Unified INFRA OS workspace, package manager, headless-capable browser, 8-agent coordinator, conditional automation, continuous token economy, connectors, and built-in templates API.',
    },
    servers: [{ url: serverOrigin || 'http://localhost:3000' }],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
      },
    },
    security: [{ BearerAuth: [] }],
    paths: {
      '/api/infra/health': { get: { summary: 'System health and adapter readiness' } },
      '/api/v1/engine/openapi.json': { get: { summary: 'OpenAPI 3.1 specification' } },
      '/api/v1/engine/core/status': { get: { summary: 'Unified INFRA CORE status, token economy, optimizer metrics, and active plugins/MCP' } },
      '/api/v1/engine/tokens/transactions': { get: { summary: 'Typed user token transaction ledger (INITIAL_GRANT, CONTINUOUS_REFILL, usage, refunds, adjustments)' } },
      '/api/v1/engine/tokens/refill-status': { get: { summary: 'Live 6-hour continuous fractional token drip status and refill history' } },
      '/api/v1/engine/tokens/agents': { get: { summary: 'Per-agent daily token and credit usage budgets' } },
      '/api/v1/engine/tokens/estimate': { post: { summary: 'Pre-flight token and credit cost estimation for multi-step tasks' } },
      '/api/v1/engine/fs/rename': { post: { summary: 'Workspace-confined rename or move file/directory' } },
      '/api/v1/engine/fs/batch-edit': { post: { summary: 'Atomic pre-validated multi-file edit with automatic diff snapshots' } },
      '/api/v1/engine/fs/delete': { post: { summary: 'Confirmation-gated destructive file/folder deletion' } },
      '/api/v1/engine/fs/build-check': { post: { summary: 'Inspect workspace build and typecheck errors cleanly' } },
      '/api/v1/engine/packages/managers': { get: { summary: 'Detect live server availability of npm, pnpm, pip, and pip3' } },
      '/api/v1/engine/packages/search': { get: { summary: 'Search live npm or PyPI package registries' } },
      '/api/v1/engine/packages/inspect': { get: { summary: 'Inspect package versions, dependencies, and metadata' } },
      '/api/v1/engine/packages/lockfiles': { get: { summary: 'Inspect package-lock.json, pnpm-lock.yaml, and requirements.txt' } },
      '/api/v1/engine/packages/conflicts': { post: { summary: 'Analyze dependency version and lockfile manager conflicts' } },
      '/api/v1/engine/packages/action': { post: { summary: 'Confirmation-gated package install, update, or removal' } },
      '/api/v1/engine/browser/runtime': { get: { summary: 'Inspect headless Chromium/Playwright runtime or HTTP DOM fallback state' } },
      '/api/v1/engine/browser/sessions': { get: { summary: 'List active user browser sessions' } },
      '/api/v1/engine/browser/search': { post: { summary: 'Execute live SSRF-safe web search' } },
      '/api/v1/engine/browser/open': { post: { summary: 'Open URL in stateful browser session and extract structured DOM snapshot' } },
      '/api/v1/engine/browser/navigate': { post: { summary: 'Navigate extracted link index or target URL in browser session' } },
      '/api/v1/engine/browser/back': { post: { summary: 'Navigate back in browser session history' } },
      '/api/v1/engine/browser/submit-form': { post: { summary: 'Confirmation-gated web form submission' } },
      '/api/v1/engine/browser/download': { post: { summary: 'Confirmation-gated remote artifact download into workspace' } },
      '/api/v1/engine/browser/save-memory': { post: { summary: 'Persist browser research findings into project memory domain' } },
      '/api/v1/engine/os/agents': { get: { summary: 'List 8 OS coordinator agent profiles and permission scopes' } },
      '/api/v1/engine/os/delegate': { post: { summary: 'Delegate single task to a specialized OS agent with budget & permission checks' } },
      '/api/v1/engine/os/dag': { post: { summary: 'Execute parallel multi-agent DAG workflow with compressed shared context' } },
      '/api/v1/engine/os/sessions': { get: { summary: 'List resumable workspace sessions' }, post: { summary: 'Create or update workspace session checkpoint' } },
      '/api/v1/engine/os/sessions/{sessionId}/pause': { post: { summary: 'Pause workspace session' } },
      '/api/v1/engine/os/sessions/{sessionId}/resume': { post: { summary: 'Resume workspace session' } },
      '/api/v1/engine/automation/workflows': { get: { summary: 'List user automation workflows' }, post: { summary: 'Create conditional or scheduled automation workflow' } },
      '/api/v1/engine/automation/workflows/{workflowId}/run': { post: { summary: 'Run automation workflow with conditional branching and sensitive-step non-repeat guard' } },
      '/api/v1/engine/automation/workflows/{workflowId}/enqueue': { post: { summary: 'Enqueue automation workflow onto persistent retry job queue' } },
      '/api/v1/engine/automation/workflows/{workflowId}/pause': { post: { summary: 'Pause automation workflow' } },
      '/api/v1/engine/automation/workflows/{workflowId}/resume': { post: { summary: 'Resume automation workflow' } },
      '/api/v1/engine/automation/workflows/{workflowId}/logs': { get: { summary: 'Read persistent workflow execution logs' } },
      '/api/v1/engine/automation/tick': { post: { summary: 'Trigger due scheduled non-sensitive automations' } },
      '/api/v1/engine/connectors/{id}/test': { post: { summary: 'Perform live API connection health check (with token refresh if needed)' } },
      '/api/v1/engine/connectors/{id}/refresh': { post: { summary: 'Refresh stored OAuth token for connector' } },
      '/api/v1/engine/templates': { get: { summary: 'List built-in developer templates (FSM & GDD)' } },
      '/api/v1/engine/templates/{templateId}': { get: { summary: 'Retrieve full reusable template source or Markdown' } },
      '/api/v1/engine/templates/{templateId}/apply': { post: { summary: 'Materialize built-in template directly into user workspace' } },
      '/api/v1/engine/plugins': { get: { summary: 'Discover built-in, OAuth, custom, and MCP-backed plugins' } },
      '/api/v1/engine/plugins/install': { post: { summary: 'Validate and install universal plugin manifest' } },
      '/api/v1/engine/plugins/{pluginId}/authorize': { post: { summary: 'Authorize plugin credentials (encrypted at rest)' } },
      '/api/v1/engine/plugins/{pluginId}/initialize': { post: { summary: 'Verify permissions/credentials and initialize plugin' } },
      '/api/v1/engine/plugins/{pluginId}/execute': { post: { summary: 'Execute authorized universal plugin operation' } },
      '/api/v1/engine/plugins/{pluginId}/disconnect': { post: { summary: 'Disconnect plugin and revoke stored credentials' } },
      '/api/v1/engine/mcp/servers': { get: { summary: 'List user-connected MCP servers and discovered tools' } },
      '/api/v1/engine/mcp/connect': { post: { summary: 'Validate SSRF policy, handshake initialize + tools/list, and connect MCP server' } },
      '/api/v1/engine/mcp/{serverId}/ping': { post: { summary: 'Health check MCP server and refresh tool catalog' } },
      '/api/v1/engine/mcp/{serverId}/tools/call': { post: { summary: 'Invoke schema-validated MCP tool with untrusted output sanitization' } },
      '/api/v1/engine/mcp/{serverId}': { delete: { summary: 'Disconnect MCP server and purge credentials' } },
      '/api/v1/engine/permissions/canonical': { get: { summary: 'Inspect 7 canonical permission levels and user posture' } },
      '/api/v1/engine/permissions/history': { get: { summary: 'Read append-only authorization history' } },
      '/api/v1/engine/permissions/confirm': { post: { summary: 'Issue single-use cryptographic confirmation token for sensitive action' } },
      '/api/v1/engine/coding/scan': { get: { summary: 'Scan project architecture, frameworks, languages, and dependencies' } },
      '/api/v1/engine/coding/execute': { post: { summary: 'Run 8-agent autonomous coding workflow with syntax, security, and test verification' } },
      '/api/v1/engine/memory/domains': { get: { summary: 'List structured domain memories' }, post: { summary: 'Save structured domain memory record' } },
      '/api/v1/engine/observability/metrics': { get: { summary: 'System counters, latency P95 metrics, alerts, and event bus stats' } },
      '/api/v1/engine/observability/traces': { get: { summary: 'Recent operation trace spans scoped to user' } },
      '/api/v1/engine/memory/sync': { post: { summary: 'Incrementally index workspace files and AST chunks into vector vault' } },
      '/api/v1/engine/memory/search': { post: { summary: 'Semantic retrieval over project memories and AST chunks' } },
      '/api/v1/engine/memory/record': { post: { summary: 'Upsert versioned deduplicated project memory record' } },
      '/api/v1/engine/git/snapshot': { post: { summary: 'Create pre-edit Git recovery snapshot' } },
      '/api/v1/engine/git/patch/validate': { post: { summary: 'Validate unified Git diff cleanly without mutating working tree' } },
      '/api/v1/engine/terminal/execute': { post: { summary: 'Run policy-validated sandboxed command with streaming audit' } },
      '/api/v1/engine/jobs': { get: { summary: 'List persistent background jobs' }, post: { summary: 'Enqueue persistent background job' } },
      '/api/v1/engine/dag/execute': { post: { summary: 'Validate and execute DAG multi-agent workflow' } },
      '/api/v1/engine/debugger/analyze': { post: { summary: 'Parse multi-language stack trace and extract enclosing AST context' } },
      '/api/v1/engine/security/scan': { post: { summary: 'Run continuous secret entropy & static security vulnerability scan' } },
      '/api/v1/engine/db/introspect': { post: { summary: 'Introspect schemas, relationships, indexes, and N+1 risks' } },
      '/api/v1/engine/db/migration/plan': { post: { summary: 'Generate safe reversible forward & rollback SQL migration' } },
      '/api/v1/engine/testing/synthesize': { post: { summary: 'Synthesize framework-appropriate unit/E2E tests and mocks' } },
      '/api/v1/engine/knowledge/graph': { get: { summary: 'Build AST symbol/dependency graph and architecture Markdown' } },
      '/api/v1/engine/iac/generate': { post: { summary: 'Generate non-root least-privilege IaC manifests' } },
      '/api/v1/engine/backup/create': { post: { summary: 'Create SHA-256 verified workspace backup archive' } },
      '/api/v1/engine/backup/verify': { post: { summary: 'Verify backup archive integrity' } },
      '/api/v1/engine/backup/restore': { post: { summary: 'Restore verified workspace backup safely' } },
      '/api/v1/engine/integration/validate': { get: { summary: 'Run Engine 20 cross-engine wiring verification' } },
      '/api/v1/monitoring/overview': { get: { summary: 'System-owner monitoring overview (tokens, plugins, MCP, providers, errors)' } },
    },
  };
}

export function validateRequiredStringFields(
  body: Record<string, any> | undefined,
  fields: string[],
  res: express.Response
): boolean {
  for (const field of fields) {
    const val = body?.[field];
    if (typeof val !== 'string' || !val.trim()) {
      res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        error: `Field "${field}" is required and must be a non-empty string.`,
      });
      return false;
    }
  }
  return true;
}

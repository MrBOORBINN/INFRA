/**
 * INF PIRATE — Master Intelligence & Autonomous Model Orchestrator
 * Central orchestrator and administrator for the INFRA Personal AI Network.
 * Manages INF BRAIN health, secondary failovers, agent dispatch, and security isolation.
 */

export interface ProviderStatus {
  isConfigured: boolean;
  isAvailable: boolean;
  quotaBlockedUntil: number;
  consecutiveErrors: number;
  lastError?: string;
  lastSuccessTime: number;
  totalRequests: number;
}

export interface NetworkTelemetry {
  version: string;
  uptimeSeconds: number;
  activePersonalAssistants: number;
  activeAgentTasks: number;
  providers: {
    infBrain: ProviderStatus;
    openai: ProviderStatus;
    smartEngine: ProviderStatus;
  };
  recentAuditLogs: {
    timestamp: string;
    level: 'info' | 'warn' | 'error';
    event: string;
    details?: string;
  }[];
}

class InfPirateMasterIntelligence {
  private startTime: number = Date.now();
  private auditLogs: NetworkTelemetry['recentAuditLogs'] = [];

  private providers: NetworkTelemetry['providers'] = {
    infBrain: {
      isConfigured: true,
      isAvailable: true,
      quotaBlockedUntil: 0,
      consecutiveErrors: 0,
      lastSuccessTime: Date.now(),
      totalRequests: 0,
    },
    openai: {
      isConfigured: false,
      isAvailable: false,
      quotaBlockedUntil: 0,
      consecutiveErrors: 0,
      lastSuccessTime: 0,
      totalRequests: 0,
    },
    smartEngine: {
      isConfigured: true,
      isAvailable: true,
      quotaBlockedUntil: 0,
      consecutiveErrors: 0,
      lastSuccessTime: Date.now(),
      totalRequests: 0,
    },
  };

  private registeredAssistants: Set<string> = new Set();
  private activeTasksCount: number = 0;
  private proxyStreamingDisabled: boolean = false;
  private proxyGenerationDisabled: boolean = false;

  constructor() {
    this.log('info', 'INF PIRATE Master Intelligence initialized with INFRA Unified AI Engine.');
  }

  public isStreamingDisabled(): boolean {
    return this.proxyStreamingDisabled;
  }

  public setStreamingDisabled(disabled: boolean) {
    this.proxyStreamingDisabled = disabled;
  }

  public isProxyGenerationDisabled(): boolean {
    return this.proxyGenerationDisabled;
  }

  public setProxyGenerationDisabled(disabled: boolean) {
    this.proxyGenerationDisabled = disabled;
    if (disabled) {
      this.providers.infBrain.isAvailable = false;
      this.log('warn', 'INF BRAIN proxy generation disabled.');
    }
  }

  public registerAssistant(assistantId: string) {
    this.registeredAssistants.add(assistantId);
  }

  public getAssistantCount(): number {
    return Math.max(1, this.registeredAssistants.size);
  }

  public updateOpenAiConfig(hasKey: boolean) {
    this.providers.openai.isConfigured = hasKey;
    this.providers.openai.isAvailable = hasKey;
  }

  public getInfBrainStatus(): ProviderStatus {
    return this.providers.infBrain;
  }

  public recordSuccess(provider: 'infBrain' | 'openai' | 'smartEngine' | string) {
    const p = (this.providers as any)[provider];
    if (!p) return;
    p.consecutiveErrors = 0;
    p.isAvailable = true;
    p.lastSuccessTime = Date.now();
    p.totalRequests++;
  }

  public recordFailure(provider: 'infBrain' | 'openai' | 'smartEngine' | string, error: any) {
    const p = (this.providers as any)[provider];
    if (!p) return;
    p.consecutiveErrors++;
    p.totalRequests++;

    const errMsg = String(error?.message || error || '');
    p.lastError = errMsg.slice(0, 150);
    if (p.consecutiveErrors >= 3) {
      p.isAvailable = false;
      this.log('error', `Provider ${provider} degraded after ${p.consecutiveErrors} consecutive errors.`);
    }
  }

  public log(level: 'info' | 'warn' | 'error', event: string, details?: string) {
    this.auditLogs.unshift({
      timestamp: new Date().toISOString(),
      level,
      event,
      details,
    });
    if (this.auditLogs.length > 50) {
      this.auditLogs.pop();
    }
  }

  public getTelemetry(): NetworkTelemetry {
    return {
      version: 'INFRA-NET-2.0.0',
      uptimeSeconds: Math.floor((Date.now() - this.startTime) / 1000),
      activePersonalAssistants: this.getAssistantCount(),
      activeAgentTasks: this.activeTasksCount,
      providers: { ...this.providers },
      recentAuditLogs: [...this.auditLogs],
    };
  }

  public verifyOwner(email?: string | null): boolean {
    if (!email) return false;
    const normalized = email.trim().toLowerCase();
    return normalized === 'ravimakwana2079@gmail.com';
  }
}

export const infPirate = new InfPirateMasterIntelligence();

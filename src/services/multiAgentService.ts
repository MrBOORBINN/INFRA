/**
 * INF BRAIN Multi-Agent System Service
 * Manages independent AI agent lifecycle, per-chat token accounting (4 to 7h refill cycle),
 * isolated context management, and real-time state synchronization.
 */

import { AgentState } from '../types';
import { auth } from '../firebase';
import { getApiUrl } from '../lib/apiBase';

export interface AgentTokenStatus {
  chatId: string;
  agentId: string;
  name: string;
  status: 'active' | 'executing' | 'refilling';
  tokensRemaining: number;
  tokensAllocated: number;
  refillAt: number;
  refillInMs: number;
  refillHoursRemaining: number;
}

export class MultiAgentService {
  private static instance: MultiAgentService;
  private agentCache: Map<string, AgentState> = new Map();
  private subscribers: Set<(agents: Map<string, AgentState>) => void> = new Set();

  private constructor() {}

  public static getInstance(): MultiAgentService {
    if (!MultiAgentService.instance) {
      MultiAgentService.instance = new MultiAgentService();
    }
    return MultiAgentService.instance;
  }

  /**
   * Generates or retrieves unique agent ID for a conversation
   */
  public getAgentIdForChat(chatId: string): string {
    return `agent_${chatId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  }

  /**
   * Fetches the server-authoritative token and execution state for a specific chat agent
   */
  public async getAgentState(chatId: string, chatTitle?: string): Promise<AgentState> {
    const agentId = this.getAgentIdForChat(chatId);
    
    try {
      const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
      const headers: Record<string, string> = {};
      if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

      const res = await fetch(getApiUrl(`/api/agents/${encodeURIComponent(chatId)}?title=${encodeURIComponent(chatTitle || 'Chat Agent')}`), {
        headers
      });

      if (res.ok) {
        const data = await res.json();
        if (data.agent) {
          this.agentCache.set(chatId, data.agent);
          this.notifySubscribers();
          return data.agent;
        }
      }
    } catch (err) {
      console.warn(`[MultiAgentService] Notice fetching agent for chat ${chatId}:`, err);
    }

    // Default optimistic state if offline or pending
    const existing = this.agentCache.get(chatId);
    if (existing) return existing;

    const fallback: AgentState = {
      id: agentId,
      chatId,
      name: `Agent ${chatTitle ? `(${chatTitle.slice(0, 15)})` : chatId.slice(-4)}`,
      status: 'active',
      tokensRemaining: 1000,
      tokensAllocated: 1000,
      refillAt: Date.now() + 5 * 60 * 60 * 1000,
      refillInMs: 5 * 60 * 60 * 1000,
      createdAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
      installedPackages: []
    };

    this.agentCache.set(chatId, fallback);
    return fallback;
  }

  /**
   * Updates cached tokens after live model inference stream event
   */
  public updateAgentTokens(chatId: string, tokensRemaining: number, refillAt?: number) {
    const agent = this.agentCache.get(chatId);
    if (agent) {
      agent.tokensRemaining = Math.max(0, tokensRemaining);
      agent.status = agent.tokensRemaining <= 0 ? 'refilling' : 'active';
      if (typeof refillAt === 'number') {
        agent.refillAt = refillAt;
        agent.refillInMs = Math.max(0, refillAt - Date.now());
      }
      agent.lastActiveAt = new Date().toISOString();
      this.agentCache.set(chatId, { ...agent });
      this.notifySubscribers();
    }
  }

  /**
   * Requests server-authoritative refill check for a chat
   */
  public async requestRefill(chatId: string): Promise<{ success: boolean; tokensRemaining: number; message: string }> {
    try {
      const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

      const res = await fetch(getApiUrl(`/api/agents/${encodeURIComponent(chatId)}/refill`), {
        method: 'POST',
        headers
      });

      const data = await res.json();
      if (data.agent) {
        this.agentCache.set(chatId, data.agent);
        this.notifySubscribers();
      }

      return {
        success: data.success || false,
        tokensRemaining: data.agent?.tokensRemaining ?? 0,
        message: data.message || (data.success ? 'Tokens refilled successfully.' : 'Refill timer is still running.')
      };
    } catch (err: any) {
      return {
        success: false,
        tokensRemaining: 0,
        message: err?.message || 'Failed to request token refill.'
      };
    }
  }

  /**
   * Subscribes to agent state updates
   */
  public subscribe(callback: (agents: Map<string, AgentState>) => void): () => void {
    this.subscribers.add(callback);
    callback(new Map(this.agentCache));
    return () => {
      this.subscribers.delete(callback);
    };
  }

  private notifySubscribers() {
    const copy = new Map(this.agentCache);
    this.subscribers.forEach(cb => {
      try {
        cb(copy);
      } catch (e) {
        console.warn("[MultiAgentService] Subscriber error:", e);
      }
    });
  }
}

export const multiAgentService = MultiAgentService.getInstance();

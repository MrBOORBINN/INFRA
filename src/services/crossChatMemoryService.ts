/**
 * Cross-Chat Memory Retrieval Service
 * Enables on-demand, permissioned cross-conversation information search.
 * Strict isolation: Agents never automatically load outside chats unless explicitly requested.
 */

import { auth } from '../firebase';
import { getApiUrl } from '../lib/apiBase';
import { CrossChatSearchResult } from '../types';

export const CROSS_CHAT_TRIGGERS = [
  /search (my )?(old|previous) chats/i,
  /find what we discussed/i,
  /continue (my )?previous project/i,
  /what repository did i install/i,
  /find (my )?previous instructions/i,
  /in (my )?other chat/i,
  /earlier conversation/i,
  /previous chat/i,
  /search across (all )?chats/i
];

/**
 * Checks if a user prompt is requesting cross-chat historical retrieval
 */
export function isCrossChatRetrievalIntent(text: string): boolean {
  return CROSS_CHAT_TRIGGERS.some(regex => regex.test(text));
}

/**
 * Extracts the search query from a cross-chat retrieval prompt
 */
export function extractCrossChatQuery(text: string): string {
  let cleaned = text
    .replace(/search (my )?(old|previous) chats for/i, '')
    .replace(/search (my )?(old|previous) chats/i, '')
    .replace(/find what we discussed (about|regarding)?/i, '')
    .replace(/find (my )?previous instructions (for|about)?/i, '')
    .replace(/what repository did i install earlier/i, 'repository')
    .replace(/continue (my )?previous project/i, 'project')
    .trim();

  return cleaned || text.trim();
}

/**
 * Performs on-demand search across user's authorized conversations
 */
export async function searchCrossChatHistory(
  query: string, 
  currentChatId?: string,
  limit: number = 5
): Promise<{ success: boolean; results: CrossChatSearchResult[]; error?: string }> {
  try {
    const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

    const res = await fetch(getApiUrl('/api/agent/cross-chat-search'), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        query,
        currentChatId,
        limit
      })
    });

    if (!res.ok) {
      throw new Error(`Server returned HTTP ${res.status}`);
    }

    const data = await res.json();
    return {
      success: true,
      results: data.results || []
    };
  } catch (err: any) {
    console.warn("[CrossChatMemoryService] Search error:", err);
    return {
      success: false,
      results: [],
      error: err?.message || "Failed to search historical chats."
    };
  }
}

/**
 * Formats cross-chat results into a contextual citation block for agent reasoning
 */
export function formatCrossChatContext(results: CrossChatSearchResult[]): string {
  if (!results || results.length === 0) return '';

  let context = `\n\n[ON-DEMAND CROSS-CHAT HISTORICAL RETRIEVAL]:\n`;
  context += `The user explicitly requested historical information from their previous authorized conversations:\n\n`;

  results.forEach((r, idx) => {
    const dateStr = new Date(r.timestamp).toLocaleDateString();
    context += `[Record #${idx + 1}] Chat: "${r.chatTitle}" (Chat ID: ${r.chatId}, Date: ${dateStr})\n`;
    context += `${r.role === 'user' ? 'User' : 'Assistant'}: "${r.content.trim()}"\n\n`;
  });

  context += `Instruction to Agent: Synthesize your answer using these verified historical facts. Always cite the chat title and approximate date when referencing previous projects or instructions.\n`;
  return context;
}

/**
 * INFRA Live Web Search & Grounding Service
 * Multi-provider search (Brave primary, Tavily fallback, DDG public fallback)
 * Provides real-time internet access with verifiable source citations.
 */

import { auth } from '../firebase';
import { getApiUrl } from '../lib/apiBase';

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
  publishedDate?: string;
  favicon?: string;
}

export interface SearchResponse {
  success: boolean;
  query: string;
  provider: 'brave' | 'tavily' | 'duckduckgo' | 'none';
  results: SearchResultItem[];
  message?: string;
}

export interface WebpageBrowseResult {
  success: boolean;
  url: string;
  title: string;
  excerpt: string;
  length: number;
  error?: string;
}

/**
 * Queries the live internet via server proxy
 */
export async function searchLiveInternet(query: string, count: number = 5): Promise<SearchResponse> {
  try {
    const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

    const res = await fetch(getApiUrl('/api/search'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ query, count })
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return {
        success: false,
        query,
        provider: 'none',
        results: [],
        message: err.error || `HTTP error ${res.status}`
      };
    }

    const data: SearchResponse = await res.json();
    return data;
  } catch (err: any) {
    console.warn("[WebSearchService] Search failed:", err);
    return {
      success: false,
      query,
      provider: 'none',
      results: [],
      message: err.message || "Network error while reaching search service."
    };
  }
}

/**
 * Fetches and extracts clean textual content from a webpage safely
 */
export async function fetchWebpageContent(url: string): Promise<WebpageBrowseResult> {
  try {
    const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

    const res = await fetch(getApiUrl('/api/browse'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ url })
    });

    const data = await res.json();
    if (!res.ok || !data.success) {
      return {
        success: false,
        url,
        title: '',
        excerpt: '',
        length: 0,
        error: data.error || data.message || `Failed to read webpage (${res.status})`
      };
    }

    return {
      success: true,
      url: data.url,
      title: data.title || '',
      excerpt: data.excerpt || '',
      length: data.length || 0
    };
  } catch (err: any) {
    return {
      success: false,
      url,
      title: '',
      excerpt: '',
      length: 0,
      error: err.message || "Failed to establish connection to target site."
    };
  }
}

/**
 * Formats live search results into a clean context prompt block
 */
export function formatSearchGroundingContext(results: SearchResultItem[]): string {
  if (!results || results.length === 0) return "";

  let promptBlock = "\n[LIVE INTERNET GROUNDING SOURCES]\n";
  results.forEach((item, index) => {
    promptBlock += `[Source ${index + 1}]: "${item.title}"\nURL: ${item.url}\nExcerpt: ${item.snippet}\n\n`;
  });
  promptBlock += "INSTRUCTION: Synthesize these factual web sources into your answer. Cite your sources naturally with links [Title](URL).\n";
  return promptBlock;
}

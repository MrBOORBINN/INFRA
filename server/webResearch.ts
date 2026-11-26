import { sanitizeUntrustedContext } from './safetyEngine';

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
  publishedDate: string;
  favicon: string;
}

export interface SafeFetchedWebPage {
  url: string;
  finalUrl?: string;
  title: string;
  description: string;
  content: string;
  ok: boolean;
  error?: string;
  robotsAllowed?: boolean;
}

const robotsCache = new Map<string, { disallow: string[]; expiresAt: number }>();

function decodeXml(str: string): string {
  return (str || '')
    .replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isPrivateOrBlockedHostname(rawHost: string): boolean {
  const cleanHost = (rawHost || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!cleanHost) return true;

  // Strip IPv6 zone ID if present (e.g., fe80::1%eth0)
  const host = cleanHost.split('%')[0];

  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::' ||
    host === 'metadata.google.internal' ||
    host === 'metadata' ||
    host.endsWith('.internal') ||
    host.endsWith('.local') ||
    host.endsWith('.localhost') ||
    host.startsWith('127.') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    host.startsWith('0.') ||
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host) ||
    /^fc[0-9a-f]{2}:/i.test(host) ||
    /^fd[0-9a-f]{2}:/i.test(host) ||
    /^fe[89ab][0-9a-f]:/i.test(host) ||
    /^::ffff:(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)/i.test(host) ||
    /^::ffff:7f/i.test(host) ||
    /^0x[0-9a-f]+$/i.test(host) ||
    /^\d+$/.test(host) ||
    /^0[0-7]+(\.[0-7]+){0,3}$/.test(host)
  ) {
    return true;
  }

  // Handle dotted hex/octal octets like 0x7f.0.0.1 or 0177.0.0.1
  const parts = host.split('.');
  if (parts.length === 4 && parts.every((p) => /^(0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(p))) {
    const octets = parts.map((p) => Number(p));
    if (octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) return true;
    const [a, b] = octets;
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }

  return false;
}

export function validatePublicUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; error: string } {
  try {
    const parsedUrl = new URL((rawUrl || '').trim());
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      return { ok: false, error: 'Unsupported URL protocol (only http/https allowed)' };
    }
    const port = parsedUrl.port;
    if (port && !['80', '443', '8080', '8443'].includes(port)) {
      return { ok: false, error: 'Blocked non-standard port' };
    }
    if (parsedUrl.username || parsedUrl.password) {
      return { ok: false, error: 'Embedded credentials in URL are not permitted' };
    }
    if (isPrivateOrBlockedHostname(parsedUrl.hostname)) {
      return { ok: false, error: 'Private, loopback, link-local, or internal host blocked' };
    }
    return { ok: true, url: parsedUrl };
  } catch {
    return { ok: false, error: 'Malformed URL' };
  }
}

export async function checkRobotsTxtPolicy(urlObj: URL, abortSignal?: AbortSignal): Promise<{ allowed: boolean; reason?: string }> {
  const origin = urlObj.origin;
  const cached = robotsCache.get(origin);
  const targetPath = urlObj.pathname || '/';

  if (cached && cached.expiresAt > Date.now()) {
    const blockedRule = cached.disallow.find((rule) => rule && targetPath.startsWith(rule));
    return blockedRule ? { allowed: false, reason: `Blocked by robots.txt rule: Disallow ${blockedRule}` } : { allowed: true };
  }

  try {
    const signal =
      abortSignal && typeof AbortSignal.any === 'function'
        ? AbortSignal.any([AbortSignal.timeout(1500), abortSignal])
        : AbortSignal.timeout(1500);
    const res = await fetch(`${origin}/robots.txt`, {
      redirect: 'manual',
      headers: { 'User-Agent': 'INFRA-Agent/1.0 (+https://infra.ai)' },
      signal,
    });
    if (!res.ok) {
      robotsCache.set(origin, { disallow: [], expiresAt: Date.now() + 5 * 60_000 });
      return { allowed: true };
    }
    const text = await res.text();
    const lines = text.split(/\r?\n/);
    let inRelevantSection = false;
    const disallow: string[] = [];

    for (const rawLine of lines) {
      const line = rawLine.split('#')[0].trim();
      if (!line) continue;
      const uaMatch = /^user-agent\s*:\s*(.+)$/i.exec(line);
      if (uaMatch) {
        const ua = uaMatch[1].trim().toLowerCase();
        inRelevantSection = ua === '*' || ua.includes('infra');
        continue;
      }
      if (inRelevantSection) {
        const disMatch = /^disallow\s*:\s*(.*)$/i.exec(line);
        if (disMatch) {
          const rule = disMatch[1].trim();
          if (rule) disallow.push(rule);
        }
      }
    }

    robotsCache.set(origin, { disallow, expiresAt: Date.now() + 10 * 60_000 });
    const blockedRule = disallow.find((rule) => rule === '/' || targetPath.startsWith(rule));
    return blockedRule ? { allowed: false, reason: `Blocked by robots.txt rule: Disallow ${blockedRule}` } : { allowed: true };
  } catch {
    return { allowed: true };
  }
}

/**
 * SSRF-hardened webpage fetcher with manual redirect re-validation and robots.txt compliance.
 */
export async function fetchSafeWebPage(
  targetUrl: string,
  timeoutMs: number = 5000,
  abortSignal?: AbortSignal,
  options?: { respectRobots?: boolean }
): Promise<SafeFetchedWebPage> {
  const initialCheck = validatePublicUrl(targetUrl);
  if (initialCheck.ok === false) {
    return {
      url: targetUrl,
      title: targetUrl,
      description: '',
      content: '',
      ok: false,
      error: initialCheck.error,
    };
  }

  let currentUrl = initialCheck.url;

  try {
    if (options?.respectRobots !== false) {
      const robots = await checkRobotsTxtPolicy(currentUrl, abortSignal);
      if (!robots.allowed) {
        return {
          url: targetUrl,
          title: currentUrl.hostname,
          description: '',
          content: '',
          ok: false,
          robotsAllowed: false,
          error: robots.reason || 'Blocked by robots.txt',
        };
      }
    }

    const combinedSignal =
      abortSignal && typeof AbortSignal.any === 'function'
        ? AbortSignal.any([AbortSignal.timeout(timeoutMs), abortSignal])
        : AbortSignal.timeout(timeoutMs);

    let response: Response | null = null;
    for (let hop = 0; hop < 4; hop++) {
      response = await fetch(currentUrl.toString(), {
        redirect: 'manual',
        headers: { 'User-Agent': 'Mozilla/5.0 (Compatible; INFRA/1.0; +https://infra.ai)' },
        signal: combinedSignal,
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) break;
        const resolved = new URL(location, currentUrl).toString();
        const hopCheck = validatePublicUrl(resolved);
        if (hopCheck.ok === false) {
          return {
            url: targetUrl,
            finalUrl: resolved,
            title: currentUrl.hostname,
            description: '',
            content: '',
            ok: false,
            error: `Blocked redirect target: ${hopCheck.error}`,
          };
        }
        currentUrl = hopCheck.url;
        continue;
      }
      break;
    }

    if (!response) {
      return { url: targetUrl, title: currentUrl.hostname, description: '', content: '', ok: false, error: 'No response' };
    }
    if (!response.ok) {
      return {
        url: targetUrl,
        finalUrl: currentUrl.toString(),
        title: currentUrl.hostname,
        description: '',
        content: '',
        ok: false,
        error: `HTTP ${response.status}`,
      };
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (
      contentType &&
      !contentType.includes('text/') &&
      !contentType.includes('application/json') &&
      !contentType.includes('application/xml') &&
      !contentType.includes('application/xhtml')
    ) {
      return {
        url: targetUrl,
        finalUrl: currentUrl.toString(),
        title: currentUrl.hostname,
        description: '',
        content: '',
        ok: false,
        error: `Unsupported content type (${contentType.split(';')[0]})`,
      };
    }

    const htmlText = await response.text();
    const titleMatch = htmlText.match(/<title[^>]*>([^<]+)<\/title>/i);
    const title = titleMatch ? decodeXml(titleMatch[1]) : currentUrl.hostname;
    const descMatch =
      htmlText.match(/<meta\s+name=["']description["']\s+content=["']([^"']+)["'][^>]*>/i) ||
      htmlText.match(/<meta\s+content=["']([^"']+)["']\s+name=["']description["'][^>]*>/i);
    const description = descMatch ? decodeXml(descMatch[1]) : '';

    const cleanText = sanitizeUntrustedContext(
      htmlText
        .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
        .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
        .replace(/<svg\b[^<]*(?:(?!<\/svg>)<[^<]*)*<\/svg>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    ).slice(0, 4000);

    return {
      url: targetUrl,
      finalUrl: currentUrl.toString(),
      title,
      description,
      content: cleanText,
      ok: true,
      robotsAllowed: true,
    };
  } catch (err: any) {
    return {
      url: targetUrl,
      title: targetUrl,
      description: '',
      content: '',
      ok: false,
      error: err?.message || 'Fetch failed',
    };
  }
}

export async function performLiveWebSearch(
  rawQuery: string,
  count: number = 5
): Promise<{
  provider: 'brave' | 'tavily' | 'bing_rss' | 'duckduckgo' | 'wikipedia' | 'none';
  results: WebSearchResultItem[];
}> {
  const trimmedQuery = (rawQuery || '').trim();
  if (!trimmedQuery) return { provider: 'none', results: [] };

  const braveApiKey = process.env.BRAVE_SEARCH_API_KEY?.trim();
  const tavilyApiKey = process.env.TAVILY_API_KEY?.trim();

  if (braveApiKey) {
    try {
      const braveUrl = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(trimmedQuery)}&count=${Math.min(count, 10)}`;
      const braveRes = await fetch(braveUrl, {
        headers: {
          Accept: 'application/json',
          'Accept-Encoding': 'gzip',
          'X-Subscription-Token': braveApiKey,
        },
        signal: AbortSignal.timeout(6000),
      });
      if (braveRes.ok) {
        const braveData: any = await braveRes.json();
        const results: WebSearchResultItem[] = (braveData.web?.results || []).map((item: any) => ({
          title: item.title || 'Web Result',
          url: item.url,
          snippet: item.description || '',
          publishedDate: item.page_age || '',
          favicon: item.profile?.img || '',
        }));
        if (results.length > 0) return { provider: 'brave', results };
      }
    } catch (err: any) {
      console.warn('[WebResearch] Brave failed:', err?.message || err);
    }
  }

  if (tavilyApiKey) {
    try {
      const tavilyRes = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: tavilyApiKey,
          query: trimmedQuery,
          search_depth: 'basic',
          max_results: Math.min(count, 10),
        }),
        signal: AbortSignal.timeout(6000),
      });
      if (tavilyRes.ok) {
        const tavilyData: any = await tavilyRes.json();
        const results: WebSearchResultItem[] = (tavilyData.results || []).map((item: any) => ({
          title: item.title || 'Web Result',
          url: item.url,
          snippet: item.content || '',
          publishedDate: item.published_date || '',
          favicon: '',
        }));
        if (results.length > 0) return { provider: 'tavily', results };
      }
    } catch (err: any) {
      console.warn('[WebResearch] Tavily failed:', err?.message || err);
    }
  }

  try {
    const bingRssUrl = `https://www.bing.com/search?q=${encodeURIComponent(trimmedQuery)}&format=rss&mkt=en-US&setlang=en&cc=US`;
    const bingRes = await fetch(bingRssUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Accept: 'application/rss+xml, application/xml, text/xml',
      },
      signal: AbortSignal.timeout(4500),
    });
    if (bingRes.ok) {
      const xml = await bingRes.text();
      const itemMatches = xml.matchAll(/<item>([\s\S]*?)<\/item>/g);
      const results: WebSearchResultItem[] = [];
      for (const m of itemMatches) {
        if (results.length >= count) break;
        const block = m[1];
        const titleM = /<title>([\s\S]*?)<\/title>/i.exec(block);
        const linkM = /<link>([\s\S]*?)<\/link>/i.exec(block);
        const descM = /<description>([\s\S]*?)<\/description>/i.exec(block);
        const pubM = /<pubDate>([\s\S]*?)<\/pubDate>/i.exec(block);
        const url = linkM ? decodeXml(linkM[1]) : '';
        const title = titleM ? decodeXml(titleM[1]) : '';
        if (url && /^https?:\/\//i.test(url) && title) {
          results.push({
            title,
            url,
            snippet: descM ? decodeXml(descM[1]) : '',
            publishedDate: pubM ? decodeXml(pubM[1]) : '',
            favicon: '',
          });
        }
      }
      if (results.length > 0) return { provider: 'bing_rss', results };
    }
  } catch (err: any) {
    console.warn('[WebResearch] Bing RSS failed:', err?.message || err);
  }

  try {
    const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(trimmedQuery)}`;
    const ddgRes = await fetch(ddgUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
      signal: AbortSignal.timeout(4000),
    });
    if (ddgRes.status === 200) {
      const html = await ddgRes.text();
      const titles: string[] = [];
      const links: string[] = [];
      const snippets: string[] = [];
      const titleRegex = /<a class="result__a" href="[^"]*">([\s\S]*?)<\/a>/g;
      const linkRegex = /<a class="result__url" href="([^"]+)">/g;
      const snippetRegex = /<a class="result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/g;

      let m: RegExpExecArray | null;
      while ((m = titleRegex.exec(html)) !== null && titles.length < count) {
        titles.push(m[1].replace(/<[^>]+>/g, '').trim());
      }
      while ((m = linkRegex.exec(html)) !== null && links.length < count) {
        let rawUrl = m[1].trim();
        if (rawUrl.includes('uddg=')) {
          const parsed = new URL('https://duckduckgo.com' + rawUrl);
          rawUrl = decodeURIComponent(parsed.searchParams.get('uddg') || rawUrl);
        }
        links.push(rawUrl);
      }
      while ((m = snippetRegex.exec(html)) !== null && snippets.length < count) {
        snippets.push(m[1].replace(/<[^>]+>/g, '').trim());
      }
      const results: WebSearchResultItem[] = titles.map((t, idx) => ({
        title: t || 'Search Result',
        url: links[idx] || `https://duckduckgo.com/?q=${encodeURIComponent(trimmedQuery)}`,
        snippet: snippets[idx] || '',
        publishedDate: '',
        favicon: '',
      }));
      if (results.length > 0) return { provider: 'duckduckgo', results };
    }
  } catch (err: any) {
    console.warn('[WebResearch] DDG failed:', err?.message || err);
  }

  try {
    const wikiUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(trimmedQuery)}&srlimit=${Math.min(count, 8)}&format=json&utf8=1`;
    const wikiRes = await fetch(wikiUrl, {
      headers: { 'User-Agent': 'INFRA-Agent/1.0 (+https://infra.ai)' },
      signal: AbortSignal.timeout(4000),
    });
    if (wikiRes.ok) {
      const wikiData: any = await wikiRes.json();
      const items: any[] = wikiData?.query?.search || [];
      const results: WebSearchResultItem[] = items.map((item) => ({
        title: item.title || 'Wikipedia Article',
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(item.title || '').replace(/ /g, '_'))}`,
        snippet: decodeXml(String(item.snippet || '')),
        publishedDate: item.timestamp || '',
        favicon: '',
      }));
      if (results.length > 0) return { provider: 'wikipedia', results };
    }
  } catch (err: any) {
    console.warn('[WebResearch] Wikipedia failed:', err?.message || err);
  }

  return { provider: 'none', results: [] };
}

export async function compareWebSources(
  query: string,
  options?: { maxResults?: number; fetchPages?: number; abortSignal?: AbortSignal }
): Promise<{
  provider: string;
  results: WebSearchResultItem[];
  pages: SafeFetchedWebPage[];
}> {
  const maxResults = Math.min(8, Math.max(2, options?.maxResults || 5));
  const searchOutcome = await performLiveWebSearch(query, maxResults);
  if (searchOutcome.results.length === 0) {
    return { provider: searchOutcome.provider, results: [], pages: [] };
  }
  const fetchCount = Math.min(3, Math.max(1, options?.fetchPages || 2));
  const targetUrls = searchOutcome.results.slice(0, fetchCount).map((r) => r.url);
  const pages = await Promise.all(
    targetUrls.map((u) => fetchSafeWebPage(u, 3200, options?.abortSignal, { respectRobots: true }))
  );
  return {
    provider: searchOutcome.provider,
    results: searchOutcome.results,
    pages: pages.filter((p) => p.ok && p.content),
  };
}

import { performLiveWebSearch, validatePublicUrl } from './webResearch';

export interface YouTubeResearchResult {
  ok: boolean;
  source: 'youtube_data_api' | 'public_oembed' | 'public_metadata' | 'unavailable';
  query?: string;
  videoId?: string;
  channelHandle?: string;
  title?: string;
  author?: string;
  description?: string;
  publishedAt?: string;
  statistics?: { viewCount?: string; likeCount?: string; subscriberCount?: string; videoCount?: string };
  transcriptExcerpt?: string;
  transcriptAvailable: boolean;
  watchedPixelsNotice: string;
  items?: Array<{ title: string; url: string; channelTitle?: string; publishedAt?: string; description?: string }>;
  error?: string;
}

export interface InstagramLookupResult {
  ok: boolean;
  source: 'meta_graph_api' | 'public_search_discovery' | 'unconfigured';
  handle?: string;
  username?: string;
  name?: string;
  biography?: string;
  followersCount?: number;
  followsCount?: number;
  mediaCount?: number;
  recentMedia?: Array<{ id: string; caption?: string; mediaType?: string; permalink?: string; timestamp?: string }>;
  publicSnippets?: Array<{ title: string; url: string; snippet: string }>;
  notice: string;
  error?: string;
}

export function extractYouTubeIdentifiers(input: string): {
  videoId?: string;
  channelHandle?: string;
  channelId?: string;
} {
  const text = input || '';
  const watchMatch = /(?:youtube\.com\/watch\?(?:[^&\s]*&)*v=|youtu\.be\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/i.exec(text);
  const handleMatch = /(?:youtube\.com\/|youtube\s+)(@[a-zA-Z0-9._-]{2,40})/i.exec(text) || /(@[a-zA-Z0-9._-]{2,40})/i.exec(text);
  const channelIdMatch = /youtube\.com\/channel\/(UC[a-zA-Z0-9_-]{20,24})/i.exec(text);

  return {
    videoId: watchMatch?.[1],
    channelHandle: handleMatch?.[1],
    channelId: channelIdMatch?.[1],
  };
}

function decodeHtmlEntities(str: string): string {
  return (str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

async function fetchPublicYouTubeTranscript(videoId: string): Promise<string | null> {
  try {
    const pageRes = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(4500),
    });
    if (!pageRes.ok) return null;
    const html = await pageRes.text();
    const captionsMatch = /"captionTracks"\s*:\s*(\[[\s\S]*?\])\s*,\s*"audioTracks"/.exec(html) ||
      /"captionTracks"\s*:\s*(\[[\s\S]*?\])\s*\}/.exec(html);
    if (!captionsMatch) return null;

    const tracks: any[] = JSON.parse(captionsMatch[1]);
    if (!Array.isArray(tracks) || tracks.length === 0) return null;

    const preferred =
      tracks.find((t) => typeof t?.languageCode === 'string' && t.languageCode.startsWith('en') && t.baseUrl) ||
      tracks.find((t) => t?.baseUrl);
    if (!preferred?.baseUrl || typeof preferred.baseUrl !== 'string') return null;

    const urlCheck = validatePublicUrl(preferred.baseUrl);
    if (urlCheck.ok === false) return null;
    const capHost = urlCheck.url.hostname.toLowerCase();
    if (!(capHost === 'youtube.com' || capHost.endsWith('.youtube.com') || capHost.endsWith('.googlevideo.com'))) {
      return null;
    }

    const capRes = await fetch(urlCheck.url.toString(), { signal: AbortSignal.timeout(4000) });
    if (!capRes.ok) return null;
    const xml = await capRes.text();
    const lines = Array.from(xml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g))
      .map((m) => decodeHtmlEntities(m[1]).replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    if (lines.length === 0) return null;
    return lines.join(' ').slice(0, 4500);
  } catch {
    return null;
  }
}

export async function researchYouTube(params: {
  query?: string;
  urlOrHandle?: string;
  includeTranscript?: boolean;
}): Promise<YouTubeResearchResult> {
  const combined = `${params.urlOrHandle || ''} ${params.query || ''}`.trim();
  const ids = extractYouTubeIdentifiers(combined);
  const apiKey = process.env.YOUTUBE_API_KEY?.trim();

  // 1. Official YouTube Data API v3 when YOUTUBE_API_KEY is present
  if (apiKey && !/^(your_|placeholder|changeme)/i.test(apiKey)) {
    try {
      if (ids.videoId) {
        const apiUrl = `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,contentDetails&id=${encodeURIComponent(ids.videoId)}&key=${encodeURIComponent(apiKey)}`;
        const res = await fetch(apiUrl, { signal: AbortSignal.timeout(5000) });
        if (res.ok) {
          const data: any = await res.json();
          const v = data?.items?.[0];
          if (v) {
            const transcript = params.includeTranscript !== false ? await fetchPublicYouTubeTranscript(ids.videoId) : null;
            return {
              ok: true,
              source: 'youtube_data_api',
              videoId: ids.videoId,
              title: v.snippet?.title,
              author: v.snippet?.channelTitle,
              description: String(v.snippet?.description || '').slice(0, 1800),
              publishedAt: v.snippet?.publishedAt,
              statistics: {
                viewCount: v.statistics?.viewCount,
                likeCount: v.statistics?.likeCount,
              },
              transcriptExcerpt: transcript || undefined,
              transcriptAvailable: Boolean(transcript),
              watchedPixelsNotice: transcript
                ? 'Analysis is based on fetched YouTube API metadata and public caption transcript (not pixel video playback).'
                : 'Analysis is based on fetched YouTube API metadata only; captions/transcript were unavailable and video frames were not watched.',
            };
          }
        }
      }

      if (ids.channelHandle || ids.channelId) {
        const param = ids.channelHandle
          ? `forHandle=${encodeURIComponent(ids.channelHandle.replace(/^@/, ''))}`
          : `id=${encodeURIComponent(ids.channelId!)}`;
        const res = await fetch(
          `https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&${param}&key=${encodeURIComponent(apiKey)}`,
          { signal: AbortSignal.timeout(5000) }
        );
        if (res.ok) {
          const data: any = await res.json();
          const c = data?.items?.[0];
          if (c) {
            return {
              ok: true,
              source: 'youtube_data_api',
              channelHandle: ids.channelHandle || c.snippet?.customUrl,
              title: c.snippet?.title,
              description: String(c.snippet?.description || '').slice(0, 1200),
              publishedAt: c.snippet?.publishedAt,
              statistics: {
                subscriberCount: c.statistics?.subscriberCount,
                viewCount: c.statistics?.viewCount,
                videoCount: c.statistics?.videoCount,
              },
              transcriptAvailable: false,
              watchedPixelsNotice: 'Retrieved real channel metadata via YouTube Data API v3.',
            };
          }
        }
      }

      const searchTerm = (params.query || params.urlOrHandle || '').trim();
      if (searchTerm) {
        const sUrl = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video,channel&maxResults=5&q=${encodeURIComponent(searchTerm)}&key=${encodeURIComponent(apiKey)}`;
        const res = await fetch(sUrl, { signal: AbortSignal.timeout(5000) });
        if (res.ok) {
          const data: any = await res.json();
          const items = (data?.items || []).map((it: any) => ({
            title: it.snippet?.title || 'YouTube Result',
            url: it.id?.videoId
              ? `https://www.youtube.com/watch?v=${it.id.videoId}`
              : `https://www.youtube.com/channel/${it.id?.channelId || ''}`,
            channelTitle: it.snippet?.channelTitle,
            publishedAt: it.snippet?.publishedAt,
            description: it.snippet?.description,
          }));
          if (items.length > 0) {
            return {
              ok: true,
              source: 'youtube_data_api',
              query: searchTerm,
              items,
              transcriptAvailable: false,
              watchedPixelsNotice: 'Search results retrieved via YouTube Data API v3 (metadata only; video frames were not watched).',
            };
          }
        }
      }
    } catch (err: any) {
      console.warn('[YouTubeIntegration] Data API lookup error:', err?.message || err);
    }
  }

  // 2. Public fallback: oEmbed + public transcript check when a video URL is supplied
  if (ids.videoId) {
    const watchUrl = `https://www.youtube.com/watch?v=${ids.videoId}`;
    try {
      const [oembedRes, transcript] = await Promise.all([
        fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`, {
          signal: AbortSignal.timeout(4000),
        }).catch(() => null),
        params.includeTranscript !== false ? fetchPublicYouTubeTranscript(ids.videoId) : Promise.resolve(null),
      ]);
      if (oembedRes && oembedRes.ok) {
        const meta: any = await oembedRes.json();
        return {
          ok: true,
          source: 'public_oembed',
          videoId: ids.videoId,
          title: meta.title,
          author: meta.author_name,
          transcriptExcerpt: transcript || undefined,
          transcriptAvailable: Boolean(transcript),
          watchedPixelsNotice: transcript
            ? 'Retrieved public YouTube oEmbed metadata and accessible captions transcript (video frames were not watched).'
            : 'Retrieved public YouTube oEmbed metadata only; transcript/captions were inaccessible and video frames were not watched.',
        };
      }
    } catch {}
  }

  // 3. Public web discovery fallback for queries or @handles when YOUTUBE_API_KEY is unset
  const fallbackSearch = await performLiveWebSearch(`site:youtube.com ${combined}`, 5);
  if (fallbackSearch.results.length > 0) {
    return {
      ok: true,
      source: 'public_metadata',
      query: combined,
      channelHandle: ids.channelHandle,
      items: fallbackSearch.results.map((r) => ({
        title: r.title,
        url: r.url,
        description: r.snippet,
      })),
      transcriptAvailable: false,
      watchedPixelsNotice:
        'YOUTUBE_API_KEY is not configured; retrieved publicly indexed YouTube web metadata only (no direct video playback or private statistics).',
    };
  }

  return {
    ok: false,
    source: 'unavailable',
    query: combined,
    transcriptAvailable: false,
    watchedPixelsNotice: 'Unable to retrieve video/channel metadata.',
    error: apiKey
      ? 'YouTube lookup did not return matching public records.'
      : 'YOUTUBE_API_KEY is not configured and no public metadata was retrieved for this request.',
  };
}

export async function lookupInstagram(params: {
  handleOrUrl: string;
  userAccessToken?: string;
}): Promise<InstagramLookupResult> {
  const raw = (params.handleOrUrl || '').trim();
  const handleMatch = /(?:instagram\.com\/|^@?)([a-zA-Z0-9._]{2,35})/i.exec(raw);
  const handle = handleMatch?.[1]?.replace(/\/$/, '') || raw.replace(/^@/, '');

  const token = (params.userAccessToken || process.env.INSTAGRAM_ACCESS_TOKEN || '').trim();
  const businessUserId = (process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID || '').trim();

  // 1. Authorized Meta / Instagram Graph API path
  if (token && !/^(your_|placeholder|changeme)/i.test(token)) {
    try {
      // Business discovery if businessUserId + target handle is set
      if (businessUserId && handle) {
        const fields = `business_discovery.username(${encodeURIComponent(handle)}){username,name,biography,followers_count,follows_count,media_count,media.limit(5){id,caption,media_type,permalink,timestamp}}`;
        const graphRes = await fetch(
          `https://graph.facebook.com/v19.0/${encodeURIComponent(businessUserId)}?fields=${fields}&access_token=${encodeURIComponent(token)}`,
          { signal: AbortSignal.timeout(5500) }
        );
        if (graphRes.ok) {
          const data: any = await graphRes.json();
          const bd = data?.business_discovery;
          if (bd) {
            return {
              ok: true,
              source: 'meta_graph_api',
              handle,
              username: bd.username,
              name: bd.name,
              biography: bd.biography,
              followersCount: bd.followers_count,
              followsCount: bd.follows_count,
              mediaCount: bd.media_count,
              recentMedia: (bd.media?.data || []).map((m: any) => ({
                id: m.id,
                caption: m.caption,
                mediaType: m.media_type,
                permalink: m.permalink,
                timestamp: m.timestamp,
              })),
              notice: 'Retrieved authorized Instagram Business Discovery data via Meta Graph API.',
            };
          }
        }
      }

      // Basic / Graph /me authorized profile check
      const meRes = await fetch(
        `https://graph.instagram.com/me?fields=id,username,account_type,media_count&access_token=${encodeURIComponent(token)}`,
        { signal: AbortSignal.timeout(5000) }
      );
      if (meRes.ok) {
        const me: any = await meRes.json();
        return {
          ok: true,
          source: 'meta_graph_api',
          handle: me.username || handle,
          username: me.username,
          mediaCount: me.media_count,
          notice: 'Retrieved authorized Instagram account summary via Instagram Graph API.',
        };
      }
    } catch (err: any) {
      console.warn('[InstagramIntegration] Graph API request failed:', err?.message || err);
    }
  }

  // 2. Publicly indexed web snippets only (strictly never scraping private or login-gated Instagram pages)
  if (handle) {
    const publicHits = await performLiveWebSearch(`site:instagram.com/${handle}`, 4);
    if (publicHits.results.length > 0) {
      return {
        ok: true,
        source: 'public_search_discovery',
        handle,
        publicSnippets: publicHits.results.map((r) => ({
          title: r.title,
          url: r.url,
          snippet: r.snippet,
        })),
        notice:
          'INSTAGRAM_ACCESS_TOKEN is not configured; returning only publicly search-indexed snippets. Private profiles, login-gated posts, and real-time account analytics cannot be accessed without Meta Graph API credentials.',
      };
    }
  }

  return {
    ok: false,
    source: 'unconfigured',
    handle,
    notice:
      'Direct Instagram account lookup requires INSTAGRAM_ACCESS_TOKEN (Meta Graph API) and user/business authorization. Private or login-walled accounts cannot be bypassed.',
    error: 'Instagram API access is not configured (INSTAGRAM_ACCESS_TOKEN is unset).',
  };
}

import { Type, FunctionDeclaration } from '@google/genai';
import {
  listWorkspaceFiles,
  readWorkspaceFile,
  runSandboxedJavaScript,
  searchWorkspace,
} from './executionEngine';
import { analyzeAgentIntent, evaluateDeterministicMath, processDocumentAttachments, selectRelevantDocChunks } from './agentOrchestrator';
import { compareWebSources, fetchSafeWebPage, performLiveWebSearch } from './webResearch';
import { lookupInstagram, researchYouTube } from './socialIntegrations';
import { listLibraryDocuments, searchUserLibrary } from './libraryService';
import {
  GodotGenre,
  inspectGodotWorkspaceProject,
  repairGodotSceneReferences,
  scaffoldGodotProjectToWorkspace,
  updateGodotProjectConfig,
  validateGodotWorkspaceProject,
} from './engines/godotEngine';
import {
  BlenderTaskMode,
  executeBlenderTask,
  inspectBlenderProject,
} from './engines/blenderEngine';
import { inspectGitHubRepository } from './engines/gitHubApiEngine';

export type InfraPluginId =
  | 'web_research'
  | 'youtube_research'
  | 'instagram_lookup'
  | 'url_reader'
  | 'file_reader'
  | 'vision_analyzer'
  | 'calculator'
  | 'code_assistant'
  | 'safe_code_runner'
  | 'translation'
  | 'weather'
  | 'news_research'
  | 'memory_retrieval'
  | 'conversation_search'
  | 'document_summarizer'
  | 'workspace_read_file'
  | 'workspace_search'
  | 'godot_generate_project'
  | 'godot_validate'
  | 'godot_inspect_project'
  | 'godot_update_config'
  | 'godot_repair_scene'
  | 'blender_execute_task'
  | 'blender_inspect_project'
  | 'github_inspect_repo';

export interface InfraPluginPermissions {
  webGrounding?: boolean;
  librarySearch?: boolean;
  codeSandbox?: boolean;
  documentVision?: boolean;
  minecraftEngine?: boolean;
  memoryEnabled?: boolean;
  weatherNews?: boolean;
  socialLookup?: boolean;
}

export interface InfraPluginDefinition {
  id: InfraPluginId;
  name: string;
  version: string;
  description: string;
  category: 'search' | 'tools' | 'devtools' | 'media' | 'repository';
  permissionsRequired: string[];
  settingsKey?: keyof InfraPluginPermissions;
  timeoutMs: number;
}

export interface PluginExecutionContext {
  uid: string;
  permissions: InfraPluginPermissions;
  memories?: Array<{ id?: string; memory: string; category?: string }>;
  attachments?: any[];
  crossChatSearchFn?: (query: string) => Array<{ chatId: string; chatTitle: string; role: string; content: string }>;
  abortSignal?: AbortSignal;
}

export interface PluginExecutionResult {
  pluginId: InfraPluginId;
  ok: boolean;
  data?: any;
  summaryText: string;
  sources?: Array<{ title: string; url: string }>;
  error?: string;
  durationMs: number;
}

export const INFRA_PLUGIN_REGISTRY: InfraPluginDefinition[] = [
  {
    id: 'web_research',
    name: 'Web Research & Comparison',
    version: '2.0.0',
    description: 'Live web search across multiple sources with robots.txt check and source citations.',
    category: 'search',
    permissionsRequired: ['NETWORK_ACCESS'],
    settingsKey: 'webGrounding',
    timeoutMs: 8000,
  },
  {
    id: 'youtube_research',
    name: 'YouTube Metadata & Transcript',
    version: '1.2.0',
    description: 'Searches YouTube videos/channels and extracts public metadata or accessible caption transcripts.',
    category: 'media',
    permissionsRequired: ['NETWORK_ACCESS'],
    settingsKey: 'webGrounding',
    timeoutMs: 7000,
  },
  {
    id: 'instagram_lookup',
    name: 'Instagram Public & Graph Lookup',
    version: '1.1.0',
    description: 'Retrieves authorized Instagram Graph API profiles or public web snippets.',
    category: 'media',
    permissionsRequired: ['NETWORK_ACCESS', 'EXTERNAL_API_ACCESS'],
    settingsKey: 'webGrounding',
    timeoutMs: 7000,
  },
  {
    id: 'url_reader',
    name: 'SSRF-Safe URL Reader',
    version: '2.0.0',
    description: 'Fetches and cleans public HTTP/HTTPS pages with redirect IP validation and robots.txt check.',
    category: 'search',
    permissionsRequired: ['NETWORK_ACCESS'],
    settingsKey: 'webGrounding',
    timeoutMs: 7000,
  },
  {
    id: 'file_reader',
    name: 'Private File & Library Reader',
    version: '1.5.0',
    description: 'Reads user-uploaded PDFs/CSVs/JSON/text or searches UID-isolated private document library.',
    category: 'tools',
    permissionsRequired: ['READ_FILES'],
    settingsKey: 'librarySearch',
    timeoutMs: 5000,
  },
  {
    id: 'vision_analyzer',
    name: 'Multimodal Image Context Checker',
    version: '1.3.0',
    description: 'Validates attached images and prepares visual inspection metadata for multimodal models.',
    category: 'media',
    permissionsRequired: ['READ_FILES'],
    settingsKey: 'documentVision',
    timeoutMs: 4000,
  },
  {
    id: 'calculator',
    name: 'Deterministic Calculator & Unit Converter',
    version: '2.0.0',
    description: 'Exact arithmetic, scientific math, percentages, and standard unit conversions.',
    category: 'tools',
    permissionsRequired: [],
    timeoutMs: 2000,
  },
  {
    id: 'code_assistant',
    name: 'Code Structure & Complexity Inspector',
    version: '1.2.0',
    description: 'Inspects code snippets for syntax balance, imports, and complexity hints.',
    category: 'devtools',
    permissionsRequired: [],
    settingsKey: 'codeSandbox',
    timeoutMs: 3000,
  },
  {
    id: 'safe_code_runner',
    name: 'Isolated JavaScript Sandbox',
    version: '1.5.0',
    description: 'Runs short pure JavaScript snippets in a locked VM context without filesystem/network access.',
    category: 'devtools',
    permissionsRequired: ['EXECUTE_COMMANDS'],
    settingsKey: 'codeSandbox',
    timeoutMs: 3500,
  },
  {
    id: 'translation',
    name: 'Multilingual Language Detector',
    version: '1.4.0',
    description: 'Detects English, Hindi, Hinglish, and Gujarati scripts and prepares translation normalization.',
    category: 'tools',
    permissionsRequired: [],
    timeoutMs: 2000,
  },
  {
    id: 'weather',
    name: 'Live Weather Forecast',
    version: '1.3.0',
    description: 'Real-time geocoding & weather lookup via Open-Meteo or OpenWeatherMap (never fabricated).',
    category: 'search',
    permissionsRequired: ['NETWORK_ACCESS'],
    settingsKey: 'webGrounding',
    timeoutMs: 7000,
  },
  {
    id: 'news_research',
    name: 'Live News Headlines Research',
    version: '1.3.0',
    description: 'Retrieves real headlines via NewsAPI, Bing News RSS, or web search with links and dates.',
    category: 'search',
    permissionsRequired: ['NETWORK_ACCESS'],
    settingsKey: 'webGrounding',
    timeoutMs: 7500,
  },
  {
    id: 'memory_retrieval',
    name: 'Long-Term User Memory Lookup',
    version: '1.4.0',
    description: 'Searches the user-specific persistent long-term memory records relevant to the current prompt.',
    category: 'tools',
    permissionsRequired: ['DATABASE_ACCESS'],
    settingsKey: 'memoryEnabled',
    timeoutMs: 2500,
  },
  {
    id: 'conversation_search',
    name: 'Cross-Chat Conversation Search',
    version: '1.4.0',
    description: 'Searches indexed messages across the signed-in user’s own conversation history.',
    category: 'tools',
    permissionsRequired: ['DATABASE_ACCESS'],
    timeoutMs: 3000,
  },
  {
    id: 'document_summarizer',
    name: 'Document & PDF Key-Section Extractor',
    version: '1.5.0',
    description: 'Extracts structured statistics and high-relevance chunks from uploaded documents or PDFs.',
    category: 'tools',
    permissionsRequired: ['READ_FILES'],
    settingsKey: 'documentVision',
    timeoutMs: 5000,
  },
];

export const INFRA_ENGINEERING_TOOL_REGISTRY: InfraPluginDefinition[] = [
  {
    id: 'workspace_read_file',
    name: 'Workspace File Reader',
    version: '1.0.0',
    description: 'Reads source files inside the user’s isolated project workspace.',
    category: 'devtools',
    permissionsRequired: ['READ_FILES'],
    settingsKey: 'codeSandbox',
    timeoutMs: 3000,
  },
  {
    id: 'workspace_search',
    name: 'Workspace Code Search',
    version: '1.0.0',
    description: 'Searches across files in the user’s isolated project workspace.',
    category: 'devtools',
    permissionsRequired: ['READ_FILES'],
    settingsKey: 'codeSandbox',
    timeoutMs: 4000,
  },
  {
    id: 'godot_generate_project',
    name: 'Godot 4 Project Generator',
    version: '1.0.0',
    description: 'Scaffolds a complete Godot 4.3+ project (.godot, .tscn scenes, typed .gd scripts, mobile HUD, Android export preset).',
    category: 'devtools',
    permissionsRequired: ['WRITE_FILES'],
    settingsKey: 'codeSandbox',
    timeoutMs: 6000,
  },
  {
    id: 'godot_validate',
    name: 'Godot 4 Project Validator',
    version: '1.0.0',
    description: 'Validates Godot 4 project.godot, .tscn resource links, GDScript 4 syntax, and runs native Godot check if installed.',
    category: 'devtools',
    permissionsRequired: ['READ_FILES'],
    settingsKey: 'codeSandbox',
    timeoutMs: 8000,
  },
  {
    id: 'godot_inspect_project',
    name: 'Godot 4 Project Inspector',
    version: '1.0.0',
    description: 'Inspects Godot 4 project.godot, scenes (.tscn), GDScript files, shaders, assets, autoloads, input actions, Android export presets, and broken res:// references.',
    category: 'devtools',
    permissionsRequired: ['READ_FILES'],
    settingsKey: 'codeSandbox',
    timeoutMs: 6000,
  },
  {
    id: 'godot_update_config',
    name: 'Godot 4 Config Updater',
    version: '1.0.0',
    description: 'Incrementally updates project.godot settings, autoloads, input actions, and Android export_presets.cfg while preserving unrelated config.',
    category: 'devtools',
    permissionsRequired: ['WRITE_FILES'],
    settingsKey: 'codeSandbox',
    timeoutMs: 6000,
  },
  {
    id: 'godot_repair_scene',
    name: 'Godot 4 Scene Reference Repairer',
    version: '1.0.0',
    description: 'Scans .tscn, .tres, and .gd files to detect and repair broken res:// paths using workspace file matching.',
    category: 'devtools',
    permissionsRequired: ['WRITE_FILES'],
    settingsKey: 'codeSandbox',
    timeoutMs: 6000,
  },
  {
    id: 'blender_execute_task',
    name: 'Blender 3D Workspace Worker',
    version: '1.0.0',
    description: 'Generates and runs sandboxed bpy Python scripts through a real Blender binary to produce .blend and GLB/GLTF assets.',
    category: 'devtools',
    permissionsRequired: ['WRITE_FILES', 'TERMINAL_ACCESS'],
    settingsKey: 'codeSandbox',
    timeoutMs: 62000,
  },
  {
    id: 'blender_inspect_project',
    name: 'Blender & GLTF/GLB Inspector',
    version: '1.0.0',
    description: 'Inspects .glb, .gltf, and .blend scene hierarchies, objects, materials, cameras, lights, and animations.',
    category: 'devtools',
    permissionsRequired: ['READ_FILES'],
    settingsKey: 'codeSandbox',
    timeoutMs: 30000,
  },
  {
    id: 'github_inspect_repo',
    name: 'GitHub Repository Inspector',
    version: '1.0.0',
    description: 'Inspects live GitHub repositories, languages, frameworks, and tree structure via GitHub REST API.',
    category: 'repository',
    permissionsRequired: ['NETWORK_ACCESS'],
    settingsKey: 'webGrounding',
    timeoutMs: 8000,
  },
];

const ALL_PLUGINS_AND_TOOLS: InfraPluginDefinition[] = [
  ...INFRA_PLUGIN_REGISTRY,
  ...INFRA_ENGINEERING_TOOL_REGISTRY,
];

// Legacy alias support for existing settings & UI toggle keys
const LEGACY_ID_MAP: Record<string, InfraPluginId> = {
  'web-grounding': 'web_research',
  'code-sandbox': 'safe_code_runner',
  'repo-inspector': 'code_assistant',
  'minecraft-engine': 'code_assistant',
};

export function resolvePluginId(rawId: string): InfraPluginId | null {
  const clean = (rawId || '').trim();
  if (clean in LEGACY_ID_MAP) return LEGACY_ID_MAP[clean];
  const found = ALL_PLUGINS_AND_TOOLS.find((p) => p.id === clean);
  return found ? found.id : null;
}

export function isPluginPermitted(pluginId: InfraPluginId, perms: InfraPluginPermissions): boolean {
  const def = ALL_PLUGINS_AND_TOOLS.find((p) => p.id === pluginId);
  if (!def || !def.settingsKey) return true;
  return perms[def.settingsKey] !== false;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
  ]);
}

async function executeWeatherLookup(location: string): Promise<{ ok: boolean; data?: any; summaryText: string; sources?: Array<{ title: string; url: string }> }> {
  const cleanLoc = (location || '').trim();
  if (!cleanLoc || cleanLoc.length < 2) {
    return { ok: false, summaryText: 'Weather lookup requires a valid city or location name.' };
  }

  const owmKey = process.env.OPENWEATHER_API_KEY?.trim();
  if (owmKey && !/^(your_|placeholder|changeme)/i.test(owmKey)) {
    try {
      const res = await fetch(
        `https://api.openweathermap.org/data/2.5/weather?q=${encodeURIComponent(cleanLoc)}&units=metric&appid=${encodeURIComponent(owmKey)}`,
        { signal: AbortSignal.timeout(4500) }
      );
      if (res.ok) {
        const d: any = await res.json();
        const summary = `Weather in ${d.name}, ${d.sys?.country || ''}: ${d.main?.temp}°C (feels like ${d.main?.feels_like}°C), ${d.weather?.[0]?.description || 'clear'}, humidity ${d.main?.humidity}%, wind ${d.wind?.speed} m/s.`;
        return {
          ok: true,
          data: d,
          summaryText: summary,
          sources: [{ title: `OpenWeatherMap: ${d.name}`, url: 'https://openweathermap.org/' }],
        };
      }
    } catch {}
  }

  // Real free Open-Meteo Geocoding + Forecast API (no API key needed)
  try {
    const geoRes = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cleanLoc)}&count=1&language=en&format=json`,
      { signal: AbortSignal.timeout(4500) }
    );
    if (!geoRes.ok) {
      return { ok: false, summaryText: `Weather geocoding API returned HTTP ${geoRes.status}.` };
    }
    const geo: any = await geoRes.json();
    const place = geo?.results?.[0];
    if (!place) {
      return { ok: false, summaryText: `No geographic match found for "${cleanLoc}".` };
    }
    const fcRes = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=2`,
      { signal: AbortSignal.timeout(4500) }
    );
    if (!fcRes.ok) {
      return { ok: false, summaryText: `Weather forecast API returned HTTP ${fcRes.status}.` };
    }
    const fc: any = await fcRes.json();
    const cur = fc.current || {};
    const daily = fc.daily || {};
    const summary = `Real-time weather for ${place.name}, ${place.country}: ${cur.temperature_2m}°C (feels like ${cur.apparent_temperature}°C), humidity ${cur.relative_humidity_2m}%, wind ${cur.wind_speed_10m} km/h. Today range: ${daily.temperature_2m_min?.[0]}°C to ${daily.temperature_2m_max?.[0]}°C.`;
    return {
      ok: true,
      data: { place, current: cur, daily },
      summaryText: summary,
      sources: [{ title: `Open-Meteo Forecast (${place.name})`, url: 'https://open-meteo.com/' }],
    };
  } catch (err: any) {
    return { ok: false, summaryText: `Live weather service unavailable: ${err?.message || 'network error'}` };
  }
}

async function executeNewsLookup(topic: string): Promise<{ ok: boolean; data?: any; summaryText: string; sources?: Array<{ title: string; url: string }> }> {
  const cleanTopic = (topic || 'latest top news').trim();
  const newsApiKey = process.env.NEWS_API_KEY?.trim();

  if (newsApiKey && !/^(your_|placeholder|changeme)/i.test(newsApiKey)) {
    try {
      const res = await fetch(
        `https://newsapi.org/v2/everything?q=${encodeURIComponent(cleanTopic)}&sortBy=publishedAt&pageSize=5&language=en`,
        {
          headers: { 'X-Api-Key': newsApiKey },
          signal: AbortSignal.timeout(5000),
        }
      );
      if (res.ok) {
        const data: any = await res.json();
        const articles: any[] = data?.articles || [];
        if (articles.length > 0) {
          return {
            ok: true,
            data: articles,
            summaryText: articles
              .map((a, i) => `${i + 1}. **${a.title}** (${a.source?.name || 'News'}, ${a.publishedAt || ''})\n${a.description || ''}\nURL: ${a.url}`)
              .join('\n\n'),
            sources: articles.map((a) => ({ title: a.title || 'News', url: a.url })),
          };
        }
      }
    } catch {}
  }

  // Fallback to Bing News RSS / Web Research
  try {
    const rssRes = await fetch(
      `https://www.bing.com/news/search?q=${encodeURIComponent(cleanTopic)}&format=rss`,
      {
        headers: { 'User-Agent': 'Mozilla/5.0 (INFRA News Agent/1.0)' },
        signal: AbortSignal.timeout(4500),
      }
    );
    if (rssRes.ok) {
      const xml = await rssRes.text();
      const items: Array<{ title: string; url: string; pubDate: string; desc: string }> = [];
      for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
        if (items.length >= 5) break;
        const b = m[1];
        const title = (/<title>([\s\S]*?)<\/title>/i.exec(b)?.[1] || '').replace(/<!\[CDATA\[|\]\]>|<[^>]+>/g, '').trim();
        const url = (/<link>([\s\S]*?)<\/link>/i.exec(b)?.[1] || '').replace(/<!\[CDATA\[|\]\]>/g, '').trim();
        const desc = (/<description>([\s\S]*?)<\/description>/i.exec(b)?.[1] || '').replace(/<!\[CDATA\[|\]\]>|<[^>]+>/g, '').trim();
        const pubDate = (/<pubDate>([\s\S]*?)<\/pubDate>/i.exec(b)?.[1] || '').trim();
        if (title && /^https?:\/\//i.test(url)) items.push({ title, url, pubDate, desc });
      }
      if (items.length > 0) {
        return {
          ok: true,
          data: items,
          summaryText: items.map((it, i) => `${i + 1}. **${it.title}** (${it.pubDate})\n${it.desc}\nURL: ${it.url}`).join('\n\n'),
          sources: items.map((it) => ({ title: it.title, url: it.url })),
        };
      }
    }
  } catch {}

  const searchRes = await performLiveWebSearch(`${cleanTopic} latest news`, 5);
  if (searchRes.results.length > 0) {
    return {
      ok: true,
      data: searchRes.results,
      summaryText: searchRes.results.map((r, i) => `${i + 1}. **${r.title}** (${r.url})\n${r.snippet}`).join('\n\n'),
      sources: searchRes.results.map((r) => ({ title: r.title, url: r.url })),
    };
  }

  return { ok: false, summaryText: 'Live news feeds could not be reached for this query.' };
}

export async function executeInfraPlugin(
  rawPluginId: string,
  rawArgs: Record<string, any> = {},
  ctx: PluginExecutionContext
): Promise<PluginExecutionResult> {
  const start = Date.now();
  const pluginId = resolvePluginId(rawPluginId);
  if (!pluginId) {
    return {
      pluginId: (rawPluginId as InfraPluginId) || 'web_research',
      ok: false,
      summaryText: `Unknown plugin "${rawPluginId}".`,
      error: 'UNKNOWN_PLUGIN',
      durationMs: Date.now() - start,
    };
  }

  if (!isPluginPermitted(pluginId, ctx.permissions)) {
    return {
      pluginId,
      ok: false,
      summaryText: `Plugin "${pluginId}" is disabled by user settings.`,
      error: 'PLUGIN_DISABLED',
      durationMs: Date.now() - start,
    };
  }

  const def = ALL_PLUGINS_AND_TOOLS.find((p) => p.id === pluginId)!;

  try {
    const outcome = await withTimeout<Omit<PluginExecutionResult, 'pluginId' | 'durationMs'>>(
      (async () => {
        switch (pluginId) {
          case 'web_research': {
            const query = typeof rawArgs.query === 'string' ? rawArgs.query.trim() : '';
            if (!query) return { ok: false, summaryText: 'web_research requires a non-empty "query".', error: 'INVALID_ARGS' };
            const cmp = await compareWebSources(query, { maxResults: 5, fetchPages: 2, abortSignal: ctx.abortSignal });
            if (cmp.results.length === 0) {
              return { ok: false, summaryText: `No live web results retrieved for "${query}".` };
            }
            const snippets = cmp.results.map((r, i) => `${i + 1}. **${r.title}** (${r.url})\n${r.snippet}`).join('\n\n');
            const excerpts = cmp.pages.length > 0
              ? `\n\n[VERIFIED PAGE EXCERPTS]\n${cmp.pages.map((p) => `- **${p.title}** (${p.finalUrl || p.url}): ${p.content.slice(0, 1200)}`).join('\n\n')}`
              : '';
            return {
              ok: true,
              data: { provider: cmp.provider, results: cmp.results, pages: cmp.pages },
              summaryText: `${snippets}${excerpts}`,
              sources: cmp.results.map((r) => ({ title: r.title, url: r.url })),
            };
          }

          case 'youtube_research': {
            const query = typeof rawArgs.query === 'string' ? rawArgs.query : '';
            const urlOrHandle = typeof rawArgs.urlOrHandle === 'string' ? rawArgs.urlOrHandle : (typeof rawArgs.url === 'string' ? rawArgs.url : '');
            if (!query && !urlOrHandle) return { ok: false, summaryText: 'youtube_research requires "query" or "urlOrHandle".', error: 'INVALID_ARGS' };
            const yt = await researchYouTube({ query, urlOrHandle, includeTranscript: true });
            if (!yt.ok) return { ok: false, data: yt, summaryText: yt.error || yt.watchedPixelsNotice };
            const lines = [
              yt.title ? `Title: ${yt.title}` : '',
              yt.author ? `Channel: ${yt.author}` : '',
              yt.statistics ? `Stats: ${JSON.stringify(yt.statistics)}` : '',
              yt.description ? `Description: ${yt.description}` : '',
              yt.transcriptExcerpt ? `Transcript Excerpt: ${yt.transcriptExcerpt}` : '',
              yt.items ? yt.items.map((it, i) => `${i + 1}. ${it.title} (${it.url})`).join('\n') : '',
              `Notice: ${yt.watchedPixelsNotice}`,
            ].filter(Boolean);
            return {
              ok: true,
              data: yt,
              summaryText: lines.join('\n'),
              sources: yt.items?.map((i) => ({ title: i.title, url: i.url })),
            };
          }

          case 'instagram_lookup': {
            const handleOrUrl = typeof rawArgs.handleOrUrl === 'string' ? rawArgs.handleOrUrl : (typeof rawArgs.username === 'string' ? rawArgs.username : '');
            if (!handleOrUrl.trim()) return { ok: false, summaryText: 'instagram_lookup requires "handleOrUrl" or "username".', error: 'INVALID_ARGS' };
            const ig = await lookupInstagram({
              handleOrUrl,
              userAccessToken: typeof rawArgs.userAccessToken === 'string' ? rawArgs.userAccessToken : undefined,
            });
            return {
              ok: ig.ok,
              data: ig,
              summaryText: ig.ok
                ? `${ig.notice}\nUsername: ${ig.username || ig.handle || ''}${ig.followersCount !== undefined ? `, Followers: ${ig.followersCount}` : ''}${ig.biography ? `\nBio: ${ig.biography}` : ''}${ig.publicSnippets ? `\n${ig.publicSnippets.map((s) => `- ${s.title}: ${s.snippet} (${s.url})`).join('\n')}` : ''}`
                : `${ig.notice}${ig.error ? ` (${ig.error})` : ''}`,
              sources: ig.publicSnippets?.map((s) => ({ title: s.title, url: s.url })),
            };
          }

          case 'url_reader': {
            const url = typeof rawArgs.url === 'string' ? rawArgs.url.trim() : '';
            if (!url) return { ok: false, summaryText: 'url_reader requires a "url".', error: 'INVALID_ARGS' };
            const page = await fetchSafeWebPage(url, 5500, ctx.abortSignal, { respectRobots: true });
            if (!page.ok) return { ok: false, data: page, summaryText: `Could not read URL (${page.error || 'blocked'})` };
            return {
              ok: true,
              data: page,
              summaryText: `**${page.title}** (${page.finalUrl || page.url})\n${page.description ? `${page.description}\n` : ''}${page.content}`,
              sources: [{ title: page.title, url: page.finalUrl || page.url }],
            };
          }

          case 'file_reader': {
            const query = typeof rawArgs.query === 'string' ? rawArgs.query : '';
            const libHits = searchUserLibrary(ctx.uid, query, 4);
            const allDocs = libHits.length > 0 ? libHits : listLibraryDocuments(ctx.uid).slice(0, 3).map((d) => ({ name: d.name, excerpt: (d.preview || '').slice(0, 600) }));
            if (allDocs.length === 0) {
              return { ok: true, data: [], summaryText: 'No matching documents found in the user private library.' };
            }
            return {
              ok: true,
              data: allDocs,
              summaryText: allDocs.map((d, i) => `${i + 1}. **${d.name}**\n${d.excerpt}`).join('\n\n'),
            };
          }

          case 'vision_analyzer': {
            const imgs = (ctx.attachments || []).filter((a) => a?.type === 'image' || (typeof a?.mimeType === 'string' && a.mimeType.startsWith('image/')));
            return {
              ok: imgs.length > 0,
              data: { imageCount: imgs.length, names: imgs.map((i) => i.name || 'image') },
              summaryText: imgs.length > 0
                ? `${imgs.length} image attachment(s) ready for direct multimodal vision analysis (${imgs.map((i) => i.name || 'image').join(', ')}).`
                : 'No image attachments were provided in this turn.',
            };
          }

          case 'calculator': {
            const expression = typeof rawArgs.expression === 'string' ? rawArgs.expression : '';
            if (!expression.trim()) return { ok: false, summaryText: 'calculator requires an "expression".', error: 'INVALID_ARGS' };
            const evaluated = evaluateDeterministicMath(expression);
            if (evaluated.length === 0) {
              return { ok: false, summaryText: `Could not safely evaluate expression "${expression}".` };
            }
            return {
              ok: true,
              data: evaluated,
              summaryText: evaluated.map((m) => `${m.expression} = ${m.result}`).join('; '),
            };
          }

          case 'code_assistant': {
            const code = typeof rawArgs.code === 'string' ? rawArgs.code : '';
            if (!code.trim()) return { ok: false, summaryText: 'code_assistant requires "code".', error: 'INVALID_ARGS' };
            const lines = code.split(/\r?\n/).length;
            const hasAsync = /\basync\b|\bawait\b/.test(code);
            const hasTryCatch = /\btry\s*\{/.test(code);
            return {
              ok: true,
              data: { lines, chars: code.length, hasAsync, hasTryCatch },
              summaryText: `Inspected code (${lines} lines, ${code.length} chars). Async=${hasAsync}, ErrorHandling=${hasTryCatch}.`,
            };
          }

          case 'safe_code_runner': {
            const code = typeof rawArgs.code === 'string' ? rawArgs.code : '';
            if (!code.trim() || code.length > 6000) {
              return { ok: false, summaryText: 'safe_code_runner requires JS code between 1 and 6000 chars.', error: 'INVALID_ARGS' };
            }
            const res = await runSandboxedJavaScript(code, 1500);
            return {
              ok: res.success,
              data: res,
              summaryText: res.success
                ? `Result: ${res.result ?? '(undefined)'}${res.logs.length ? `\nLogs: ${res.logs.join('\n')}` : ''}`
                : `Sandbox Error: ${res.error || 'Execution failed'}`,
            };
          }

          case 'translation': {
            const text = typeof rawArgs.text === 'string' ? rawArgs.text : '';
            const targetLanguage = typeof rawArgs.targetLanguage === 'string' ? rawArgs.targetLanguage : 'english';
            if (!text.trim()) return { ok: false, summaryText: 'translation requires "text".', error: 'INVALID_ARGS' };
            const detected = analyzeAgentIntent(text).language;
            return {
              ok: true,
              data: { sourceText: text, detectedLanguage: detected, detectedScriptOrLanguage: detected, targetLanguage },
              summaryText: `Detected source script/language: ${detected}. Target translation language: ${targetLanguage}.`,
            };
          }

          case 'weather': {
            const location = typeof rawArgs.location === 'string' ? rawArgs.location : '';
            return await executeWeatherLookup(location);
          }

          case 'news_research': {
            const topic = typeof rawArgs.topic === 'string' ? rawArgs.topic : (typeof rawArgs.query === 'string' ? rawArgs.query : 'latest news');
            return await executeNewsLookup(topic);
          }

          case 'memory_retrieval': {
            const query = (typeof rawArgs.query === 'string' ? rawArgs.query : '').toLowerCase();
            const terms = query.split(/\s+/).filter((t) => t.length >= 2);
            const list = (ctx.memories || []).filter((m) => {
              if (!m?.memory) return false;
              if (terms.length === 0) return true;
              const low = m.memory.toLowerCase();
              return terms.some((t) => low.includes(t));
            });
            return {
              ok: true,
              data: list.slice(0, 8),
              summaryText: list.length > 0
                ? list.slice(0, 8).map((m, i) => `${i + 1}. [${m.category || 'note'}] ${m.memory}`).join('\n')
                : 'No saved long-term memories matched the query.',
            };
          }

          case 'conversation_search': {
            const query = typeof rawArgs.query === 'string' ? rawArgs.query : '';
            if (!ctx.crossChatSearchFn) {
              return { ok: true, data: [], summaryText: 'Conversation index lookup unavailable in current scope.' };
            }
            const hits = ctx.crossChatSearchFn(query).slice(0, 5);
            return {
              ok: true,
              data: hits,
              summaryText: hits.length > 0
                ? hits.map((h, i) => `${i + 1}. [${h.chatTitle}] (${h.role}): ${h.content.slice(0, 300)}`).join('\n')
                : 'No matching previous messages found in user conversations.',
            };
          }

          case 'document_summarizer': {
            const query = typeof rawArgs.query === 'string' ? rawArgs.query : '';
            const rawText = typeof rawArgs.text === 'string' ? rawArgs.text : '';
            if (rawText.trim()) {
              const excerpt = selectRelevantDocChunks(rawText, query, 5000);
              return { ok: true, data: { excerpt }, summaryText: excerpt };
            }
            if (ctx.attachments && ctx.attachments.length > 0) {
              const processed = processDocumentAttachments(ctx.attachments, query);
              return {
                ok: processed.docContexts.length > 0,
                data: processed,
                summaryText: processed.docContexts.join('\n\n') || processed.warnings.join('\n') || 'No extractable document text found.',
              };
            }
            return { ok: false, summaryText: 'document_summarizer requires "text" or document attachments.' };
          }

          case 'workspace_read_file': {
            const relPath = typeof rawArgs.relativePath === 'string' ? rawArgs.relativePath.trim() : '';
            const workspaceId = typeof rawArgs.workspaceId === 'string' && rawArgs.workspaceId.trim() ? rawArgs.workspaceId.trim() : 'default';
            if (!relPath) {
              const entries = listWorkspaceFiles(ctx.uid, workspaceId).slice(0, 30);
              return {
                ok: true,
                data: entries,
                summaryText: entries.length
                  ? `Workspace files (${workspaceId}):\n${entries.map((e) => `- ${e.path} (${e.size}B)`).join('\n')}`
                  : `Workspace "${workspaceId}" has no files yet.`,
              };
            }
            const loaded = readWorkspaceFile(ctx.uid, workspaceId, relPath);
            return {
              ok: true,
              data: loaded,
              summaryText: `File ${loaded.path} (${loaded.size}B):\n${loaded.content.slice(0, 6000)}`,
            };
          }

          case 'workspace_search': {
            const query = typeof rawArgs.query === 'string' ? rawArgs.query.trim() : '';
            const workspaceId = typeof rawArgs.workspaceId === 'string' && rawArgs.workspaceId.trim() ? rawArgs.workspaceId.trim() : 'default';
            if (!query) return { ok: false, summaryText: 'workspace_search requires a non-empty "query".', error: 'INVALID_ARGS' };
            const hits = searchWorkspace(ctx.uid, workspaceId, query, 'content').slice(0, 12);
            return {
              ok: true,
              data: hits,
              summaryText: hits.length
                ? hits.map((h) => `${h.path}:${h.line || 1}: ${h.snippet || ''}`).join('\n')
                : `No matches found for "${query}" in workspace "${workspaceId}".`,
            };
          }

          case 'godot_generate_project': {
            const projectName = typeof rawArgs.projectName === 'string' && rawArgs.projectName.trim() ? rawArgs.projectName.trim() : 'INFRA Godot Game';
            const genre = (['platformer_2d', 'topdown_action_2d', 'fps_3d', 'mobile_arcade_2d'].includes(String(rawArgs.genre))
              ? rawArgs.genre
              : 'platformer_2d') as GodotGenre;
            const workspaceId = typeof rawArgs.workspaceId === 'string' && rawArgs.workspaceId.trim() ? rawArgs.workspaceId.trim() : 'default';
            const out = await scaffoldGodotProjectToWorkspace({
              uid: ctx.uid,
              workspaceId,
              projectName,
              genre,
              includeMultiplayer: Boolean(rawArgs.includeMultiplayer),
              includeMobileControls: Boolean(rawArgs.includeMobileControls),
              includeEnemyAi: rawArgs.includeEnemyAi !== false,
              approved: true,
            });
            return {
              ok: out.ok,
              data: out,
              summaryText: `Generated Godot ${out.godotVersion} (${out.genre}) project "${out.projectName}" in workspace "${out.workspaceId}" (${out.writtenFiles.length} files). Validation: ${out.validation.ok ? 'PASSED' : `FAILED (${out.validation.errors.length} error(s))`}.`,
            };
          }

          case 'godot_validate': {
            const workspaceId = typeof rawArgs.workspaceId === 'string' && rawArgs.workspaceId.trim() ? rawArgs.workspaceId.trim() : 'default';
            const report = await validateGodotWorkspaceProject(ctx.uid, workspaceId);
            return {
              ok: report.ok,
              data: report,
              summaryText: report.ok
                ? `Godot 4 validation passed (${report.checkedFiles} files, native binary found: ${report.nativeGodotBinaryFound}).`
                : `Godot 4 validation failed with ${report.errors.length} error(s): ${report.errors.map((e) => `${e.file}: ${e.message}`).join('; ')}`,
            };
          }

          case 'godot_inspect_project': {
            const workspaceId = typeof rawArgs.workspaceId === 'string' && rawArgs.workspaceId.trim() ? rawArgs.workspaceId.trim() : 'default';
            const inspection = await inspectGodotWorkspaceProject(ctx.uid, workspaceId);
            return {
              ok: inspection.hasProjectGodot,
              data: inspection,
              summaryText: inspection.hasProjectGodot
                ? `Godot "${inspection.projectName || 'Unnamed'}" (${inspection.godotVersionTarget}): ${inspection.counts.scenes} scenes, ${inspection.counts.scripts} scripts, ${inspection.counts.assets} assets, ${inspection.brokenReferences.length} broken res:// refs.`
                : `No project.godot found in workspace "${workspaceId}" (${inspection.counts.totalFiles} files present).`,
            };
          }

          case 'godot_update_config': {
            const workspaceId = typeof rawArgs.workspaceId === 'string' && rawArgs.workspaceId.trim() ? rawArgs.workspaceId.trim() : 'default';
            const out = await updateGodotProjectConfig({
              uid: ctx.uid,
              workspaceId,
              projectName: typeof rawArgs.projectName === 'string' ? rawArgs.projectName : undefined,
              mainScene: typeof rawArgs.mainScene === 'string' ? rawArgs.mainScene : undefined,
              autoloads: rawArgs.autoloads && typeof rawArgs.autoloads === 'object' ? rawArgs.autoloads : undefined,
              inputActions: Array.isArray(rawArgs.inputActions) ? rawArgs.inputActions : undefined,
              settings: rawArgs.settings && typeof rawArgs.settings === 'object' ? rawArgs.settings : undefined,
              androidExport: rawArgs.androidExport && typeof rawArgs.androidExport === 'object' ? rawArgs.androidExport : undefined,
              approved: true,
            });
            return {
              ok: out.ok,
              data: out,
              summaryText: `Updated Godot config (${out.updatedFiles.join(', ')}) in workspace "${workspaceId}". Validation: ${out.validation.ok ? 'PASSED' : `${out.validation.errors.length} error(s)`}.`,
            };
          }

          case 'godot_repair_scene': {
            const workspaceId = typeof rawArgs.workspaceId === 'string' && rawArgs.workspaceId.trim() ? rawArgs.workspaceId.trim() : 'default';
            const out = await repairGodotSceneReferences({
              uid: ctx.uid,
              workspaceId,
              scenePath: typeof rawArgs.scenePath === 'string' ? rawArgs.scenePath : undefined,
              dryRun: Boolean(rawArgs.dryRun),
              approved: true,
            });
            return {
              ok: out.ok,
              data: out,
              summaryText: `Godot scene reference scan: ${out.repaired.length} repaired, ${out.unresolved.length} unresolved across ${out.modifiedFiles.length} file(s).`,
            };
          }

          case 'blender_execute_task': {
            const workspaceId = typeof rawArgs.workspaceId === 'string' && rawArgs.workspaceId.trim() ? rawArgs.workspaceId.trim() : 'default';
            const out = await executeBlenderTask({
              uid: ctx.uid,
              workspaceId,
              taskPrompt: typeof rawArgs.taskPrompt === 'string' ? rawArgs.taskPrompt : undefined,
              bpyScript: typeof rawArgs.bpyScript === 'string' ? rawArgs.bpyScript : undefined,
              mode: (typeof rawArgs.mode === 'string' ? rawArgs.mode : 'asset') as BlenderTaskMode,
              assetName: typeof rawArgs.assetName === 'string' ? rawArgs.assetName : undefined,
              optimizeLowPoly: Boolean(rawArgs.optimizeLowPoly),
              blendOutputPath: typeof rawArgs.blendOutputPath === 'string' ? rawArgs.blendOutputPath : undefined,
              exportGltfPath: typeof rawArgs.exportGltfPath === 'string' ? rawArgs.exportGltfPath : undefined,
              approved: true,
            });
            return {
              ok: out.ok,
              data: out,
              error: out.error,
              summaryText: out.ok
                ? `Blender (${out.blenderVersion || 'runtime'}) executed and produced ${out.generatedFiles.map((g) => g.path).join(', ')}.`
                : out.error || 'Blender task failed.',
            };
          }

          case 'blender_inspect_project': {
            const workspaceId = typeof rawArgs.workspaceId === 'string' && rawArgs.workspaceId.trim() ? rawArgs.workspaceId.trim() : 'default';
            const relativePath = typeof rawArgs.relativePath === 'string' ? rawArgs.relativePath.trim() : '';
            if (!relativePath) {
              return { ok: false, summaryText: 'blender_inspect_project requires "relativePath".', error: 'INVALID_ARGS' };
            }
            const out = await inspectBlenderProject({
              uid: ctx.uid,
              workspaceId,
              relativePath,
            });
            return {
              ok: out.ok,
              data: out,
              error: out.error,
              summaryText: out.ok
                ? `Inspected ${out.format.toUpperCase()} "${out.filePath}" (${out.bytes} bytes): ${out.scene?.objects?.length || 0} objects, ${out.scene?.materials?.length || 0} materials.`
                : out.error || 'Blender inspection failed.',
            };
          }

          case 'github_inspect_repo': {
            const repo = typeof rawArgs.repo === 'string' ? rawArgs.repo.trim() : '';
            if (!repo) return { ok: false, summaryText: 'github_inspect_repo requires "repo" (owner/repo or URL).', error: 'INVALID_ARGS' };
            const res = await inspectGitHubRepository({
              uid: ctx.uid,
              repo,
              ref: typeof rawArgs.ref === 'string' ? rawArgs.ref : undefined,
            });
            if (!res.ok || !res.repo) {
              return { ok: false, summaryText: res.error || 'Failed to inspect GitHub repository.' };
            }
            return {
              ok: true,
              data: res.repo,
              summaryText: `Repo ${res.repo.fullName} (default: ${res.repo.defaultBranch}, stars: ${res.repo.stars}, frameworks: ${res.repo.frameworks.join(', ') || 'none'})\nTop files: ${res.repo.files.slice(0, 15).join(', ')}`,
              sources: [{ title: res.repo.fullName, url: `https://github.com/${res.repo.fullName}` }],
            };
          }
        }
      })(),
      def.timeoutMs,
      `Plugin(${pluginId})`
    );

    return {
      pluginId,
      ...outcome,
      durationMs: Date.now() - start,
    };
  } catch (err: any) {
    return {
      pluginId,
      ok: false,
      summaryText: err?.message || `Plugin "${pluginId}" failed`,
      error: err?.message || 'PLUGIN_ERROR',
      durationMs: Date.now() - start,
    };
  }
}

export function listPluginsForUser(perms: InfraPluginPermissions) {
  return INFRA_PLUGIN_REGISTRY.map((p) => ({
    ...p,
    isInstalled: true,
    isEnabled: isPluginPermitted(p.id, perms),
  }));
}

/**
 * Gemini functionDeclarations filtered strictly by active user permissions so tool-calling respects Settings toggles.
 */
export function getGeminiFunctionDeclarations(perms: InfraPluginPermissions): FunctionDeclaration[] {
  const decls: Array<{ id: InfraPluginId; decl: FunctionDeclaration }> = [
    {
      id: 'web_research',
      decl: {
        name: 'web_research',
        description: 'Search the live internet for up-to-date facts, documentation, benchmarks, or public facts and return verified URLs.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            query: { type: Type.STRING, description: 'Clear web search query' },
          },
          required: ['query'],
        },
      },
    },
    {
      id: 'url_reader',
      decl: {
        name: 'url_reader',
        description: 'Fetch and extract clean text content from a specific public HTTP or HTTPS webpage URL.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            url: { type: Type.STRING, description: 'Public http:// or https:// URL' },
          },
          required: ['url'],
        },
      },
    },
    {
      id: 'youtube_research',
      decl: {
        name: 'youtube_research',
        description: 'Look up public YouTube video metadata, channel info, search results, or accessible captions/transcript.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            query: { type: Type.STRING, description: 'Video/topic search query' },
            urlOrHandle: { type: Type.STRING, description: 'YouTube video URL or @channel handle' },
          },
        },
      },
    },
    {
      id: 'instagram_lookup',
      decl: {
        name: 'instagram_lookup',
        description: 'Look up an Instagram account via authorized Meta Graph API or publicly search-indexed snippets.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            handleOrUrl: { type: Type.STRING, description: 'Instagram username, @handle, or profile URL' },
          },
          required: ['handleOrUrl'],
        },
      },
    },
    {
      id: 'weather',
      decl: {
        name: 'weather',
        description: 'Get real-time live weather temperature and forecast for a city or location.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            location: { type: Type.STRING, description: 'City or region name (e.g. Ahmedabad, Tokyo)' },
          },
          required: ['location'],
        },
      },
    },
    {
      id: 'news_research',
      decl: {
        name: 'news_research',
        description: 'Fetch latest news headlines and summaries for a topic.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            topic: { type: Type.STRING, description: 'News topic or keywords' },
          },
          required: ['topic'],
        },
      },
    },
    {
      id: 'calculator',
      decl: {
        name: 'calculator',
        description: 'Compute exact arithmetic, math functions, percentages, or unit conversions.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            expression: { type: Type.STRING, description: 'Math or unit conversion expression' },
          },
          required: ['expression'],
        },
      },
    },
    {
      id: 'safe_code_runner',
      decl: {
        name: 'safe_code_runner',
        description: 'Execute a short pure JavaScript expression/function in a sandbox to verify its exact output.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            code: { type: Type.STRING, description: 'Pure JS snippet returning a value or console.log output' },
          },
          required: ['code'],
        },
      },
    },
    {
      id: 'file_reader',
      decl: {
        name: 'file_reader',
        description: 'Search and read snippets from the signed-in user private document library.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            query: { type: Type.STRING, description: 'Keywords to look up in user private documents' },
          },
          required: ['query'],
        },
      },
    },
    {
      id: 'conversation_search',
      decl: {
        name: 'conversation_search',
        description: 'Search past conversations belonging to the current user.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            query: { type: Type.STRING, description: 'Topic or keywords from earlier conversations' },
          },
          required: ['query'],
        },
      },
    },
    {
      id: 'workspace_read_file',
      decl: {
        name: 'workspace_read_file',
        description: 'Read a file (or list files when relativePath is omitted) in the signed-in user project workspace.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            relativePath: { type: Type.STRING, description: 'Workspace-relative file path (omit to list workspace files)' },
            workspaceId: { type: Type.STRING, description: 'Workspace ID (defaults to default)' },
          },
        },
      },
    },
    {
      id: 'workspace_search',
      decl: {
        name: 'workspace_search',
        description: 'Search across code files inside the signed-in user project workspace.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            query: { type: Type.STRING, description: 'Text or symbol to search for' },
            workspaceId: { type: Type.STRING, description: 'Workspace ID (defaults to default)' },
          },
          required: ['query'],
        },
      },
    },
    {
      id: 'godot_generate_project',
      decl: {
        name: 'godot_generate_project',
        description: 'Generate a complete Godot 4.3+ game project (project.godot, .tscn, typed GDScript 4 scripts, SignalBus, optional mobile HUD & multiplayer).',
        parameters: {
          type: Type.OBJECT,
          properties: {
            projectName: { type: Type.STRING, description: 'Title of the Godot game project' },
            genre: { type: Type.STRING, description: 'One of platformer_2d, topdown_action_2d, fps_3d, mobile_arcade_2d' },
            workspaceId: { type: Type.STRING, description: 'Target workspace ID' },
          },
          required: ['projectName'],
        },
      },
    },
    {
      id: 'godot_validate',
      decl: {
        name: 'godot_validate',
        description: 'Validate a Godot 4 project in the workspace for .tscn, project.godot, and GDScript 4 compatibility.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            workspaceId: { type: Type.STRING, description: 'Target workspace ID' },
          },
        },
      },
    },
    {
      id: 'godot_inspect_project',
      decl: {
        name: 'godot_inspect_project',
        description: 'Inspect a Godot 4 project in the workspace: settings, autoloads, inputs, scenes, scripts, assets, and broken res:// references.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            workspaceId: { type: Type.STRING, description: 'Target workspace ID' },
          },
        },
      },
    },
    {
      id: 'godot_update_config',
      decl: {
        name: 'godot_update_config',
        description: 'Incrementally update project.godot settings, main scene, autoloads, input actions, or Android export presets.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            workspaceId: { type: Type.STRING, description: 'Target workspace ID' },
            projectName: { type: Type.STRING, description: 'Project display name' },
            mainScene: { type: Type.STRING, description: 'Main scene res:// path' },
          },
        },
      },
    },
    {
      id: 'godot_repair_scene',
      decl: {
        name: 'godot_repair_scene',
        description: 'Detect and automatically repair broken res:// references across .tscn, .tres, and .gd files in a Godot 4 project.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            workspaceId: { type: Type.STRING, description: 'Target workspace ID' },
            scenePath: { type: Type.STRING, description: 'Optional single scene path to inspect/repair' },
          },
        },
      },
    },
    {
      id: 'blender_execute_task',
      decl: {
        name: 'blender_execute_task',
        description: 'Create or export 3D Blender assets (.blend and GLB/GLTF for Godot) by executing a sandboxed bpy script on the configured Blender runtime.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            assetName: { type: Type.STRING, description: 'Asset identifier (used for output filenames)' },
            taskPrompt: { type: Type.STRING, description: '3D modeling/scene goal description' },
            mode: { type: Type.STRING, description: 'asset, low_poly_prop, environment, archviz, or character_blockout' },
            workspaceId: { type: Type.STRING, description: 'Target workspace ID' },
          },
          required: ['assetName'],
        },
      },
    },
    {
      id: 'blender_inspect_project',
      decl: {
        name: 'blender_inspect_project',
        description: 'Inspect a .glb, .gltf, or .blend 3D asset in the workspace (objects, materials, cameras, lights).',
        parameters: {
          type: Type.OBJECT,
          properties: {
            relativePath: { type: Type.STRING, description: 'Workspace-relative path to .blend, .glb, or .gltf file' },
            workspaceId: { type: Type.STRING, description: 'Target workspace ID' },
          },
          required: ['relativePath'],
        },
      },
    },
    {
      id: 'github_inspect_repo',
      decl: {
        name: 'github_inspect_repo',
        description: 'Inspect a GitHub repository structure, languages, and frameworks via the live GitHub API.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            repo: { type: Type.STRING, description: 'Repository slug (owner/repo) or GitHub URL' },
            ref: { type: Type.STRING, description: 'Optional branch or ref' },
          },
          required: ['repo'],
        },
      },
    },
  ];

  return decls.filter((item) => isPluginPermitted(item.id, perms)).map((item) => item.decl);
}

/**
 * OpenAI tool definitions matching the exact same active permission set.
 */
export function getOpenAIToolDefinitions(perms: InfraPluginPermissions): Array<{
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, any> };
}> {
  return getGeminiFunctionDeclarations(perms).map((d) => ({
    type: 'function' as const,
    function: {
      name: d.name!,
      description: d.description || '',
      parameters: d.parameters
        ? {
            type: 'object',
            properties: Object.fromEntries(
              Object.entries((d.parameters as any).properties || {}).map(([k, v]: [string, any]) => [
                k,
                { type: 'string', description: v?.description || '' },
              ])
            ),
            required: (d.parameters as any).required || [],
          }
        : { type: 'object', properties: {} },
    },
  }));
}

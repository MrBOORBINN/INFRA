import { getApiUrl } from '../lib/apiBase';
import { InfraModelId } from './infBrainService';

export interface InfraBotMeta {
  id: string;
  name: string;
  shortName: string;
  tagline: string;
  description: string;
  category: 'general' | 'speed' | 'coding' | 'reasoning' | 'research' | 'creative' | 'vision';
  defaultModel: InfraModelId;
  thinkHarder?: boolean;
  webSearchRecommended?: boolean;
  accentHex: string;
  icon: 'sparkles' | 'zap' | 'code' | 'cpu' | 'globe' | 'eye' | 'pen' | 'gamepad';
  starterPrompts: string[];
  systemDirective?: string;
  isCustom?: boolean;
}

export const DEFAULT_INFRA_BOT_ID = 'infra-assistant';

export const INFRA_BOT_CATALOG: InfraBotMeta[] = [
  {
    id: 'infra-assistant',
    name: 'ASTRA Assistant',
    shortName: 'ASTRA',
    tagline: 'General Intelligence & Research',
    description: 'All-around intelligence for everyday conversation, writing, explanations and fast productivity.',
    category: 'general',
    defaultModel: 'astra',
    accentHex: '#FFFFFF',
    icon: 'sparkles',
    starterPrompts: [
      'Summarize a complex topic cleanly with key takeaways',
      'Draft a crisp and polite project status update',
      'Compare pros and cons before making a decision',
    ],
  },
  {
    id: 'fable-studio',
    name: 'FABLE Studio',
    shortName: 'FABLE',
    tagline: 'Creative Writing, Copy & Design',
    description: 'Polished executive emails, documentation, storytelling, announcements, pitch copy and design ideation.',
    category: 'creative',
    defaultModel: 'fable',
    accentHex: '#F59E0B',
    icon: 'pen',
    starterPrompts: [
      'Turn these rough bullet points into an executive email',
      'Write clear release notes from these feature changes',
      'Polish tone so it sounds warm, concise, and confident',
    ],
  },
  {
    id: 'turbo-coder',
    name: 'FORGE Architect',
    shortName: 'FORGE',
    tagline: 'Codex + Claude Software Engineer',
    description: 'Multi-file TypeScript, React, Python, SQL, debugging, architecture reviews and ZIP builds.',
    category: 'coding',
    defaultModel: 'forge',
    thinkHarder: true,
    accentHex: '#10B981',
    icon: 'code',
    starterPrompts: [
      'Debug an async React state race condition cleanly',
      'Build a rate-limited Express SSE endpoint in TypeScript',
      'Audit my SQL query and suggest proper indexes',
    ],
  },
  {
    id: 'game-studio',
    name: 'VOXEL 3D & Godot',
    shortName: 'VOXEL',
    tagline: 'Blender 3D & Godot 4.x Engine',
    description: 'Blender bpy 3D modelling, PBR materials, GLB/GLTF export and Godot 4.x game engineering.',
    category: 'coding',
    defaultModel: 'voxel',
    thinkHarder: true,
    accentHex: '#22D3EE',
    icon: 'gamepad',
    starterPrompts: [
      'Create a low-poly stylized asset in Blender and export GLB',
      'Generate a Godot 4.3 2D platformer controller with coyote time',
      'Inspect and repair scene paths in project.godot and .tscn',
    ],
  },
  {
    id: 'core-reasoner',
    name: 'ASTRA Reasoner',
    shortName: 'Reasoner',
    tagline: 'Deep Math & Logic',
    description: 'Multi-step derivations, algorithmic trade-offs, STEM problem solving and rigorous verification.',
    category: 'reasoning',
    defaultModel: 'astra',
    thinkHarder: true,
    accentHex: '#8B5CF6',
    icon: 'cpu',
    starterPrompts: [
      'Solve step by step and verify every equation',
      'Analyze distributed caching consistency trade-offs',
      'Optimize time and space complexity of an algorithm',
    ],
  },
  {
    id: 'research-analyst',
    name: 'ASTRA Researcher',
    shortName: 'Research',
    tagline: 'Live Search & Fact Synthesis',
    description: 'Real-time web research, source comparison, verified facts and structured briefings with citations.',
    category: 'research',
    defaultModel: 'astra',
    webSearchRecommended: true,
    accentHex: '#38BDF8',
    icon: 'globe',
    starterPrompts: [
      'Search live sources and compare recent updates on...',
      'Give a source-backed executive brief on...',
      'Fact-check recent statistics with primary links',
    ],
  },
  {
    id: 'vision-inspector',
    name: 'ASTRA Vision',
    shortName: 'Vision',
    tagline: 'Screenshots, OCR & UI Audit',
    description: 'Inspect images, camera photos, code screenshots, charts, receipts and multi-page PDF documents.',
    category: 'vision',
    defaultModel: 'astra',
    accentHex: '#EC4899',
    icon: 'eye',
    starterPrompts: [
      'Extract all visible text accurately from this photo',
      'Review this UI screenshot for spacing & contrast bugs',
      'Read this chart and explain the main takeaways',
    ],
  },
  {
    id: 'volt-speed',
    name: 'ASTRA Quick',
    shortName: 'Quick',
    tagline: 'Crisp Instant Answers',
    description: 'Low-latency preset tuned for crisp, immediate answers, quick definitions and fast lookups.',
    category: 'speed',
    defaultModel: 'astra',
    accentHex: '#4285F4',
    icon: 'zap',
    starterPrompts: [
      'Explain WebSockets vs SSE in 4 crisp bullet points',
      'Give me 5 essential git recovery commands',
      'Rewrite this paragraph so it is shorter and sharper',
    ],
  },
];

const CUSTOM_BOTS_STORAGE_KEY = 'infra_custom_bots_v1';
const ACTIVE_BOT_STORAGE_KEY = 'infra_active_bot_id_v1';

export function loadCustomBots(): InfraBotMeta[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CUSTOM_BOTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((b) => b && typeof b.id === 'string' && typeof b.name === 'string' && typeof b.systemDirective === 'string')
      .map((b) => ({ ...b, isCustom: true }));
  } catch {
    return [];
  }
}

export function saveCustomBot(bot: Omit<InfraBotMeta, 'id' | 'isCustom'> & { id?: string }): InfraBotMeta[] {
  const existing = loadCustomBots();
  const id =
    bot.id ||
    `custom_${bot.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .slice(0, 24)}_${Date.now().toString(36)}`;
  const entry: InfraBotMeta = {
    ...bot,
    id,
    shortName: (bot.shortName || bot.name).slice(0, 14),
    isCustom: true,
  };
  const next = [entry, ...existing.filter((b) => b.id !== id)].slice(0, 20);
  try {
    localStorage.setItem(CUSTOM_BOTS_STORAGE_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

export function deleteCustomBot(botId: string): InfraBotMeta[] {
  const next = loadCustomBots().filter((b) => b.id !== botId);
  try {
    localStorage.setItem(CUSTOM_BOTS_STORAGE_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

export function loadActiveBotId(): string {
  if (typeof window === 'undefined') return DEFAULT_INFRA_BOT_ID;
  try {
    return localStorage.getItem(ACTIVE_BOT_STORAGE_KEY) || DEFAULT_INFRA_BOT_ID;
  } catch {
    return DEFAULT_INFRA_BOT_ID;
  }
}

export function persistActiveBotId(botId: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(ACTIVE_BOT_STORAGE_KEY, botId || DEFAULT_INFRA_BOT_ID);
  } catch {}
}

export async function fetchServerBotsCatalog(): Promise<InfraBotMeta[]> {
  try {
    const res = await fetch(getApiUrl('/api/bots'));
    if (!res.ok) return INFRA_BOT_CATALOG;
    const data = await res.json();
    if (Array.isArray(data?.bots) && data.bots.length > 0) {
      return data.bots as InfraBotMeta[];
    }
  } catch {}
  return INFRA_BOT_CATALOG;
}

import { InfraModelMode, normalizeModelMode } from './infraConfig';

export interface InfraBotDefinition {
  id: string;
  name: string;
  shortName: string;
  tagline: string;
  description: string;
  category: 'general' | 'speed' | 'coding' | 'reasoning' | 'research' | 'creative' | 'vision';
  defaultModel: InfraModelMode;
  thinkHarder?: boolean;
  webSearchRecommended?: boolean;
  accentHex: string;
  icon: 'sparkles' | 'zap' | 'code' | 'cpu' | 'globe' | 'eye' | 'pen' | 'gamepad';
  starterPrompts: string[];
  systemDirective: string;
}

export interface CustomBotPayload {
  id?: string;
  name?: string;
  tagline?: string;
  defaultModel?: string;
  systemDirective?: string;
  thinkHarder?: boolean;
}

export interface ResolvedInfraBot {
  id: string;
  name: string;
  defaultModel: InfraModelMode;
  thinkHarder: boolean;
  systemDirective: string;
  isCustom: boolean;
}

export const INFRA_BOTS: InfraBotDefinition[] = [
  {
    id: 'infra-assistant',
    name: 'ASTRA Assistant',
    shortName: 'ASTRA',
    tagline: 'General Intelligence & Research',
    description: 'All-around intelligence for everyday conversation, live research, explanations and fast productivity.',
    category: 'general',
    defaultModel: 'astra',
    accentHex: '#FFFFFF',
    icon: 'sparkles',
    starterPrompts: [
      'Summarize the key points of a complex topic clearly',
      'Draft a clear and polite project update email',
      'Compare pros and cons before making a decision',
    ],
    systemDirective:
      'Operate as INFRA ASTRA: balanced, adaptable, well-structured, and direct. Match depth cleanly to the task without fluff.',
  },
  {
    id: 'fable-studio',
    name: 'FABLE Studio',
    shortName: 'FABLE',
    tagline: 'Creative Writing, Copy & Design',
    description: 'Storytelling, polished executive emails, documentation, announcements, pitch copy and design ideation.',
    category: 'creative',
    defaultModel: 'fable',
    accentHex: '#F59E0B',
    icon: 'pen',
    starterPrompts: [
      'Turn these rough notes into an executive summary',
      'Write a clear product launch announcement',
      'Outline a sci-fi short story with vivid characters',
    ],
    systemDirective:
      'Act as INFRA FABLE, an expert writer, creative director, and communications strategist. Deliver natural, vivid prose tailored cleanly to the intended audience.',
  },
  {
    id: 'turbo-coder',
    name: 'FORGE Architect',
    shortName: 'FORGE',
    tagline: 'Codex + Claude Software Engineer',
    description: 'Multi-file TypeScript, React, Python, SQL, repository debugging, refactoring, automated tests and ZIP builds.',
    category: 'coding',
    defaultModel: 'forge',
    thinkHarder: true,
    accentHex: '#10B981',
    icon: 'code',
    starterPrompts: [
      'Debug a race condition in async React state',
      'Design a clean REST + SSE API route with validation',
      'Refactor this module for strict TypeScript safety',
    ],
    systemDirective:
      'Act as INFRA FORGE (formerly Code Architect), a principal full-stack engineer. Provide clean, strongly typed, multi-file production code with edge-case handling, exact root-cause diagnosis, and zero placeholders.',
  },
  {
    id: 'game-studio',
    name: 'VOXEL 3D & Godot',
    shortName: 'VOXEL',
    tagline: 'Blender 3D & Godot 4.x Engine',
    description: 'Blender bpy 3D modelling, PBR materials, GLB/GLTF asset export, and full Godot 4.x GDScript/.tscn engineering.',
    category: 'coding',
    defaultModel: 'voxel',
    thinkHarder: true,
    accentHex: '#22D3EE',
    icon: 'gamepad',
    starterPrompts: [
      'Generate a low-poly stylized tree prop in Blender and export GLB',
      'Build a Godot 4.3 2D platformer with coyote time and SignalBus',
      'Inspect and repair broken scene paths in project.godot and .tscn',
    ],
    systemDirective:
      'Act as INFRA VOXEL, a 3D technical director and Godot 4.x game engineer. Use Blender Python (bpy) workflows and Godot 4.3+ GDScript 4 typed APIs strictly.',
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
      'Analyze system architecture bottlenecks & latency',
      'Prove why this greedy algorithm works or fails',
    ],
    systemDirective:
      'Break multi-part math, logic, and systems problems into verified steps, state key assumptions clearly, and double-check final results before concluding.',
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
      'Compare latest benchmarks and key changes with sources',
      'Summarize recent developments on this topic accurately',
      'Verify facts and list credible primary references',
    ],
    systemDirective:
      'Ground answers in verified live sources whenever available, separate confirmed facts from uncertainty, include clear takeaways, and never fabricate links.',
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
      'Extract all visible text accurately from this image',
      'Audit this UI screenshot for layout or contrast issues',
      'Summarize the numbers and trend in this chart',
    ],
    systemDirective:
      'Describe only what is genuinely visible in attached images or PDFs, perform exact OCR transcription when text appears, and highlight concrete visual details.',
  },
  {
    id: 'volt-speed',
    name: 'ASTRA Quick',
    shortName: 'Quick',
    tagline: 'Crisp Instant Answers',
    description: 'Low-latency preset tuned for immediate concise answers, quick definitions and fast lookups.',
    category: 'speed',
    defaultModel: 'astra',
    accentHex: '#4285F4',
    icon: 'zap',
    starterPrompts: [
      'Explain DNS vs HTTP in 4 crisp bullet points',
      'Give me 5 clean git commands I actually need daily',
      'Rewrite this sentence so it sounds sharper and shorter',
    ],
    systemDirective:
      'Prioritize instant clarity and speed. Give direct, accurate answers right away in compact, high-signal formatting.',
  },
];

const BOT_ID_ALIASES: Record<string, string> = {
  'infra-astra': 'infra-assistant',
  'forge-architect': 'turbo-coder',
  'voxel-studio': 'game-studio',
  'writing-studio': 'fable-studio',
};

export function getInfraBotById(botId?: string | null): InfraBotDefinition | undefined {
  const clean = (botId || '').trim().toLowerCase();
  if (!clean) return undefined;
  const resolvedId = BOT_ID_ALIASES[clean] || clean;
  return INFRA_BOTS.find((b) => b.id === resolvedId);
}

export function sanitizeCustomBotPayload(raw?: CustomBotPayload | null): ResolvedInfraBot | null {
  if (!raw || typeof raw !== 'object') return null;
  const rawName = typeof raw.name === 'string' ? raw.name.replace(/[\r\n\t]+/g, ' ').trim() : '';
  const rawDirective = typeof raw.systemDirective === 'string' ? raw.systemDirective.trim() : '';
  if (!rawName || !rawDirective) return null;

  const safeName = rawName.slice(0, 60);
  const safeDirective = rawDirective.slice(0, 2000);
  const safeId =
    typeof raw.id === 'string' && /^[a-zA-Z0-9_-]{2,64}$/.test(raw.id.trim())
      ? raw.id.trim()
      : `custom_${safeName.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 32)}`;

  return {
    id: safeId,
    name: safeName,
    defaultModel: normalizeModelMode(raw.defaultModel || 'astra'),
    thinkHarder: Boolean(raw.thinkHarder),
    systemDirective: safeDirective,
    isCustom: true,
  };
}

export function resolveActiveInfraBot(params: {
  botId?: string | null;
  customBot?: CustomBotPayload | null;
}): ResolvedInfraBot | null {
  const builtIn = getInfraBotById(params.botId);
  if (builtIn) {
    return {
      id: builtIn.id,
      name: builtIn.name,
      defaultModel: builtIn.defaultModel,
      thinkHarder: Boolean(builtIn.thinkHarder),
      systemDirective: builtIn.systemDirective,
      isCustom: false,
    };
  }
  return sanitizeCustomBotPayload(params.customBot);
}

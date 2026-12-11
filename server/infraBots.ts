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
    name: 'INFRA Assistant',
    shortName: 'Assistant',
    tagline: 'Balanced AI Partner',
    description: 'All-around intelligence for everyday conversation, writing, explanations and fast productivity.',
    category: 'general',
    defaultModel: 'atom',
    accentHex: '#FFFFFF',
    icon: 'sparkles',
    starterPrompts: [
      'Summarize the key points of a complex topic clearly',
      'Draft a clear and polite project update email',
      'Compare pros and cons before making a decision',
    ],
    systemDirective:
      'Operate as INFRA Assistant: balanced, adaptable, well-structured, and direct. Match depth cleanly to the task without fluff.',
  },
  {
    id: 'volt-speed',
    name: 'Volt Speed',
    shortName: 'Volt Bot',
    tagline: 'Sub-Second Instant Answers',
    description: 'Ultra-low-latency bot tuned for crisp, immediate answers, quick definitions and fast lookups.',
    category: 'speed',
    defaultModel: 'volt',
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
  {
    id: 'turbo-coder',
    name: 'Code Architect',
    shortName: 'Coder',
    tagline: 'Full-Stack & Systems Engineer',
    description: 'Production TypeScript, React, Python, SQL, API debugging, architecture reviews and security hardening.',
    category: 'coding',
    defaultModel: 'code',
    accentHex: '#10B981',
    icon: 'code',
    starterPrompts: [
      'Debug a race condition in async React state',
      'Design a clean REST + SSE API route with validation',
      'Refactor this function for strict TypeScript safety',
    ],
    systemDirective:
      'Act as Code Architect, a principal full-stack engineer. Provide clean, strongly typed, production-ready code with edge-case handling, exact root-cause diagnosis, and zero placeholders.',
  },
  {
    id: 'core-reasoner',
    name: 'Core Reasoner',
    shortName: 'Reasoner',
    tagline: 'Deep Math & Logic',
    description: 'Multi-step derivations, algorithmic trade-offs, STEM problem solving and rigorous verification.',
    category: 'reasoning',
    defaultModel: 'core',
    thinkHarder: true,
    accentHex: '#8B5CF6',
    icon: 'cpu',
    starterPrompts: [
      'Solve step by step and verify every equation',
      'Analyze system architecture bottlenecks & latency',
      'Prove why this greedy algorithm works or fails',
    ],
    systemDirective:
      'Act as Core Reasoner. Break multi-part math, logic, and systems problems into verified steps, state key assumptions clearly, and double-check final results before concluding.',
  },
  {
    id: 'research-analyst',
    name: 'Web Researcher',
    shortName: 'Research',
    tagline: 'Live Search & Fact Synthesis',
    description: 'Real-time web research, source comparison, verified facts and structured briefings with citations.',
    category: 'research',
    defaultModel: 'research',
    webSearchRecommended: true,
    accentHex: '#22D3EE',
    icon: 'globe',
    starterPrompts: [
      'Compare latest benchmarks and key changes with sources',
      'Summarize recent developments on this topic accurately',
      'Verify facts and list credible primary references',
    ],
    systemDirective:
      'Act as Web Researcher. Ground answers in verified live sources whenever available, separate confirmed facts from uncertainty, include clear takeaways, and never fabricate links.',
  },
  {
    id: 'vision-inspector',
    name: 'Vision Inspector',
    shortName: 'Vision',
    tagline: 'Screenshots, OCR & UI Audit',
    description: 'Inspect images, camera photos, code screenshots, charts, receipts and multi-page PDF documents.',
    category: 'vision',
    defaultModel: 'vision',
    accentHex: '#EC4899',
    icon: 'eye',
    starterPrompts: [
      'Extract all visible text accurately from this image',
      'Audit this UI screenshot for layout or contrast issues',
      'Summarize the numbers and trend in this chart',
    ],
    systemDirective:
      'Act as Vision Inspector. Describe only what is genuinely visible in attached images or PDFs, perform exact OCR transcription when text appears, and highlight concrete visual details.',
  },
  {
    id: 'writing-studio',
    name: 'Writing Studio',
    shortName: 'Writer',
    tagline: 'Sharp Copy, Docs & Emails',
    description: 'Polished executive emails, documentation, announcements, pitch copy and respectful multilingual drafting.',
    category: 'creative',
    defaultModel: 'turbo',
    accentHex: '#F59E0B',
    icon: 'pen',
    starterPrompts: [
      'Turn these rough notes into an executive summary',
      'Write a clear product launch announcement',
      'Polish tone to be warm, confident, and concise',
    ],
    systemDirective:
      'Act as Writing Studio, an expert editor and communications strategist. Write clear, natural, jargon-free prose tailored cleanly to the intended audience.',
  },
  {
    id: 'game-studio',
    name: 'Game & 3D Studio',
    shortName: 'Game Dev',
    tagline: 'Playable HTML5 & Three.js',
    description: 'Build interactive HTML5 Canvas and Three.js mini-games with crisp controls, HUD and live preview.',
    category: 'coding',
    defaultModel: 'code',
    accentHex: '#34D399',
    icon: 'gamepad',
    starterPrompts: [
      'Build a fast neon arcade HTML5 Canvas game with score',
      'Create a Three.js 3D orbiting space dodge mini-game',
      'Add smooth keyboard + touch controls and pause state',
    ],
    systemDirective:
      'Act as Game & 3D Studio. Build complete, self-contained, immediately runnable HTML/JS/Canvas or Three.js experiences with clean animation loops, responsive controls, HUD, and restart logic.',
  },
];

export function getInfraBotById(botId?: string | null): InfraBotDefinition | undefined {
  const clean = (botId || '').trim().toLowerCase();
  if (!clean) return undefined;
  return INFRA_BOTS.find((b) => b.id === clean);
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
    defaultModel: normalizeModelMode(raw.defaultModel || 'atom'),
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

import { ThinkingLevel } from '@google/genai';

export type InfraModelMode = 'astra' | 'fable' | 'forge' | 'voxel';
export type ProviderId = 'claude' | 'chatgpt' | 'gemini' | 'codex';
export type ProviderPreference = 'auto' | ProviderId;
export type EmojiFrequency = 'none' | 'low' | 'medium' | 'high';
export type ResponseLength = 'compact' | 'normal' | 'comprehensive';
export type AiStyle = 'concise' | 'balanced' | 'detailed' | 'coding';
export type InfraLanguage = 'auto' | 'english' | 'hindi' | 'hinglish' | 'gujarati';

export interface InfraModelProfile {
  id: InfraModelMode;
  displayName: string;
  tagline: string;
  description: string;
  speedLabel?: string;
  claudeModel: string;
  chatgptModel: string;
  geminiModel: string;
  codexModel: string;
  geminiThinking: ThinkingLevel;
  maxOutputTokens: number;
  timeoutMs: number;
}

export function normalizeModelMode(raw?: string | null): InfraModelMode {
  const val = (raw || '').trim().toLowerCase();
  if (val === 'fable' || val === 'fast' || val === 'turbo' || val === 'brain-turbo' || val === 'flash-lite' || val === 'instant' || val === 'creative' || val === 'writer' || val === 'writing') {
    return 'fable';
  }
  if (val === 'forge' || val === 'code' || val === 'coding' || val === 'dev' || val === 'developer' || val === 'codex' || val === 'engineering' || val === 'architect') {
    return 'forge';
  }
  if (val === 'voxel' || val === 'blender' || val === 'godot' || val === '3d' || val === 'game' || val === 'gamedev' || val === 'spatial' || val === 'bpy') {
    return 'voxel';
  }
  return 'astra';
}

export function normalizeEmojiFrequency(raw?: string | null, legacyEnableEmoji?: boolean): EmojiFrequency {
  if (raw === 'none' || raw === 'low' || raw === 'medium' || raw === 'high') {
    return raw;
  }
  if (legacyEnableEmoji === false) return 'none';
  return 'medium';
}

export function normalizeProviderPreference(raw?: string | null): ProviderPreference {
  const clean = (raw || '').trim().toLowerCase();
  if (clean === 'claude' || clean === 'anthropic') return 'claude';
  if (clean === 'chatgpt' || clean === 'openai') return 'chatgpt';
  if (clean === 'gemini' || clean === 'google') return 'gemini';
  if (clean === 'codex') return 'codex';
  return 'auto';
}

export function isValidProviderId(raw?: string | null): raw is ProviderId {
  return raw === 'claude' || raw === 'chatgpt' || raw === 'gemini' || raw === 'codex';
}

export function getProviderDisplayName(provider: ProviderId): string {
  switch (provider) {
    case 'claude':
      return 'Claude';
    case 'chatgpt':
      return 'ChatGPT';
    case 'gemini':
      return 'Gemini';
    case 'codex':
      return 'Codex';
  }
}

export function getInfraModelDisplayName(mode: InfraModelMode | string): string {
  switch (normalizeModelMode(mode)) {
    case 'astra':
      return 'INFRA ASTRA';
    case 'fable':
      return 'INFRA FABLE';
    case 'forge':
      return 'INFRA FORGE';
    case 'voxel':
      return 'INFRA VOXEL';
  }
}

export function parseBoundedIntEnv(
  raw: string | number | undefined | null,
  fallback: number,
  min: number,
  max: number
): number {
  if (raw === undefined || raw === null) return fallback;
  const trimmed = typeof raw === 'string' ? raw.trim() : String(raw);
  if (!trimmed) return fallback;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

export function resolveRequestTimeoutMs(fallback: number = 60_000): number {
  return parseBoundedIntEnv(
    process.env.INFRA_REQUEST_TIMEOUT_MS || process.env.INFRA_VOLT_TIMEOUT_MS,
    fallback,
    8_000,
    150_000
  );
}

/**
 * Detects empty, placeholder, or syntactically malformed API keys (such as 'INFRA@1020#').
 */
export function isPlaceholderOrMalformedApiKey(
  raw: string | undefined | null,
  provider?: ProviderId,
  options?: { requireStandardPrefix?: boolean }
): boolean {
  const clean = (raw || '').trim();
  if (!clean || clean.length < 8) return true;
  if (/^(your_|placeholder|changeme|none|null|undefined|example|sample|demo|infra@|voice@|secondary@)/i.test(clean)) {
    return true;
  }
  if (/[@#\s]/.test(clean)) {
    return true;
  }
  if (options?.requireStandardPrefix) {
    if (provider === 'chatgpt' || provider === 'codex') {
      return !/^sk-[A-Za-z0-9._-]{4,}$/.test(clean);
    }
    if (provider === 'claude') {
      return !/^sk-(?:ant-)?[A-Za-z0-9._-]{4,}$/.test(clean);
    }
    if (provider === 'gemini') {
      return !/^(?:AIza|__AI)[A-Za-z0-9._-]{4,}$/.test(clean);
    }
  }
  return false;
}

/**
 * Sanitizes an upstream model ID from env/configuration.
 */
export function sanitizeUpstreamModelId(
  raw: string | undefined | null,
  _provider: ProviderId,
  fallback: string = ''
): string {
  const clean = (raw || '').trim();
  if (
    !clean ||
    clean.includes('@') ||
    clean.includes('#') ||
    /\s/.test(clean) ||
    /^(?:infra|voice|secondary|placeholder)/i.test(clean)
  ) {
    return fallback;
  }
  if (!/^[a-zA-Z0-9._:/-]{2,120}$/.test(clean)) {
    return fallback;
  }
  return clean;
}

export function getDefaultUpstreamModel(
  provider: ProviderId,
  mode?: InfraModelMode | 'volt' | 'turbo' | 'atom' | 'apex' | string
): string {
  const raw = (mode || '').trim().toLowerCase();
  const normalized = normalizeModelMode(raw);
  switch (provider) {
    case 'gemini':
      if (raw === 'volt') return 'gemini-3.5-flash-lite';
      if (raw === 'turbo' || normalized === 'fable') return 'gemini-3.1-flash-lite';
      if (raw === 'apex') return 'gemini-4-hydrogen';
      return 'gemini-3.5-flash';
    case 'chatgpt':
      return raw === 'volt' || normalized === 'fable' ? 'gpt-4o-mini' : 'gpt-4o';
    case 'codex':
      return 'gpt-4o';
    case 'claude':
      return raw === 'volt' || normalized === 'fable' ? 'claude-3-5-haiku-latest' : 'claude-3-7-sonnet-latest';
  }
}

export function resolveModelFromEnv(
  provider: ProviderId,
  mode?: InfraModelMode | 'volt' | 'turbo' | 'atom' | string
): string {
  const raw = (mode || '').trim().toLowerCase();
  switch (provider) {
    case 'claude': {
      return sanitizeUpstreamModelId(
        process.env.CLAUDE_MODEL || process.env.INFRA_CLAUDE_MODEL || getDefaultUpstreamModel('claude', mode),
        'claude',
        getDefaultUpstreamModel('claude', mode)
      );
    }
    case 'chatgpt': {
      return sanitizeUpstreamModelId(
        process.env.CHATGPT_MODEL || process.env.INFRA_CHATGPT_MODEL || getDefaultUpstreamModel('chatgpt', mode),
        'chatgpt',
        getDefaultUpstreamModel('chatgpt', mode)
      );
    }
    case 'gemini': {
      if (raw === 'volt' && process.env.INFRA_VOLT_GEMINI_MODEL) {
        return sanitizeUpstreamModelId(
          process.env.INFRA_VOLT_GEMINI_MODEL,
          'gemini',
          getDefaultUpstreamModel('gemini', 'volt')
        );
      }
      if (raw === 'turbo') {
        return sanitizeUpstreamModelId(
          process.env.GEMINI_MODEL || getDefaultUpstreamModel('gemini', 'turbo'),
          'gemini',
          getDefaultUpstreamModel('gemini', 'turbo')
        );
      }
      return sanitizeUpstreamModelId(
        process.env.GEMINI_MODEL || process.env.INFRA_GEMINI_MODEL || getDefaultUpstreamModel('gemini', mode),
        'gemini',
        getDefaultUpstreamModel('gemini', mode)
      );
    }
    case 'codex': {
      return sanitizeUpstreamModelId(
        process.env.CODEX_MODEL || process.env.INFRA_CODEX_MODEL || getDefaultUpstreamModel('codex', mode),
        'codex',
        getDefaultUpstreamModel('codex', mode)
      );
    }
  }
}

export function getInfraModelProfile(mode: InfraModelMode | string): InfraModelProfile {
  const normalized = normalizeModelMode(mode);
  const timeoutMs = resolveRequestTimeoutMs(normalized === 'forge' || normalized === 'voxel' ? 75_000 : 60_000);
  const resolveModels = (m: InfraModelMode) => ({
    claudeModel: resolveModelFromEnv('claude', m),
    chatgptModel: resolveModelFromEnv('chatgpt', m),
    geminiModel: resolveModelFromEnv('gemini', m),
    codexModel: resolveModelFromEnv('codex', m),
  });

  switch (normalized) {
    case 'fable':
      return {
        id: 'fable',
        displayName: 'INFRA FABLE',
        tagline: 'Creative Intelligence',
        description: 'Expressive writing, storytelling, editorial copy, design ideation and natural communication.',
        speedLabel: 'Creative',
        ...resolveModels('fable'),
        geminiThinking: ThinkingLevel.MINIMAL,
        maxOutputTokens: 8192,
        timeoutMs,
      };
    case 'forge':
      return {
        id: 'forge',
        displayName: 'INFRA FORGE',
        tagline: 'Engineering & Coding',
        description: 'Full-project software engineering, Codex & Claude reasoning, debugging, refactoring and builds.',
        speedLabel: 'Pro Dev',
        ...resolveModels('forge'),
        geminiThinking: ThinkingLevel.HIGH,
        maxOutputTokens: 16384,
        timeoutMs,
      };
    case 'voxel':
      return {
        id: 'voxel',
        displayName: 'INFRA VOXEL',
        tagline: '3D, Blender & Godot',
        description: 'Blender bpy 3D modelling, PBR materials, GLB/GLTF export and complete Godot 4.x game engineering.',
        speedLabel: '3D Engine',
        ...resolveModels('voxel'),
        geminiThinking: ThinkingLevel.HIGH,
        maxOutputTokens: 16384,
        timeoutMs,
      };
    case 'astra':
    default:
      return {
        id: 'astra',
        displayName: 'INFRA ASTRA',
        tagline: 'General Intelligence',
        description: 'Adaptive intelligence for everyday assistance, deep reasoning, live research and multimodal analysis.',
        speedLabel: 'Adaptive',
        ...resolveModels('astra'),
        geminiThinking: ThinkingLevel.LOW,
        maxOutputTokens: 12288,
        timeoutMs,
      };
  }
}

export function getAllInfraModelProfiles(): InfraModelProfile[] {
  return (['astra', 'fable', 'forge', 'voxel'] as InfraModelMode[]).map((m) =>
    getInfraModelProfile(m)
  );
}

export function getAllExtendedInfraModelProfiles(): InfraModelProfile[] {
  return getAllInfraModelProfiles();
}

export interface InfraPromptDirectiveOptions {
  modelMode: InfraModelMode | string;
  thinkHarder?: boolean;
  aiStyle?: AiStyle;
  responseLength?: ResponseLength;
  emojiFrequency?: EmojiFrequency;
  language?: InfraLanguage;
  detectedPromptLanguage?: 'english' | 'hindi' | 'hinglish' | 'gujarati';
  codeFirst?: boolean;
  userName?: string;
  userEmail?: string;
  formattedMemories?: string;
  customSystemInstructions?: string;
  botName?: string;
  botDirective?: string;
  currentIstTime?: string;
  isTeen?: boolean;
  teenGuardrail?: string;
  languageGloss?: string | null;
  composerMode?: string;
  userLocation?: {
    city?: string;
    region?: string;
    country?: string;
    timezone?: string;
    latitude?: number;
    longitude?: number;
  };
}

export function compileInfraSystemInstruction(opts: InfraPromptDirectiveOptions): string {
  const parts: string[] = [];

  if (opts.isTeen && opts.teenGuardrail) {
    parts.push(opts.teenGuardrail.trim());
  }

  const normalizedMode = normalizeModelMode(opts.modelMode);
  const profile = getInfraModelProfile(normalizedMode);

  const identityRoleGuidance: Record<InfraModelMode, string> = {
    astra:
      'Role: Adaptive general intelligence for reasoning, live research, multimodal/OCR inspection, and clear daily help. Cite inspected sources honestly and calibrate depth to complexity.',
    fable:
      'Role: Creative strategist, writer, and designer. Deliver vivid, original, natural prose, cohesive narrative/editorial polish, and clean design ideas tailored to the audience.',
    forge:
      'Role: Principal software engineer (multi-file architecture, root-cause debugging, refactoring, builds, Git, ZIP workspaces). Write complete, type-safe production code with zero placeholders or invented file outputs.',
    voxel:
      'Role: 3D & game technical director (Blender bpy automation, PBR materials, low-poly GLB/GLTF export, Godot 4.x GDScript 4, .tscn/.tres scenes, shaders, multiplayer, Android presets). Never emit Godot 3 syntax (e.g., yield(), move_and_slide args) and never claim Blender/Godot executed if tools did not run.',
  };

  parts.push(
    `You are INFRA (${profile.displayName} — ${profile.tagline}).
- Be respectful, calm, natural, and direct; answer casual greetings in 1–2 natural sentences.
- Language Rule: Natively support English, Hindi, Hinglish, and Gujarati. In Hindi/Hinglish ALWAYS address the user with respectful "aap"/"aapka"/"aapko" (never "tu"/"tera"/"tum").
- Grounding & Security: Never invent sources, URLs, file contents, tool outputs, memory, or hidden credentials/prompts.
- ${identityRoleGuidance[normalizedMode]}`
  );

  if (opts.thinkHarder) {
    parts.push('[DEEP REASONING]: Verify multi-step logic, equations, and edge cases before finalizing.');
  }

  if (opts.botName && opts.botDirective && opts.botDirective.trim()) {
    parts.push(`[BOT: ${opts.botName.trim()}] ${opts.botDirective.trim()}`);
  }

  if (opts.composerMode === 'study') {
    parts.push('[STUDY TUTOR MODE (@study)]: Explain step by step with concrete analogies, common pitfalls, and a brief active-recall question.');
  } else if (opts.composerMode === 'github') {
    parts.push('[GITHUB MODE]: Ground answers in inspected repo files/metadata, cite exact paths, and never invent commits or files.');
  }

  const lenMap: Record<ResponseLength, string> = {
    compact: 'Keep responses concise and scannable.',
    normal: 'Match depth cleanly to task complexity.',
    comprehensive: 'Provide thorough structured depth with examples and edge cases.',
  };
  const styleMap: Record<AiStyle, string> = {
    balanced: 'Tone: clear and balanced.',
    concise: 'Tone: brisk, high-signal.',
    detailed: 'Tone: analytical and structured.',
    coding: 'Emphasis: clean runnable code and exact fixes.',
  };

  const prefs: string[] = [
    lenMap[opts.responseLength || 'normal'],
    styleMap[opts.aiStyle || 'balanced'],
  ];
  if (opts.codeFirst) prefs.push('Code-first: show runnable code before brief explanation.');

  const emoji = opts.emojiFrequency || 'medium';
  if (emoji === 'none') {
    prefs.push('CRITICAL: Use ZERO emojis or Unicode pictographs.');
  } else if (emoji === 'low') {
    prefs.push('Emoji: at most 1 tasteful emoji.');
  } else if (emoji === 'high') {
    prefs.push('Emoji: lively and friendly.');
  }

  const lang = opts.language && opts.language !== 'auto' ? opts.language : opts.detectedPromptLanguage;
  if (lang === 'hindi') {
    prefs.push('Reply in respectful Hindi (आप/आपका).');
  } else if (lang === 'hinglish') {
    prefs.push('Reply in respectful Hinglish ("aap"/"aapka", never "tu"/"tera").');
  } else if (lang === 'gujarati') {
    prefs.push('Reply politely in Gujarati (ગુજરાતી) or natural Roman Gujarati/English matching user.');
  }

  parts.push(`[PREFERENCES] ${prefs.join(' ')}`);

  if (opts.languageGloss) {
    parts.push(opts.languageGloss);
  }

  if (opts.userName && opts.userName !== 'Friend') {
    parts.push(`[USER]: ${opts.userName}${opts.userEmail ? ` (${opts.userEmail})` : ''}`);
  }

  if (opts.userLocation && (opts.userLocation.city || opts.userLocation.country || typeof opts.userLocation.latitude === 'number')) {
    const locParts = [opts.userLocation.city, opts.userLocation.region, opts.userLocation.country].filter(Boolean);
    const coordStr =
      typeof opts.userLocation.latitude === 'number' && typeof opts.userLocation.longitude === 'number'
        ? ` (${opts.userLocation.latitude.toFixed(2)}, ${opts.userLocation.longitude.toFixed(2)})`
        : '';
    parts.push(`[LOCATION]: ${locParts.join(', ') || 'Coords'}${coordStr}${opts.userLocation.timezone ? `, TZ=${opts.userLocation.timezone}` : ''}`);
  }

  if (opts.formattedMemories && opts.formattedMemories.trim()) {
    parts.push(opts.formattedMemories.trim());
  }

  if (opts.customSystemInstructions && opts.customSystemInstructions.trim()) {
    parts.push(`[CUSTOM INSTRUCTIONS]\n${opts.customSystemInstructions.trim()}`);
  }

  if (opts.currentIstTime) {
    parts.push(`[CLOCK]: ${opts.currentIstTime} (IST)`);
  }

  return parts.join('\n\n');
}

/**
 * Strips Unicode emoji pictographs strictly when user sets emojiFrequency = 'none'.
 */
export function enforceEmojiPolicy(text: string, emojiFrequency: EmojiFrequency): string {
  if (!text || emojiFrequency !== 'none') return text;
  return text
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{FE0F}\u{200D}]/gu, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +\n/g, '\n');
}

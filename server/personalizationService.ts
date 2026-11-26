import fs from 'fs';
import path from 'path';
import { UserPreferenceProfile } from '../src/types';
import { isSensitive } from '../src/services/memoryEngine';

export interface ExplicitPreferenceRule {
  id: string;
  rule: string;
  category: 'tone' | 'language' | 'formatting' | 'length' | 'workflow';
  updatedAt: string;
}

export interface PersistedUserPersonalization extends UserPreferenceProfile {
  uid: string;
  interactionCount: number;
  tone?: 'casual' | 'balanced' | 'formal';
  explicitRules: ExplicitPreferenceRule[];
}

export interface MemoryCommandResult {
  handled: boolean;
  action: 'saved' | 'updated' | 'forgotten' | 'blocked_sensitive' | 'none';
  replyMessage?: string;
  rule?: ExplicitPreferenceRule;
}

const DATA_DIR = path.join(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
const PERSONALIZATION_FILE = path.join(DATA_DIR, 'personalization_memories.json');

const store = new Map<string, PersistedUserPersonalization>();

const EXTRA_SECRET_PATTERNS: RegExp[] = [
  /\b(?:my\s+)?(?:password|passcode|pin|otp|cvv|ssn|aadhaar|pan\s+number|bank\s+account|secret\s+key|private\s+key|api\s+key|access\s+token|refresh\s+token)\s*(?:is|:|=|-)\s*\S+/i,
  /\b(?:sk-(?:proj-|live-)?[a-zA-Z0-9_-]{12,}|AIza[a-zA-Z0-9_-]{20,}|ghp_[a-zA-Z0-9]{20,}|xox[baprs]-[a-zA-Z0-9-]{10,})\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/i,
  /\b(?:\d{4}[ -]?){3}\d{4}\b/,
];

export function containsSensitiveSecret(text: string): boolean {
  if (!text) return false;
  if (isSensitive(text)) return true;
  return EXTRA_SECRET_PATTERNS.some((re) => re.test(text));
}

function createDefaultProfile(uid: string): PersistedUserPersonalization {
  return {
    uid,
    preferredLanguage: 'auto',
    responseLength: 'balanced',
    technicalLevel: 'intermediate',
    explanationStyle: 'direct',
    frequentlyUsedTools: ['Live Web Search', 'Code Sandbox'],
    ongoingProjectContext: '',
    tone: 'balanced',
    explicitRules: [],
    interactionCount: 0,
    updatedAt: new Date().toISOString(),
  };
}

function loadStore() {
  try {
    if (fs.existsSync(PERSONALIZATION_FILE)) {
      const raw = fs.readFileSync(PERSONALIZATION_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const [uid, value] of Object.entries(parsed)) {
          if (value && typeof value === 'object') {
            store.set(uid, {
              ...createDefaultProfile(uid),
              ...(value as Partial<PersistedUserPersonalization>),
              uid,
              explicitRules: Array.isArray((value as any).explicitRules)
                ? (value as any).explicitRules
                : [],
            });
          }
        }
      }
    }
  } catch (err) {
    console.warn('[PersonalizationService] Failed to load store:', err);
  }
}
loadStore();

function saveStore() {
  try {
    const out: Record<string, PersistedUserPersonalization> = {};
    for (const [uid, profile] of store.entries()) {
      out[uid] = profile;
    }
    fs.writeFileSync(PERSONALIZATION_FILE, JSON.stringify(out, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[PersonalizationService] Failed to persist store:', err);
  }
}

function normalizeUid(uid?: string | null): string {
  const clean = (uid || '').trim();
  return clean || 'anonymous';
}

export function getUserPersonalization(uid: string): PersistedUserPersonalization {
  const safeUid = normalizeUid(uid);
  const existing = store.get(safeUid);
  if (existing) {
    return {
      ...existing,
      explicitRules: [...existing.explicitRules],
      frequentlyUsedTools: [...existing.frequentlyUsedTools],
    };
  }
  const created = createDefaultProfile(safeUid);
  store.set(safeUid, created);
  saveStore();
  return {
    ...created,
    explicitRules: [],
    frequentlyUsedTools: [...created.frequentlyUsedTools],
  };
}

export function saveUserPersonalization(
  uid: string,
  updates: Partial<UserPreferenceProfile> & { tone?: 'casual' | 'balanced' | 'formal' }
): PersistedUserPersonalization {
  const safeUid = normalizeUid(uid);
  const current = getUserPersonalization(safeUid);

  const sanitizedRules: ExplicitPreferenceRule[] = Array.isArray(updates.explicitRules)
    ? updates.explicitRules
        .filter((r) => r && typeof r.rule === 'string' && r.rule.trim() && !containsSensitiveSecret(r.rule))
        .slice(-25)
        .map((r) => ({
          id: r.id || `pref_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          rule: r.rule.trim().slice(0, 260),
          category: r.category || 'workflow',
          updatedAt: r.updatedAt || new Date().toISOString(),
        }))
    : current.explicitRules;

  const nextProjectContext =
    typeof updates.ongoingProjectContext === 'string' && !containsSensitiveSecret(updates.ongoingProjectContext)
      ? updates.ongoingProjectContext.slice(0, 400)
      : current.ongoingProjectContext;

  const next: PersistedUserPersonalization = {
    ...current,
    preferredLanguage: updates.preferredLanguage ?? current.preferredLanguage,
    responseLength: updates.responseLength ?? current.responseLength,
    technicalLevel: updates.technicalLevel ?? current.technicalLevel,
    explanationStyle: updates.explanationStyle ?? current.explanationStyle,
    frequentlyUsedTools: Array.isArray(updates.frequentlyUsedTools)
      ? updates.frequentlyUsedTools.slice(0, 12)
      : current.frequentlyUsedTools,
    ongoingProjectContext: nextProjectContext,
    tone: updates.tone ?? current.tone,
    explicitRules: sanitizedRules,
    updatedAt: new Date().toISOString(),
  };

  store.set(safeUid, next);
  saveStore();
  return getUserPersonalization(safeUid);
}

export function resetUserPersonalization(uid: string): PersistedUserPersonalization {
  const safeUid = normalizeUid(uid);
  const fresh = createDefaultProfile(safeUid);
  store.set(safeUid, fresh);
  saveStore();
  return getUserPersonalization(safeUid);
}

export function deleteUserPersonalization(uid: string): void {
  const safeUid = normalizeUid(uid);
  store.delete(safeUid);
  saveStore();
}

function classifyRuleCategory(ruleText: string): ExplicitPreferenceRule['category'] {
  const lower = ruleText.toLowerCase();
  if (/\b(hindi|hinglish|gujarati|english|language|bhasha)\b/i.test(lower)) return 'language';
  if (/\b(short|concise|brief|compact|detailed|long|comprehensive|bullet|bullets)\b/i.test(lower)) return 'length';
  if (/\b(casual|formal|friendly|direct|professional|humor|emoji|no emoji|tone)\b/i.test(lower)) return 'tone';
  if (/\b(markdown|table|code first|comments|no comments|format|formatting|json)\b/i.test(lower)) return 'formatting';
  return 'workflow';
}

function applyRuleToStructuredFields(profile: PersistedUserPersonalization, ruleText: string) {
  const lower = ruleText.toLowerCase();
  if (/\bgujarati\b|[\u0A80-\u0AFF]/i.test(ruleText)) profile.preferredLanguage = 'gujarati';
  else if (/\bhinglish\b/i.test(lower)) profile.preferredLanguage = 'hinglish';
  else if (/\bhindi\b|[\u0900-\u097F]/i.test(ruleText)) profile.preferredLanguage = 'hindi';
  else if (/\benglish\b/i.test(lower)) profile.preferredLanguage = 'english';

  if (/\b(short|concise|brief|compact|tl;?dr)\b/i.test(lower)) profile.responseLength = 'compact';
  else if (/\b(detailed|comprehensive|in-depth|thorough)\b/i.test(lower)) profile.responseLength = 'detailed';

  if (/\b(step by step|step-by-step)\b/i.test(lower)) profile.explanationStyle = 'step_by_step';
  else if (/\b(example|examples first|code first)\b/i.test(lower)) profile.explanationStyle = 'examples_first';
  else if (/\b(direct|to the point)\b/i.test(lower)) profile.explanationStyle = 'direct';

  if (/\b(casual|friendly|bro|chill)\b/i.test(lower)) profile.tone = 'casual';
  else if (/\b(formal|strictly professional|corporate)\b/i.test(lower)) profile.tone = 'formal';
}

/**
 * Handles explicit user commands like:
 * - "Save this: ..."
 * - "Remember this: ..."
 * - "Use this preference: ..."
 * - "Update preference: ..."
 * - "Forget ..."
 * Never saves passwords, API keys, tokens, or sensitive PII.
 */
export function detectAndApplyMemoryCommand(uid: string, rawText: string): MemoryCommandResult {
  const safeUid = normalizeUid(uid);
  const trimmed = (rawText || '').trim();
  if (!trimmed) return { handled: false, action: 'none' };

  // 1. Check Forget / Remove commands
  const forgetMatch = trimmed.match(
    /^(?:please\s+)?(?:forget|remove|delete|clear)\s+(?:the\s+)?(?:preference|rule|memory)?\s*(?:about|for|that)?\s*[:\-]?\s*(.+)$/i
  );
  if (forgetMatch && forgetMatch[1]) {
    const query = forgetMatch[1].trim().toLowerCase();
    const profile = getUserPersonalization(safeUid);
    const beforeCount = profile.explicitRules.length;
    profile.explicitRules = profile.explicitRules.filter(
      (r) => !r.rule.toLowerCase().includes(query) && !query.includes(r.rule.toLowerCase().slice(0, 18))
    );
    if (profile.explicitRules.length < beforeCount) {
      profile.updatedAt = new Date().toISOString();
      store.set(safeUid, profile);
      saveStore();
      return {
        handled: true,
        action: 'forgotten',
        replyMessage: `Done — I removed that saved preference from your private memory.`,
      };
    }
  }

  // 2. Check explicit Save / Remember / Use preference / Language directive commands
  const savePatterns: RegExp[] = [
    /^(?:please\s+)?(?:save\s+this(?:\s+preference)?|remember\s+this(?:\s+preference)?|use\s+this\s+preference|update\s+(?:my\s+)?preference(?:\s+to)?|always\s+use\s+this\s+style)\s*[:\-–]?\s*(.+)$/i,
    /^(?:please\s+)?remember\s+that\s+(.+)$/i,
    /^((?:please\s+)?(?:always\s+)?(?:reply|respond|answer|write|speak|talk)\s+(?:to\s+me\s+)?in\s+(?:gujarati|hindi|hinglish|english)(?:\b.*)?)$/i,
  ];

  for (const pattern of savePatterns) {
    const match = trimmed.match(pattern);
    if (match && match[1]) {
      const candidate = match[1].trim().replace(/^["']|["']$/g, '').trim();
      if (!candidate || candidate.length < 3) continue;

      if (containsSensitiveSecret(candidate) || containsSensitiveSecret(trimmed)) {
        return {
          handled: true,
          action: 'blocked_sensitive',
          replyMessage:
            "I won't save passwords, API keys, tokens, or sensitive personal secrets in memory. Please keep credentials secure outside chat memory.",
        };
      }

      const profile = getUserPersonalization(safeUid);
      const category = classifyRuleCategory(candidate);
      const now = new Date().toISOString();

      // Update/replace existing rule in same category if user is correcting language/length/tone
      let action: 'saved' | 'updated' = 'saved';
      if (category === 'language' || category === 'length' || category === 'tone') {
        const idx = profile.explicitRules.findIndex((r) => r.category === category);
        if (idx >= 0) {
          profile.explicitRules[idx] = {
            ...profile.explicitRules[idx],
            rule: candidate.slice(0, 260),
            updatedAt: now,
          };
          action = 'updated';
        }
      }

      const newRule: ExplicitPreferenceRule = {
        id: `pref_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        rule: candidate.slice(0, 260),
        category,
        updatedAt: now,
      };

      if (action === 'saved') {
        // Avoid duplicates
        const dupIdx = profile.explicitRules.findIndex(
          (r) => r.rule.toLowerCase() === candidate.toLowerCase()
        );
        if (dupIdx >= 0) {
          profile.explicitRules[dupIdx].updatedAt = now;
          action = 'updated';
        } else {
          profile.explicitRules.push(newRule);
          if (profile.explicitRules.length > 25) {
            profile.explicitRules = profile.explicitRules.slice(-25);
          }
        }
      }

      applyRuleToStructuredFields(profile, candidate);
      profile.updatedAt = now;
      store.set(safeUid, profile);
      saveStore();

      return {
        handled: true,
        action,
        rule: newRule,
        replyMessage:
          action === 'updated'
            ? `Updated your private preference: "${newRule.rule}".`
            : `Saved to your private memory: "${newRule.rule}". I'll apply this in future conversations.`,
      };
    }
  }

  return { handled: false, action: 'none' };
}

/**
 * Passively learns safe communication comfort signals (never secrets, passwords, or PII).
 */
export function learnFromInteraction(uid: string, userText: string): PersistedUserPersonalization {
  const safeUid = normalizeUid(uid);
  const profile = getUserPersonalization(safeUid);
  const text = (userText || '').trim();
  if (!text || containsSensitiveSecret(text)) {
    return profile;
  }

  profile.interactionCount = (profile.interactionCount || 0) + 1;

  // Adapt language automatically if set to auto or clearly requested
  if (/[\u0A80-\u0AFF]/.test(text) && profile.preferredLanguage === 'auto') {
    profile.preferredLanguage = 'gujarati';
  } else if (
    /\b(kem\s*chho|majama|tamne|mane|shun|karvu|lakho|banavo|samjhao|gujarati|chhe|nathi|aavjo|tamaro|maro)\b/i.test(text) &&
    profile.preferredLanguage === 'auto'
  ) {
    profile.preferredLanguage = 'gujarati';
  } else if (/[\u0900-\u097F]/.test(text) && profile.preferredLanguage === 'auto') {
    profile.preferredLanguage = 'hindi';
  } else if (
    /\b(kya|kaise|kyu|kyon|bhai|yaar|batao|samjhao|chahiye|nahi|haan|theek|karna|mujhe|muje|banana|banao|mera|meri|hum|aap|tum|hai|hain|hoon|hu|karo|sakta|sakti|kaunsa|kaunsi)\b/i.test(text) &&
    profile.preferredLanguage === 'auto'
  ) {
    profile.preferredLanguage = 'hinglish';
  }

  // Adapt length comfort cues
  if (/\b(keep it short|tl;dr|short answer|in short|briefly)\b/i.test(text)) {
    profile.responseLength = 'compact';
  } else if (/\b(explain in detail|deep dive|step by step guide|comprehensive)\b/i.test(text)) {
    profile.responseLength = 'detailed';
  }

  // Adapt technical depth from vocabulary
  if (/\b(kubernetes|ast|mutex|websocket|eigenvalue|latency|sharding|backpropagation|quantization)\b/i.test(text)) {
    profile.technicalLevel = 'advanced';
  }

  profile.updatedAt = new Date().toISOString();
  store.set(safeUid, profile);
  saveStore();
  return profile;
}

export function buildPersonalizationPromptBlock(uid: string): string {
  const p = getUserPersonalization(uid);
  const customLines: string[] = [];

  const hasExplicitLangRule = p.explicitRules.some((r) => r.category === 'language');
  if (hasExplicitLangRule && p.preferredLanguage !== 'auto') {
    if (p.preferredLanguage === 'hinglish') {
      customLines.push('- Language preference: Reply clearly in Hinglish or simple English.');
    } else if (p.preferredLanguage === 'hindi') {
      customLines.push('- Language preference: Reply in natural Hindi.');
    } else if (p.preferredLanguage === 'gujarati') {
      customLines.push('- Language preference: Reply naturally in Gujarati (ગુજરાતી) or clear Roman Gujarati when asked.');
    } else {
      customLines.push(`- Preferred Language: ${p.preferredLanguage}`);
    }
  }

  if (p.responseLength !== 'balanced') customLines.push(`- Response Length: ${p.responseLength}`);
  if (p.technicalLevel !== 'intermediate') customLines.push(`- Technical Depth: ${p.technicalLevel}`);
  if (p.explanationStyle !== 'direct') customLines.push(`- Explanation Style: ${p.explanationStyle}`);
  if (p.tone && p.tone !== 'balanced') customLines.push(`- Tone: ${p.tone}`);
  if (p.ongoingProjectContext) customLines.push(`- Active Project Context: ${p.ongoingProjectContext}`);

  if (p.explicitRules.length > 0) {
    customLines.push(`- Explicit User Preferences:`);
    for (const r of p.explicitRules.slice(-10)) {
      customLines.push(`  • (${r.category}) ${r.rule}`);
    }
  }

  if (customLines.length === 0) return '';
  return `[USER PREFERENCES]\n${customLines.join('\n')}`;
}

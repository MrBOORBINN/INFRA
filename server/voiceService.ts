import { GoogleGenAI } from "@google/genai";
import { resolveGeminiApiKeySafe } from "./modelRegistry";
import { resolveVoiceOpenAIConfig } from "./liveVoiceBridge";
import { redactSecrets } from "./safetyEngine";

export type VoiceProviderId = "gemini" | "openai";
export type VoiceGenderTag = "masculine" | "feminine" | "neutral";

export interface VoiceCatalogOption {
  id: string;
  voiceName: string;
  provider: VoiceProviderId;
  providerLabel: string;
  label: string;
  gender: VoiceGenderTag;
  nature: string;
  description: string;
}

const GEMINI_TTS_MODEL = "gemini-3.8-flash-lite-tts";

// Verified Gemini prebuilt voices (gemini_api/references/speech_and_audio.md)
const GEMINI_VOICES: VoiceCatalogOption[] = [
  {
    id: "gemini:Puck",
    voiceName: "Puck",
    provider: "gemini",
    providerLabel: "Gemini Voice",
    label: "Puck",
    gender: "masculine",
    nature: "Bright & Energetic",
    description: "Upbeat, responsive tone suited for quick answers and brainstorming.",
  },
  {
    id: "gemini:Charon",
    voiceName: "Charon",
    provider: "gemini",
    providerLabel: "Gemini Voice",
    label: "Charon",
    gender: "masculine",
    nature: "Deep & Informative",
    description: "Clear, authoritative narration for research summaries and technical depth.",
  },
  {
    id: "gemini:Fenrir",
    voiceName: "Fenrir",
    provider: "gemini",
    providerLabel: "Gemini Voice",
    label: "Fenrir",
    gender: "masculine",
    nature: "Grounded & Warm",
    description: "Steady, composed cadence built for coding walk-throughs and explanations.",
  },
  {
    id: "gemini:Kore",
    voiceName: "Kore",
    provider: "gemini",
    providerLabel: "Gemini Voice",
    label: "Kore",
    gender: "feminine",
    nature: "Warm & Balanced",
    description: "Natural, approachable tone tuned for everyday conversation.",
  },
  {
    id: "gemini:Zephyr",
    voiceName: "Zephyr",
    provider: "gemini",
    providerLabel: "Gemini Voice",
    label: "Zephyr",
    gender: "feminine",
    nature: "Clear & Crisp",
    description: "Clean, articulate pacing for guided learning and live voice chat.",
  },
];

// Official OpenAI Audio/TTS voices (only exposed when OpenAI key is configured)
const OPENAI_VOICES: VoiceCatalogOption[] = [
  {
    id: "openai:onyx",
    voiceName: "onyx",
    provider: "openai",
    providerLabel: "OpenAI Voice",
    label: "Onyx",
    gender: "masculine",
    nature: "Authoritative & Crisp",
    description: "Deep studio cadence for structured briefings and technical readouts.",
  },
  {
    id: "openai:echo",
    voiceName: "echo",
    provider: "openai",
    providerLabel: "OpenAI Voice",
    label: "Echo",
    gender: "masculine",
    nature: "Deep & Steady",
    description: "Calm, resonant voice with consistent phrasing.",
  },
  {
    id: "openai:ash",
    voiceName: "ash",
    provider: "openai",
    providerLabel: "OpenAI Voice",
    label: "Ash",
    gender: "masculine",
    nature: "Direct & Calm",
    description: "Concise, neutral-masculine delivery for focused work.",
  },
  {
    id: "openai:nova",
    voiceName: "nova",
    provider: "openai",
    providerLabel: "OpenAI Voice",
    label: "Nova",
    gender: "feminine",
    nature: "Energetic & Natural",
    description: "Friendly, engaging voice suited for fast dialogue.",
  },
  {
    id: "openai:shimmer",
    voiceName: "shimmer",
    provider: "openai",
    providerLabel: "OpenAI Voice",
    label: "Shimmer",
    gender: "feminine",
    nature: "Clear & Friendly",
    description: "Bright, crisp articulation for study and step-by-step instructions.",
  },
  {
    id: "openai:coral",
    voiceName: "coral",
    provider: "openai",
    providerLabel: "OpenAI Voice",
    label: "Coral",
    gender: "feminine",
    nature: "Warm & Expressive",
    description: "Conversational clarity with natural emphasis.",
  },
  {
    id: "openai:alloy",
    voiceName: "alloy",
    provider: "openai",
    providerLabel: "OpenAI Voice",
    label: "Alloy",
    gender: "neutral",
    nature: "Warm & Balanced",
    description: "Even-tempered general assistant voice.",
  },
  {
    id: "openai:sage",
    voiceName: "sage",
    provider: "openai",
    providerLabel: "OpenAI Voice",
    label: "Sage",
    gender: "neutral",
    nature: "Measured & Thoughtful",
    description: "Deliberate pacing for analysis and reading.",
  },
  {
    id: "openai:fable",
    voiceName: "fable",
    provider: "openai",
    providerLabel: "OpenAI Voice",
    label: "Fable",
    gender: "neutral",
    nature: "Expressive & Storytelling",
    description: "Dynamic narration style for creative explanations.",
  },
];

let cachedGeminiKey: string | null = null;
let cachedTtsAi: GoogleGenAI | null = null;

function getGeminiTtsClient(apiKey: string): GoogleGenAI {
  if (!cachedTtsAi || cachedGeminiKey !== apiKey) {
    cachedGeminiKey = apiKey;
    cachedTtsAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        apiVersion: "v1beta",
        headers: { "User-Agent": "aistudio-build" },
      },
    });
  }
  return cachedTtsAi;
}

export function getVoiceCatalog(uid?: string): {
  providers: { geminiConfigured: boolean; openaiConfigured: boolean };
  voices: VoiceCatalogOption[];
  defaultVoiceId: string;
} {
  const geminiConfigured = Boolean(resolveGeminiApiKeySafe());
  const openaiConfig = resolveVoiceOpenAIConfig(uid);
  const openaiConfigured = Boolean(openaiConfig.apiKey);

  const voices: VoiceCatalogOption[] = [];
  if (geminiConfigured) voices.push(...GEMINI_VOICES);
  if (openaiConfigured) voices.push(...OPENAI_VOICES);

  const defaultVoiceId = voices[0]?.id || "";
  return {
    providers: { geminiConfigured, openaiConfigured },
    voices,
    defaultVoiceId,
  };
}

export function resolveVoiceOption(voiceId: string | undefined, uid?: string): VoiceCatalogOption | null {
  const { voices } = getVoiceCatalog(uid);
  if (voices.length === 0) return null;
  if (!voiceId) return voices[0];

  const clean = voiceId.trim().toLowerCase();
  const exact = voices.find((v) => v.id.toLowerCase() === clean);
  if (exact) return exact;

  const byName = voices.find((v) => v.voiceName.toLowerCase() === clean);
  if (byName) return byName;

  // Map legacy labels smoothly to the nearest configured provider voice if available
  return voices[0];
}

export async function synthesizeVoiceSpeech(params: {
  uid?: string;
  voiceId?: string;
  text: string;
  speed?: number;
}): Promise<
  | { ok: true; audioBase64: string; mimeType: string; voice: VoiceCatalogOption }
  | { ok: false; code: string; status: number; message: string }
> {
  const cleanText = String(params.text || "").trim().slice(0, 1200);
  if (!cleanText) {
    return { ok: false, code: "INVALID_TEXT", status: 400, message: "Text is required for voice synthesis." };
  }

  const catalog = getVoiceCatalog(params.uid);
  if (catalog.voices.length === 0) {
    return {
      ok: false,
      code: "VOICE_PROVIDER_UNCONFIGURED",
      status: 503,
      message: "No cloud voice provider API key (Gemini or OpenAI) is configured on the server.",
    };
  }

  const selected = resolveVoiceOption(params.voiceId, params.uid);
  if (!selected) {
    return {
      ok: false,
      code: "VOICE_UNAVAILABLE",
      status: 400,
      message: "Requested voice is unavailable for the currently active providers.",
    };
  }

  if (selected.provider === "gemini") {
    const geminiKey = resolveGeminiApiKeySafe();
    if (!geminiKey) {
      return {
        ok: false,
        code: "VOICE_PROVIDER_UNCONFIGURED",
        status: 503,
        message: "Gemini API key is not configured for Gemini TTS.",
      };
    }

    try {
      const ttsAi = getGeminiTtsClient(geminiKey);
      const response = await ttsAi.models.generateContent({
        model: GEMINI_TTS_MODEL,
        contents: cleanText,
        config: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: selected.voiceName },
            },
          },
        },
      });

      const part = response?.candidates?.[0]?.content?.parts?.[0];
      const audioBase64 = part?.inlineData?.data;
      const mimeType = part?.inlineData?.mimeType || "audio/wav";
      if (!audioBase64) {
        return {
          ok: false,
          code: "TTS_EMPTY_RESPONSE",
          status: 502,
          message: "Gemini TTS returned no audio payload.",
        };
      }
      return { ok: true, audioBase64, mimeType, voice: selected };
    } catch (err: any) {
      const safeErr = redactSecrets(String(err?.message || err || "Gemini TTS failed"));
      return {
        ok: false,
        code: "TTS_SYNTHESIS_FAILED",
        status: 502,
        message: `Gemini voice preview failed: ${safeErr}`,
      };
    }
  }

  // OpenAI TTS path (only reached when OpenAI key is configured)
  const openaiConfig = resolveVoiceOpenAIConfig(params.uid);
  if (!openaiConfig.apiKey) {
    return {
      ok: false,
      code: "VOICE_PROVIDER_UNCONFIGURED",
      status: 503,
      message: "OpenAI API key is not configured for OpenAI voice synthesis.",
    };
  }

  const clampedSpeed = Math.min(1.5, Math.max(0.75, Number(params.speed) || 1.0));
  try {
    const resp = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${openaiConfig.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-4o-mini-tts",
        voice: selected.voiceName,
        input: cleanText,
        speed: clampedSpeed,
        response_format: "mp3",
      }),
      signal: AbortSignal.timeout(15_000),
    });

    if (!resp.ok) {
      const errTxt = redactSecrets(await resp.text().catch(() => ""));
      return {
        ok: false,
        code: "TTS_SYNTHESIS_FAILED",
        status: 502,
        message: `OpenAI voice synthesis failed (${resp.status}): ${errTxt.slice(0, 160)}`,
      };
    }

    const buf = Buffer.from(await resp.arrayBuffer());
    return {
      ok: true,
      audioBase64: buf.toString("base64"),
      mimeType: "audio/mpeg",
      voice: selected,
    };
  } catch (err: any) {
    return {
      ok: false,
      code: "TTS_SYNTHESIS_FAILED",
      status: 502,
      message: `OpenAI voice synthesis failed: ${redactSecrets(String(err?.message || "Network error"))}`,
    };
  }
}

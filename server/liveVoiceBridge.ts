import { WebSocket } from "ws";
import { GoogleGenAI, Modality } from "@google/genai";
import { resamplePcm16 } from "../src/utils/audioPcm";
import { ServerAgePolicy, TEEN_SAFETY_SYSTEM_INSTRUCTION } from "./agePolicy";
import { evaluateInputSafety, redactSecrets } from "./safetyEngine";
import { isPlaceholderOrMalformedApiKey, sanitizeUpstreamModelId } from "./infraConfig";
import { resolveGeminiApiKeySafe, resolveOpenAIApiKeySafe } from "./modelRegistry";
import { resolveEffectiveProviderAuth } from "./aiConnectionsService";

export const GEMINI_LIVE_DEFAULT_MODEL = "gemini-3.8-live";

export function sanitizeGeminiVoiceModelId(raw?: string | null): string {
  const stripped = (raw || "").trim().replace(/^models\//i, "");
  const clean = sanitizeUpstreamModelId(stripped, "gemini", "");
  if (!clean) return "";
  if (!/^gemini-[a-zA-Z0-9._-]{2,100}$/i.test(clean)) return "";
  // Reject deprecated Gemini 1.x / 2.0 / 2.5 models per Gemini API Live specification
  if (/^gemini-(?:1\.|2\.0|2\.5)/i.test(clean)) return "";
  return clean;
}

export function resolveGeminiVoiceAttempts(
  primaryRaw: string | undefined | null = process.env.GEMINI_VOICE_MODEL,
  fallbackRaw: string | undefined | null = process.env.GEMINI_VOICE_FALLBACK_MODEL
): {
  attempts: Array<{ model: string; apiVersion: "v1beta" | "v1alpha" }>;
  ignoredEnvVars: string[];
} {
  const ignoredEnvVars: string[] = [];
  const rawPrimary = (primaryRaw || "").trim();
  const rawFallback = (fallbackRaw || "").trim();

  const validPrimary = sanitizeGeminiVoiceModelId(rawPrimary);
  if (rawPrimary && !validPrimary) ignoredEnvVars.push("GEMINI_VOICE_MODEL");

  const validFallback = sanitizeGeminiVoiceModelId(rawFallback);
  if (rawFallback && !validFallback) ignoredEnvVars.push("GEMINI_VOICE_FALLBACK_MODEL");

  const seen = new Set<string>();
  const attempts: Array<{ model: string; apiVersion: "v1beta" | "v1alpha" }> = [];
  const addAttempt = (model: string) => {
    if (!model || seen.has(model)) return;
    seen.add(model);
    attempts.push({ model, apiVersion: "v1beta" });
  };

  if (validPrimary) addAttempt(validPrimary);
  if (validFallback) addAttempt(validFallback);
  addAttempt(GEMINI_LIVE_DEFAULT_MODEL);

  return { attempts, ignoredEnvVars };
}

export function sanitizeOpenAIRealtimeModelId(raw?: string | null): string {
  const clean = sanitizeUpstreamModelId(raw, "chatgpt", "");
  if (!clean) return "";
  if (!/^(?:gpt-|o[1-9]|realtime)/i.test(clean)) return "";
  return clean;
}

export function sanitizeOpenAITranscribeModelId(raw?: string | null): string {
  const clean = sanitizeUpstreamModelId(raw, "chatgpt", "");
  if (!clean) return "";
  if (!/^(?:whisper-|gpt-4o.*transcribe)/i.test(clean)) return "";
  return clean;
}

export interface ResolvedVoiceOpenAIConfig {
  apiKey: string;
  models: Array<{ model: string; betaHeader: boolean }>;
  transcribeModel: string;
  ignoredEnvVars: string[];
}

export function resolveVoiceOpenAIConfig(uid?: string): ResolvedVoiceOpenAIConfig {
  const ignoredEnvVars: string[] = [];
  let candidateKey = resolveOpenAIApiKeySafe();

  if (uid && uid !== "voice-guest") {
    const userAuth = resolveEffectiveProviderAuth(uid, "chatgpt");
    if (userAuth.enabled && !userAuth.baseUrl && userAuth.apiKey) {
      candidateKey = userAuth.apiKey;
    }
  }

  const validKey = isPlaceholderOrMalformedApiKey(candidateKey, "chatgpt", {
    requireStandardPrefix: true,
  })
    ? ""
    : candidateKey.trim();

  const rawPrimary = (process.env.OPENAI_VOICE_MODEL || "").trim();
  const rawFallback = (process.env.OPENAI_VOICE_FALLBACK_MODEL || "").trim();
  const rawTranscribe = (process.env.OPENAI_VOICE_TRANSCRIBE_MODEL || "").trim();

  const validPrimary = sanitizeOpenAIRealtimeModelId(rawPrimary);
  if (rawPrimary && !validPrimary) ignoredEnvVars.push("OPENAI_VOICE_MODEL");

  const validFallback = sanitizeOpenAIRealtimeModelId(rawFallback);
  if (rawFallback && !validFallback) ignoredEnvVars.push("OPENAI_VOICE_FALLBACK_MODEL");

  const transcribeModel = sanitizeOpenAITranscribeModelId(rawTranscribe);
  if (rawTranscribe && !transcribeModel) ignoredEnvVars.push("OPENAI_VOICE_TRANSCRIBE_MODEL");

  if (!validKey) {
    return {
      apiKey: "",
      models: [],
      transcribeModel,
      ignoredEnvVars,
    };
  }

  const models: Array<{ model: string; betaHeader: boolean }> = [];
  const seen = new Set<string>();
  const addModel = (model: string, betaHeader: boolean) => {
    if (!model || seen.has(model)) return;
    seen.add(model);
    models.push({ model, betaHeader });
  };

  if (validPrimary) {
    addModel(validPrimary, /preview/i.test(validPrimary));
  }
  if (validFallback) {
    addModel(validFallback, true);
  }
  if (models.length === 0) {
    addModel("gpt-realtime", false);
  }

  return {
    apiKey: validKey,
    models,
    transcribeModel,
    ignoredEnvVars,
  };
}

export type VoiceLanguageMode = "auto" | "hindi" | "english";

export interface VoiceTurn {
  role: "user" | "assistant";
  text: string;
}

export interface LiveVoiceSessionOptions {
  clientWs: WebSocket;
  uid?: string;
  userDisplayName?: string;
  languageMode: VoiceLanguageMode;
  agePolicy: ServerAgePolicy;
  initialHistory?: VoiceTurn[];
  onCloseCleanup?: () => void;
}

export function buildLiveVoiceInstructions(
  userDisplayName: string,
  languageMode: VoiceLanguageMode,
  agePolicy: ServerAgePolicy,
  history: VoiceTurn[] = []
): string {
  const langDirective =
    languageMode === "hindi"
      ? "Speak primarily in natural, warm conversational Hindi (Devanagari or natural spoken Hindi), while smoothly understanding English or Hinglish words the user mixes in."
      : languageMode === "english"
      ? "Speak in clear, natural conversational English, while still understanding if the user mixes Hindi or Hinglish phrases."
      : "Fluently understand and respond in English, Hindi, or Hinglish—matching whichever language or blend the user speaks in each turn.";

  let instructions = [
    `You are INFRA, a real-time conversational AI voice assistant speaking with ${userDisplayName || "the user"}.`,
    `Voice style: Warm, concise, natural, emotionally intelligent, and direct (typically 1-3 spoken sentences unless detailed explanation is requested). Never read markdown symbols aloud.`,
    `Language support: ${langDirective}`,
    `Identity rule: Represent INFRA transparently without inventing unverified attribution claims.`,
  ].join("\n");

  if (agePolicy.teenSafetyMode) {
    instructions += `\n\n${TEEN_SAFETY_SYSTEM_INSTRUCTION}`;
  }

  if (history.length > 0) {
    const recentTurns = history
      .slice(-12)
      .map((t) => `${t.role === "user" ? "User" : "INFRA"}: ${t.text}`)
      .join("\n");
    instructions += `\n\n[CONVERSATION CONTEXT TO PRESERVE]\n${recentTurns}`;
  }

  return instructions;
}

export class LiveVoiceBridge {
  private clientWs: WebSocket;
  private uid: string;
  private userDisplayName: string;
  private languageMode: VoiceLanguageMode;
  private agePolicy: ServerAgePolicy;
  private history: VoiceTurn[];
  private onCloseCleanup?: () => void;

  private activeProvider: "gemini" | "openai" | null = null;
  private geminiSession: any = null;
  private openaiWs: WebSocket | null = null;
  private openaiUsesGaSchema = false;
  private isClosed = false;
  private switchedToFallback = false;
  private connectingFallback = false;

  // Buffers to assemble full turns for context preservation across provider switches
  private currentUserTurnText = "";
  private currentAssistantTurnText = "";

  constructor(options: LiveVoiceSessionOptions) {
    this.clientWs = options.clientWs;
    this.uid = options.uid || "voice-guest";
    this.userDisplayName = options.userDisplayName || "Friend";
    this.languageMode = options.languageMode || "auto";
    this.agePolicy = options.agePolicy;
    this.history = Array.isArray(options.initialHistory) ? [...options.initialHistory] : [];
    this.onCloseCleanup = options.onCloseCleanup;
  }

  private safeSendToClient(payload: Record<string, unknown>) {
    if (this.isClosed || this.clientWs.readyState !== WebSocket.OPEN) return;
    try {
      this.clientWs.send(JSON.stringify(payload));
    } catch {
      // Ignore send errors on closing socket
    }
  }

  private commitBufferedTurns() {
    if (this.currentUserTurnText.trim()) {
      this.history.push({ role: "user", text: this.currentUserTurnText.trim() });
      this.currentUserTurnText = "";
    }
    if (this.currentAssistantTurnText.trim()) {
      this.history.push({ role: "assistant", text: this.currentAssistantTurnText.trim() });
      this.currentAssistantTurnText = "";
    }
    if (this.history.length > 24) {
      this.history = this.history.slice(-24);
    }
  }

  public async start(): Promise<void> {
    const geminiApiKey = resolveGeminiApiKeySafe();
    const openaiConfig = resolveVoiceOpenAIConfig(this.uid);

    if (!geminiApiKey && !openaiConfig.apiKey) {
      this.safeSendToClient({
        type: "error",
        code: "VOICE_UNAVAILABLE",
        message: "Live voice requires a valid server GEMINI_API_KEY or connected OpenAI API key.",
      });
      this.close(4002, "Voice providers unconfigured");
      return;
    }

    if (geminiApiKey) {
      const ok = await this.connectGemini(geminiApiKey);
      if (ok) return;
    }

    if (this.isClosed || this.switchedToFallback || this.connectingFallback) return;

    if (openaiConfig.apiKey && openaiConfig.models.length > 0) {
      await this.activateOpenAIFallback(openaiConfig, "Gemini Live API unavailable");
    } else {
      this.safeSendToClient({
        type: "error",
        code: "VOICE_CONNECTION_FAILED",
        message: "Unable to connect to live voice provider. Check server voice credentials or AI Connections.",
      });
      this.close(1011, "Voice provider connection failed");
    }
  }

  private async connectGemini(geminiApiKey: string): Promise<boolean> {
    const systemInstruction = buildLiveVoiceInstructions(
      this.userDisplayName,
      this.languageMode,
      this.agePolicy,
      this.history
    );

    const { attempts, ignoredEnvVars } = resolveGeminiVoiceAttempts();
    if (ignoredEnvVars.length > 0) {
      console.warn(
        `[LiveVoice] Ignoring malformed ${ignoredEnvVars.join(", ")} env configuration; using ${attempts
          .map((a) => a.model)
          .join(", ")}.`
      );
    }

    for (const attempt of attempts) {
      if (this.isClosed) return false;
      let sessionOpened = false;
      let failedBeforeReady = false;

      try {
        const ai = new GoogleGenAI({
          apiKey: geminiApiKey,
          httpOptions: {
            apiVersion: attempt.apiVersion,
            headers: { "User-Agent": "aistudio-build" },
          },
        });

        const session = await ai.live.connect({
          model: attempt.model,
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: "Zephyr" },
              },
            },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            systemInstruction,
          },
          callbacks: {
            onopen: () => {
              if (this.isClosed) return;
              sessionOpened = true;
              this.activeProvider = "gemini";
            },
            onmessage: (message: any) => {
              if (this.isClosed) return;
              this.handleGeminiMessage(message);
            },
            onerror: (err: any) => {
              if (!sessionOpened || !this.activeProvider) {
                failedBeforeReady = true;
                return;
              }
              console.warn(
                `[LiveVoice] Gemini Live stream error (${attempt.model} @ ${attempt.apiVersion}):`,
                redactSecrets(String(err?.message || err || "Unknown error"))
              );
              if (!this.isClosed && !this.switchedToFallback) {
                void this.triggerFallback("Gemini Live stream error");
              }
            },
            onclose: (evt: any) => {
              if (!sessionOpened || failedBeforeReady) return;
              if (!this.isClosed && !this.switchedToFallback && this.activeProvider === "gemini") {
                console.warn(
                  "[LiveVoice] Gemini Live closed unexpectedly, switching to fallback:",
                  redactSecrets(String(evt?.reason || evt?.code || "closed"))
                );
                void this.triggerFallback("Gemini Live connection closed");
              }
            },
          },
        });

        if (this.isClosed) {
          try {
            session.close?.();
          } catch {}
          return false;
        }

        this.geminiSession = session;
        this.activeProvider = "gemini";
        this.safeSendToClient({
          type: "provider_ready",
          provider: "gemini",
          model: attempt.model,
          fallback: false,
        });
        return true;
      } catch (err: any) {
        console.warn(
          `[LiveVoice] Gemini Live attempt failed (${attempt.model} @ ${attempt.apiVersion}):`,
          redactSecrets(String(err?.message || err || "Connection failed"))
        );
        this.geminiSession = null;
        this.activeProvider = null;
      }
    }

    return false;
  }

  private handleGeminiMessage(message: any) {
    const serverContent = message?.serverContent;
    if (!serverContent) return;

    if (serverContent.interrupted) {
      this.commitBufferedTurns();
      this.safeSendToClient({ type: "interrupted", provider: "gemini" });
    }

    if (serverContent.inputTranscription?.text) {
      const chunk = serverContent.inputTranscription.text;
      this.currentUserTurnText += chunk;
      this.safeSendToClient({
        type: "user_transcript",
        text: this.currentUserTurnText,
        delta: chunk,
        isFinal: false,
        provider: "gemini",
      });
    }

    if (serverContent.outputTranscription?.text) {
      const chunk = serverContent.outputTranscription.text;
      this.currentAssistantTurnText += chunk;
      this.safeSendToClient({
        type: "assistant_transcript",
        text: this.currentAssistantTurnText,
        delta: chunk,
        isFinal: false,
        provider: "gemini",
      });
    }

    const parts = serverContent.modelTurn?.parts;
    if (Array.isArray(parts)) {
      for (const part of parts) {
        if (part?.inlineData?.data) {
          this.safeSendToClient({
            type: "audio",
            data: part.inlineData.data,
            sampleRate: 24000,
            provider: "gemini",
          });
        }
      }
    }

    if (serverContent.turnComplete) {
      const finalUser = this.currentUserTurnText.trim();
      const finalAssistant = this.currentAssistantTurnText.trim();
      this.commitBufferedTurns();
      this.safeSendToClient({
        type: "turn_complete",
        userText: finalUser,
        assistantText: finalAssistant,
        provider: "gemini",
      });
    }
  }

  public async triggerFallback(reason: string): Promise<void> {
    if (this.isClosed || this.switchedToFallback || this.connectingFallback) return;
    this.switchedToFallback = true;
    this.commitBufferedTurns();

    try {
      this.geminiSession?.close?.();
    } catch {
      // Ignore close error
    }
    this.geminiSession = null;

    const openaiConfig = resolveVoiceOpenAIConfig(this.uid);
    if (!openaiConfig.apiKey || openaiConfig.models.length === 0) {
      this.safeSendToClient({
        type: "error",
        code: "FALLBACK_UNAVAILABLE",
        message: "Live voice connection was interrupted and valid fallback credentials are not configured.",
      });
      this.close(1011, "Fallback unavailable");
      return;
    }

    await this.activateOpenAIFallback(openaiConfig, reason);
  }

  private async activateOpenAIFallback(openaiConfig: ResolvedVoiceOpenAIConfig, reason: string): Promise<void> {
    if (this.isClosed || this.connectingFallback) return;
    this.connectingFallback = true;
    this.switchedToFallback = true;

    if (openaiConfig.ignoredEnvVars.length > 0) {
      console.warn(
        `[LiveVoice] Ignoring malformed ${openaiConfig.ignoredEnvVars.join(", ")} env configuration; using ${openaiConfig.models
          .map((m) => m.model)
          .join(", ")}.`
      );
    }

    for (const candidate of openaiConfig.models) {
      if (this.isClosed) return;
      const connected = await this.connectOpenAICandidate(
        openaiConfig.apiKey,
        candidate.model,
        candidate.betaHeader,
        openaiConfig.transcribeModel,
        reason
      );
      if (connected) {
        this.connectingFallback = false;
        return;
      }
    }

    this.connectingFallback = false;
    if (!this.isClosed) {
      this.safeSendToClient({
        type: "error",
        code: "VOICE_CONNECTION_FAILED",
        message: "Could not establish live voice connection with Gemini Live or OpenAI Realtime.",
      });
      this.close(1011, "All live voice providers failed");
    }
  }

  private connectOpenAICandidate(
    openaiApiKey: string,
    model: string,
    useBetaHeader: boolean,
    transcribeModel: string,
    reason: string
  ): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false;
      let readyEmitted = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };

      try {
        const headers: Record<string, string> = {
          Authorization: `Bearer ${openaiApiKey}`,
        };
        if (useBetaHeader) {
          headers["OpenAI-Beta"] = "realtime=v1";
        }

        const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${encodeURIComponent(model)}`, {
          headers,
        });
        this.openaiWs = ws;

        const connectTimer = setTimeout(() => {
          if (!settled) {
            try {
              ws.close();
            } catch {}
            finish(false);
          }
        }, 8000);

        ws.on("open", () => {
          if (this.isClosed) {
            clearTimeout(connectTimer);
            ws.close();
            finish(false);
            return;
          }

          const instructions = buildLiveVoiceInstructions(
            this.userDisplayName,
            this.languageMode,
            this.agePolicy,
            this.history
          );

          const sessionPayload = useBetaHeader
            ? {
                modalities: ["audio", "text"],
                instructions,
                voice: "alloy",
                input_audio_format: "pcm16",
                output_audio_format: "pcm16",
                ...(transcribeModel ? { input_audio_transcription: { model: transcribeModel } } : {}),
                turn_detection: {
                  type: "server_vad",
                  threshold: 0.5,
                  prefix_padding_ms: 300,
                  silence_duration_ms: 500,
                  create_response: true,
                },
              }
            : {
                type: "realtime",
                instructions,
                output_modalities: ["audio"],
                audio: {
                  input: {
                    format: { type: "audio/pcm", rate: 24000 },
                    ...(transcribeModel ? { transcription: { model: transcribeModel } } : {}),
                    turn_detection: {
                      type: "server_vad",
                      threshold: 0.5,
                      prefix_padding_ms: 300,
                      silence_duration_ms: 500,
                      create_response: true,
                      interrupt_response: true,
                    },
                  },
                  output: {
                    format: { type: "audio/pcm", rate: 24000 },
                    voice: "alloy",
                  },
                },
              };

          ws.send(
            JSON.stringify({
              type: "session.update",
              session: sessionPayload,
            })
          );
        });

        ws.on("message", (raw: any) => {
          if (this.isClosed) return;
          try {
            const evt = JSON.parse(raw.toString());

            if (evt?.type === "session.updated" && !readyEmitted) {
              clearTimeout(connectTimer);
              readyEmitted = true;
              this.activeProvider = "openai";
              this.openaiUsesGaSchema = !useBetaHeader;

              // Replay preserved conversation turns into OpenAI Realtime context
              for (const turn of this.history.slice(-10)) {
                if (!turn.text.trim()) continue;
                const contentType =
                  turn.role === "user"
                    ? "input_text"
                    : this.openaiUsesGaSchema
                    ? "output_text"
                    : "text";
                ws.send(
                  JSON.stringify({
                    type: "conversation.item.create",
                    item: {
                      type: "message",
                      role: turn.role,
                      content: [
                        {
                          type: contentType,
                          text: turn.text,
                        },
                      ],
                    },
                  })
                );
              }

              this.safeSendToClient({
                type: "provider_ready",
                provider: "openai",
                model,
                fallback: true,
                reason,
              });
              finish(true);
              return;
            }

            if (evt?.type === "error") {
              console.warn(
                `[LiveVoice] OpenAI Realtime event error (${model}):`,
                redactSecrets(JSON.stringify(evt.error || {}))
              );
              if (!readyEmitted) {
                clearTimeout(connectTimer);
                try {
                  ws.close();
                } catch {}
                finish(false);
                return;
              }
            }

            this.handleOpenAIMessage(evt);
          } catch {
            // Ignore malformed frame
          }
        });

        ws.on("error", (err: any) => {
          console.warn(
            `[LiveVoice] OpenAI Realtime error (${model}):`,
            redactSecrets(String(err?.message || err || "Socket error"))
          );
          clearTimeout(connectTimer);
          if (!readyEmitted) {
            finish(false);
          } else if (!this.isClosed) {
            this.safeSendToClient({
              type: "error",
              code: "OPENAI_REALTIME_ERROR",
              message: "Live voice connection encountered an error. Please reconnect.",
            });
          }
        });

        ws.on("close", () => {
          clearTimeout(connectTimer);
          if (!readyEmitted) {
            finish(false);
            return;
          }
          if (!this.isClosed && this.activeProvider === "openai") {
            this.safeSendToClient({
              type: "provider_disconnected",
              provider: "openai",
            });
          }
        });
      } catch (err: any) {
        console.warn(
          `[LiveVoice] Failed to start OpenAI Realtime (${model}):`,
          redactSecrets(String(err?.message || err || "Init error"))
        );
        finish(false);
      }
    });
  }

  private handleOpenAIMessage(evt: any) {
    switch (evt?.type) {
      case "input_audio_buffer.speech_started": {
        this.commitBufferedTurns();
        this.safeSendToClient({ type: "interrupted", provider: "openai" });
        break;
      }
      case "response.audio.delta":
      case "response.output_audio.delta": {
        if (evt.delta) {
          this.safeSendToClient({
            type: "audio",
            data: evt.delta,
            sampleRate: 24000,
            provider: "openai",
          });
        }
        break;
      }
      case "conversation.item.input_audio_transcription.completed": {
        const transcript = (evt.transcript || "").trim();
        if (transcript) {
          this.currentUserTurnText = transcript;
          this.safeSendToClient({
            type: "user_transcript",
            text: transcript,
            isFinal: true,
            provider: "openai",
          });
        }
        break;
      }
      case "response.audio_transcript.delta":
      case "response.output_audio_transcript.delta": {
        if (evt.delta) {
          this.currentAssistantTurnText += evt.delta;
          this.safeSendToClient({
            type: "assistant_transcript",
            text: this.currentAssistantTurnText,
            delta: evt.delta,
            isFinal: false,
            provider: "openai",
          });
        }
        break;
      }
      case "response.audio_transcript.done":
      case "response.output_audio_transcript.done":
      case "response.done": {
        const finalUser = this.currentUserTurnText.trim();
        const finalAssistant = (evt.transcript || this.currentAssistantTurnText || "").trim();
        if (finalAssistant) {
          this.currentAssistantTurnText = finalAssistant;
        }
        if (finalUser || finalAssistant) {
          this.commitBufferedTurns();
          this.safeSendToClient({
            type: "turn_complete",
            userText: finalUser,
            assistantText: finalAssistant,
            provider: "openai",
          });
        }
        break;
      }
      case "error": {
        console.warn("[LiveVoice] OpenAI Realtime event error:", redactSecrets(JSON.stringify(evt.error || {})));
        break;
      }
    }
  }

  public handleClientMessage(raw: string): void {
    if (this.isClosed) return;
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.type === "audio" && typeof msg.data === "string" && msg.data.length > 0) {
      if (this.activeProvider === "gemini" && this.geminiSession) {
        try {
          this.geminiSession.sendRealtimeInput({
            audio: {
              data: msg.data,
              mimeType: "audio/pcm;rate=16000",
            },
          });
        } catch (err) {
          console.warn("[LiveVoice] Failed to send audio to Gemini, triggering fallback:", err);
          void this.triggerFallback("Gemini audio send error");
        }
      } else if (this.activeProvider === "openai" && this.openaiWs?.readyState === WebSocket.OPEN) {
        const pcm16k = Buffer.from(msg.data, "base64");
        const pcm24k = resamplePcm16(pcm16k, 16000, 24000);
        this.openaiWs.send(
          JSON.stringify({
            type: "input_audio_buffer.append",
            audio: pcm24k.toString("base64"),
          })
        );
      }
    } else if (msg.type === "text" && typeof msg.text === "string" && msg.text.trim().length > 0) {
      const cleanText = msg.text.trim().slice(0, 4000);
      const safety = evaluateInputSafety(cleanText, {
        isTeen: this.agePolicy.teenSafetyMode,
        uid: this.uid,
        source: "voice",
        provider: this.activeProvider || undefined,
      });
      if (!safety.allowed) {
        this.safeSendToClient({
          type: "safety_refusal",
          message: safety.refusalMessage || "I cannot help with that request.",
        });
        return;
      }

      this.currentUserTurnText = cleanText;
      if (this.activeProvider === "gemini" && this.geminiSession) {
        try {
          if (typeof this.geminiSession.sendClientContent === "function") {
            this.geminiSession.sendClientContent({
              turns: [{ role: "user", parts: [{ text: cleanText }] }],
              turnComplete: true,
            });
          } else if (typeof this.geminiSession.sendRealtimeInput === "function") {
            this.geminiSession.sendRealtimeInput({ text: cleanText });
          }
        } catch (err) {
          console.warn("[LiveVoice] Failed sending text to Gemini, triggering fallback:", err);
          void this.triggerFallback("Gemini text send error");
        }
      } else if (this.activeProvider === "openai" && this.openaiWs?.readyState === WebSocket.OPEN) {
        this.openaiWs.send(
          JSON.stringify({
            type: "conversation.item.create",
            item: {
              type: "message",
              role: "user",
              content: [{ type: "input_text", text: cleanText }],
            },
          })
        );
        this.openaiWs.send(JSON.stringify({ type: "response.create" }));
      }
    } else if (msg.type === "interrupt") {
      if (this.activeProvider === "openai" && this.openaiWs?.readyState === WebSocket.OPEN) {
        this.openaiWs.send(JSON.stringify({ type: "response.cancel" }));
      }
      this.commitBufferedTurns();
      this.safeSendToClient({ type: "interrupted", provider: this.activeProvider });
    } else if (msg.type === "set_language" && (msg.languageMode === "auto" || msg.languageMode === "hindi" || msg.languageMode === "english")) {
      this.languageMode = msg.languageMode;
      if (this.activeProvider === "openai" && this.openaiWs?.readyState === WebSocket.OPEN) {
        const updatedInstructions = buildLiveVoiceInstructions(
          this.userDisplayName,
          this.languageMode,
          this.agePolicy,
          this.history
        );
        this.openaiWs.send(
          JSON.stringify({
            type: "session.update",
            session: this.openaiUsesGaSchema
              ? { type: "realtime", instructions: updatedInstructions }
              : { instructions: updatedInstructions },
          })
        );
      } else if (this.activeProvider === "gemini" && this.geminiSession && typeof this.geminiSession.sendClientContent === "function") {
        try {
          const directive =
            this.languageMode === "hindi"
              ? "[Language preference updated: please reply primarily in natural conversational Hindi.]"
              : this.languageMode === "english"
              ? "[Language preference updated: please reply primarily in clear conversational English.]"
              : "[Language preference updated: seamlessly adapt between English, Hindi, and Hinglish.]";
          this.geminiSession.sendClientContent({
            turns: [{ role: "user", parts: [{ text: directive }] }],
            turnComplete: false,
          });
        } catch {}
      }
    }
  }

  public close(code = 1000, reason = "Session ended"): void {
    if (this.isClosed) return;
    this.isClosed = true;

    try {
      this.geminiSession?.close?.();
    } catch {}
    this.geminiSession = null;

    try {
      if (this.openaiWs && this.openaiWs.readyState === WebSocket.OPEN) {
        this.openaiWs.close();
      }
    } catch {}
    this.openaiWs = null;

    try {
      if (this.clientWs.readyState === WebSocket.OPEN || this.clientWs.readyState === WebSocket.CONNECTING) {
        this.clientWs.close(code, reason);
      }
    } catch {}

    this.onCloseCleanup?.();
  }
}

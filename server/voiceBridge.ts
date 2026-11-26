import http from 'http';
import WebSocket, { WebSocketServer } from 'ws';
import { GoogleGenAI, Modality } from '@google/genai';
import { AgePolicyRecord } from './ageVerification';
import { evaluateInputSafety, evaluateOutputSafety, redactSecrets, TEEN_SAFETY_SYSTEM_GUARDRAIL } from './safetyEngine';

export interface VoiceBridgeDeps {
  verifyToken: (token: string) => Promise<{ uid: string; email?: string } | null>;
  getAgePolicy: (uid: string) => AgePolicyRecord;
}

const VOICE_MAP: Record<string, 'Zephyr' | 'Puck' | 'Charon' | 'Kore' | 'Fenrir'> = {
  Nova: 'Zephyr',
  Alloy: 'Kore',
  Echo: 'Charon',
  Fable: 'Puck',
  Onyx: 'Fenrir',
  Shimmer: 'Zephyr',
  Zephyr: 'Zephyr',
  Puck: 'Puck',
  Charon: 'Charon',
  Kore: 'Kore',
  Fenrir: 'Fenrir'
};

export function setupVoiceBridge(httpServer: http.Server, deps: VoiceBridgeDeps) {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (request, socket, head) => {
    try {
      const host = request.headers.host || 'localhost:3000';
      const reqUrl = new URL(request.url || '/', `http://${host}`);
      if (reqUrl.pathname !== '/ws/live-voice') {
        return; // Let Vite HMR or other upgrade handlers pass through untouched
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request, reqUrl);
      });
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', async (clientWs: WebSocket, _req: http.IncomingMessage, reqUrl: URL) => {
    const token = reqUrl.searchParams.get('token') || '';
    const requestedVoice = reqUrl.searchParams.get('voice') || 'Zephyr';
    const languagePref = reqUrl.searchParams.get('lang') || 'auto';
    const voiceName = VOICE_MAP[requestedVoice] || 'Zephyr';

    let uid = 'guest';
    if (token) {
      const verified = await deps.verifyToken(token).catch(() => null);
      if (verified?.uid) uid = verified.uid;
    }

    const agePolicy = deps.getAgePolicy(uid);
    if (agePolicy.blockedUnder13) {
      clientWs.send(
        JSON.stringify({
          type: 'error',
          code: 'UNDER_13_BLOCKED',
          message: 'Voice access is not permitted for users under 13.'
        })
      );
      clientWs.close(1008, 'Under 13 blocked');
      return;
    }

    const isTeen = agePolicy.strictTeenMode;
    const baseVoiceInstruction =
      `${isTeen ? TEEN_SAFETY_SYSTEM_GUARDRAIL + '\n\n' : ''}` +
      `You are INFRA in real-time voice mode. Keep spoken responses warm, crisp, natural, and concise so conversation flows fast. ` +
      `Fluently understand and speak Hindi, English, and Hinglish naturally matching the user's language (preferred setting: ${languagePref}). ` +
      `Never fabricate actions or claim to be human. Use plain natural spoken phrasing without markdown symbols.`;

    let activeSessionType: 'gemini-live' | 'openai-realtime' | 'none' = 'none';
    let geminiSession: any = null;
    let openaiWs: WebSocket | null = null;
    let closed = false;

    const sendClient = (payload: Record<string, any>) => {
      if (!closed && clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    const closeUpstream = () => {
      try {
        geminiSession?.close?.();
      } catch {}
      geminiSession = null;
      try {
        openaiWs?.close?.();
      } catch {}
      openaiWs = null;
    };

    async function connectOpenAIRealtimeFallback(): Promise<boolean> {
      const openaiKey = process.env.OPENAI_API_KEY?.trim();
      if (!openaiKey || closed) return false;

      return new Promise((resolve) => {
        try {
          const upstream = new WebSocket('wss://api.openai.com/v1/realtime?model=gpt-4o-realtime-preview', {
            headers: {
              Authorization: `Bearer ${openaiKey}`,
              'OpenAI-Beta': 'realtime=v1'
            }
          });
          openaiWs = upstream;
          let resolved = false;

          const timeout = setTimeout(() => {
            if (!resolved) {
              resolved = true;
              try {
                upstream.close();
              } catch {}
              resolve(false);
            }
          }, 8000);

          upstream.on('open', () => {
            clearTimeout(timeout);
            resolved = true;
            activeSessionType = 'openai-realtime';
            upstream.send(
              JSON.stringify({
                type: 'session.update',
                session: {
                  modalities: ['text', 'audio'],
                  instructions: baseVoiceInstruction,
                  voice: 'alloy',
                  input_audio_format: 'pcm16',
                  output_audio_format: 'pcm16',
                  input_audio_transcription: { model: 'whisper-1' }
                }
              })
            );
            sendClient({
              type: 'connected',
              provider: 'openai-realtime',
              model: 'gpt-4o-realtime-preview',
              strictTeenMode: isTeen
            });
            resolve(true);
          });

          upstream.on('message', (raw) => {
            try {
              const msg = JSON.parse(raw.toString());
              if (msg.type === 'response.audio.delta' && msg.delta) {
                sendClient({ type: 'audio', data: msg.delta, sampleRate: 24000 });
              } else if (msg.type === 'response.audio_transcript.delta' && msg.delta) {
                sendClient({ type: 'output_transcript', text: msg.delta, append: true });
              } else if (msg.type === 'conversation.item.input_audio_transcription.completed' && msg.transcript) {
                const safety = evaluateInputSafety(msg.transcript, { isTeen, uid, source: 'voice', provider: 'openai-realtime' });
                sendClient({ type: 'input_transcript', text: msg.transcript });
                if (!safety.allowed) {
                  upstream.send(JSON.stringify({ type: 'response.cancel' }));
                  sendClient({ type: 'safety_refusal', text: safety.refusalMessage });
                }
              } else if (msg.type === 'input_audio_buffer.speech_started') {
                sendClient({ type: 'interrupted' });
              } else if (msg.type === 'response.done') {
                sendClient({ type: 'turn_complete' });
              }
            } catch {}
          });

          upstream.on('error', () => {
            clearTimeout(timeout);
            if (!resolved) {
              resolved = true;
              resolve(false);
            }
          });

          upstream.on('close', () => {
            if (!closed && activeSessionType === 'openai-realtime') {
              sendClient({ type: 'disconnected', reason: 'Upstream voice session ended.' });
            }
          });
        } catch {
          resolve(false);
        }
      });
    }

    async function connectGeminiLivePrimary(): Promise<boolean> {
      const geminiKey = process.env.GEMINI_API_KEY?.trim();
      if (!geminiKey || closed) return false;

      try {
        const ai = new GoogleGenAI({
          apiKey: geminiKey,
          httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
        });

        let accumulatedOutput = '';

        geminiSession = await ai.live.connect({
          model: 'gemini-3.8-live',
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName }
              }
            },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            systemInstruction: baseVoiceInstruction
          },
          callbacks: {
            onopen: () => {
              activeSessionType = 'gemini-live';
              sendClient({
                type: 'connected',
                provider: 'gemini-live',
                model: 'gemini-3.8-live',
                strictTeenMode: isTeen
              });
            },
            onmessage: (message: any) => {
              const serverContent = message?.serverContent;
              if (!serverContent) return;

              if (serverContent.interrupted) {
                accumulatedOutput = '';
                sendClient({ type: 'interrupted' });
              }

              if (serverContent.inputTranscription?.text) {
                const spokenText = serverContent.inputTranscription.text;
                sendClient({ type: 'input_transcript', text: spokenText });
                const check = evaluateInputSafety(spokenText, {
                  isTeen,
                  uid,
                  source: 'voice',
                  provider: 'gemini-live'
                });
                if (!check.allowed) {
                  sendClient({ type: 'interrupted' });
                  sendClient({ type: 'safety_refusal', text: check.refusalMessage });
                }
              }

              if (serverContent.outputTranscription?.text) {
                accumulatedOutput += serverContent.outputTranscription.text;
                sendClient({
                  type: 'output_transcript',
                  text: serverContent.outputTranscription.text,
                  append: true
                });
              }

              const parts = serverContent.modelTurn?.parts || [];
              for (const part of parts) {
                if (part?.inlineData?.data) {
                  sendClient({
                    type: 'audio',
                    data: part.inlineData.data,
                    sampleRate: 24000
                  });
                }
              }

              if (serverContent.turnComplete) {
                if (accumulatedOutput) {
                  const outCheck = evaluateOutputSafety(accumulatedOutput, {
                    isTeen,
                    uid,
                    provider: 'gemini-live'
                  });
                  if (!outCheck.allowed) {
                    sendClient({ type: 'safety_refusal', text: outCheck.refusalMessage });
                  }
                  accumulatedOutput = '';
                }
                sendClient({ type: 'turn_complete' });
              }
            },
            onerror: (err: any) => {
              const safeMsg = redactSecrets(err?.message || 'Gemini Live connection error');
              console.warn('[VoiceBridge] Gemini Live error:', safeMsg);
            },
            onclose: () => {
              if (!closed && activeSessionType === 'gemini-live') {
                sendClient({ type: 'disconnected', reason: 'Live voice session closed.' });
              }
            }
          }
        });
        return true;
      } catch (err: any) {
        console.warn('[VoiceBridge] Gemini Live init failed, checking fallback:', redactSecrets(err?.message || String(err)));
        return false;
      }
    }

    const primaryOk = await connectGeminiLivePrimary();
    if (!primaryOk && !closed) {
      sendClient({ type: 'status', message: 'Switching live voice to OpenAI Realtime fallback...' });
      const fallbackOk = await connectOpenAIRealtimeFallback();
      if (!fallbackOk && !closed) {
        sendClient({
          type: 'error',
          code: 'VOICE_UNAVAILABLE',
          message: 'Live voice providers are currently unavailable. Check server Gemini/OpenAI API configuration or use text chat.'
        });
      }
    }

    clientWs.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'audio' && typeof msg.data === 'string') {
          if (activeSessionType === 'gemini-live' && geminiSession) {
            geminiSession.sendRealtimeInput({
              audio: {
                data: msg.data,
                mimeType: 'audio/pcm;rate=16000'
              }
            });
          } else if (activeSessionType === 'openai-realtime' && openaiWs?.readyState === WebSocket.OPEN) {
            openaiWs.send(
              JSON.stringify({
                type: 'input_audio_buffer.append',
                audio: msg.data
              })
            );
          }
        } else if (msg.type === 'text' && typeof msg.text === 'string') {
          const check = evaluateInputSafety(msg.text, {
            isTeen,
            uid,
            source: 'voice',
            provider: activeSessionType
          });
          if (!check.allowed) {
            sendClient({ type: 'interrupted' });
            sendClient({ type: 'safety_refusal', text: check.refusalMessage });
            return;
          }
          if (activeSessionType === 'gemini-live' && geminiSession) {
            geminiSession.sendClientContent({
              turns: [{ role: 'user', parts: [{ text: msg.text }] }],
              turnComplete: true
            });
          } else if (activeSessionType === 'openai-realtime' && openaiWs?.readyState === WebSocket.OPEN) {
            openaiWs.send(
              JSON.stringify({
                type: 'conversation.item.create',
                item: {
                  type: 'message',
                  role: 'user',
                  content: [{ type: 'input_text', text: msg.text }]
                }
              })
            );
            openaiWs.send(JSON.stringify({ type: 'response.create' }));
          }
        } else if (msg.type === 'ping') {
          sendClient({ type: 'pong' });
        }
      } catch {}
    });

    clientWs.on('close', () => {
      closed = true;
      closeUpstream();
    });
  });

  return wss;
}

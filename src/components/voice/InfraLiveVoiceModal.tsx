import React, { useState, useEffect, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  X,
  Sparkles,
  Radio,
  MessageSquare,
  RotateCcw,
  Languages,
  Send,
  ShieldCheck
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { getWsUrl } from '../../lib/apiBase';
import { auth } from '../../firebase';

export type OrbState = 'CONNECTING' | 'IDLE' | 'LISTENING' | 'THINKING' | 'SPEAKING' | 'ERROR';

interface InfraLiveVoiceModalProps {
  isOpen: boolean;
  onClose: () => void;
  userDisplayName?: string;
  strictTeenMode?: boolean;
  onSaveVoiceTranscriptToChat?: (transcript: { user: string; infra: string }[]) => void;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToInt16Array(base64: string): Int16Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer, 0, Math.floor(bytes.byteLength / 2));
}

function downsampleTo16k(input: Float32Array, inputRate: number): Int16Array {
  const targetRate = 16000;
  if (inputRate === targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = inputRate / targetRate;
  const outLength = Math.floor(input.length / ratio);
  const out = new Int16Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const idx = Math.floor(i * ratio);
    const s = Math.max(-1, Math.min(1, input[idx] || 0));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

export const InfraLiveVoiceModal: React.FC<InfraLiveVoiceModalProps> = ({
  isOpen,
  onClose,
  userDisplayName = 'Friend',
  strictTeenMode = false,
  onSaveVoiceTranscriptToChat,
}) => {
  const [orbState, setOrbState] = useState<OrbState>('CONNECTING');
  const [isMuted, setIsMuted] = useState(false);
  const [isSpeakerMuted, setIsSpeakerMuted] = useState(false);
  const [userCaption, setUserCaption] = useState('');
  const [infraCaption, setInfraCaption] = useState('Connecting to live voice session...');
  const [providerLabel, setProviderLabel] = useState<string>('Gemini Live');
  const [languageMode, setLanguageMode] = useState<'auto' | 'hindi' | 'english'>('auto');
  const [showTranscript, setShowTranscript] = useState(false);
  const [conversationHistory, setConversationHistory] = useState<{ role: 'user' | 'assistant'; text: string }[]>([]);
  const [audioLevel, setAudioLevel] = useState(0);
  const [textFallbackInput, setTextFallbackInput] = useState('');
  const [reconnectTrigger, setReconnectTrigger] = useState(0);

  const wsRef = useRef<WebSocket | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const isMutedRef = useRef(false);
  const isSpeakerMutedRef = useRef(false);
  const languageModeRef = useRef<'auto' | 'hindi' | 'english'>(languageMode);
  const historyRef = useRef<{ role: 'user' | 'assistant'; text: string }[]>(conversationHistory);

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    isSpeakerMutedRef.current = isSpeakerMuted;
  }, [isSpeakerMuted]);

  useEffect(() => {
    languageModeRef.current = languageMode;
  }, [languageMode]);

  useEffect(() => {
    historyRef.current = conversationHistory;
  }, [conversationHistory]);

  const stopAllPlayback = useCallback(() => {
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
        src.disconnect();
      } catch {}
    }
    activeSourcesRef.current = [];
    if (outputCtxRef.current) {
      nextStartTimeRef.current = outputCtxRef.current.currentTime;
    } else {
      nextStartTimeRef.current = 0;
    }
  }, []);

  const playPcm24Chunk = useCallback((base64Pcm: string) => {
    if (isSpeakerMutedRef.current) return;
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!outputCtxRef.current || outputCtxRef.current.state === 'closed') {
        outputCtxRef.current = new AudioCtx({ sampleRate: 24000 });
        nextStartTimeRef.current = outputCtxRef.current.currentTime;
      }
      const ctx = outputCtxRef.current;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const pcm16 = base64ToInt16Array(base64Pcm);
      if (pcm16.length === 0) return;

      const audioBuffer = ctx.createBuffer(1, pcm16.length, 24000);
      const channel = audioBuffer.getChannelData(0);
      let energy = 0;
      for (let i = 0; i < pcm16.length; i++) {
        const val = pcm16[i] / 32768;
        channel[i] = val;
        energy += Math.abs(val);
      }
      const chunkLevel = Math.min(1, (energy / pcm16.length) * 6);
      setAudioLevel(chunkLevel);

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(ctx.destination);

      const now = ctx.currentTime;
      const startAt = Math.max(now + 0.01, nextStartTimeRef.current);
      nextStartTimeRef.current = startAt + audioBuffer.duration;

      activeSourcesRef.current.push(source);
      setOrbState('SPEAKING');

      source.onended = () => {
        activeSourcesRef.current = activeSourcesRef.current.filter((s) => s !== source);
        if (activeSourcesRef.current.length === 0) {
          setOrbState(isMutedRef.current ? 'IDLE' : 'LISTENING');
        }
      };

      source.start(startAt);
    } catch (err) {
      console.warn('[LiveVoice] PCM playback warning:', err);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    const cleanupMediaAndSocket = () => {
      stopAllPlayback();
      if (processorRef.current) {
        try {
          processorRef.current.disconnect();
        } catch {}
        processorRef.current = null;
      }
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
      }
      if (inputCtxRef.current && inputCtxRef.current.state !== 'closed') {
        inputCtxRef.current.close().catch(() => {});
        inputCtxRef.current = null;
      }
      if (outputCtxRef.current && outputCtxRef.current.state !== 'closed') {
        outputCtxRef.current.close().catch(() => {});
        outputCtxRef.current = null;
      }
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {}
        wsRef.current = null;
      }
    };

    const connectVoice = async () => {
      setOrbState('CONNECTING');
      setInfraCaption('Connecting to live voice session...');
      let idToken = '';
      try {
        const { getFreshIdToken } = await import('../../lib/authFetch');
        idToken = (await getFreshIdToken({ forceRefresh: true })) || '';
      } catch {}

      if (cancelled) return;

      if (!idToken) {
        setOrbState('ERROR');
        setInfraCaption('Sign in required to start Live Voice.');
        return;
      }

      const ws = new WebSocket(getWsUrl('/api/live-voice'));
      wsRef.current = ws;

      ws.onopen = () => {
        if (cancelled) {
          ws.close();
          return;
        }
        ws.send(
          JSON.stringify({
            type: 'init',
            token: idToken,
            userDisplayName,
            languageMode: languageModeRef.current,
            history: historyRef.current.slice(-12),
          })
        );
      };

      ws.onmessage = (event) => {
        if (cancelled) return;
        try {
          const msg = JSON.parse(String(event.data));
          if (msg.type === 'provider_ready') {
            setProviderLabel(msg.provider === 'openai' ? 'OpenAI Realtime' : 'Gemini Live');
            setOrbState(isMutedRef.current ? 'IDLE' : 'LISTENING');
            setInfraCaption(
              msg.fallback
                ? `Switched to OpenAI Realtime seamlessly — continue speaking naturally.`
                : `Hi ${userDisplayName}, I'm listening. Speak naturally in English, Hindi, or Hinglish.`
            );
          } else if (msg.type === 'audio' && msg.data) {
            playPcm24Chunk(msg.data);
          } else if (msg.type === 'interrupted') {
            stopAllPlayback();
            setOrbState(isMutedRef.current ? 'IDLE' : 'LISTENING');
          } else if (msg.type === 'user_transcript' && msg.text) {
            setUserCaption(msg.text);
          } else if (msg.type === 'assistant_transcript' && msg.text) {
            setInfraCaption(msg.text);
          } else if (msg.type === 'turn_complete') {
            const uText = (msg.userText || '').trim();
            const aText = (msg.assistantText || '').trim();
            if (uText) setUserCaption(uText);
            if (aText) setInfraCaption(aText);
            if (uText || aText) {
              setConversationHistory((prev) => {
                const next = [...prev];
                if (uText) {
                  const last = next[next.length - 1];
                  if (!last || last.role !== 'user' || last.text !== uText) {
                    next.push({ role: 'user', text: uText });
                  }
                }
                if (aText) {
                  next.push({ role: 'assistant', text: aText });
                }
                return next;
              });
            }
            if (activeSourcesRef.current.length === 0) {
              setOrbState(isMutedRef.current ? 'IDLE' : 'LISTENING');
            }
          } else if (msg.type === 'safety_refusal') {
            stopAllPlayback();
            setInfraCaption(msg.message || 'Safety guardrail triggered.');
            setOrbState(isMutedRef.current ? 'IDLE' : 'LISTENING');
          } else if (msg.type === 'error') {
            setOrbState('ERROR');
            setInfraCaption(msg.message || 'Voice connection error.');
          } else if (msg.type === 'provider_disconnected' || msg.type === 'disconnected') {
            setOrbState('IDLE');
            setInfraCaption(msg.reason || 'Voice session ended.');
          }
        } catch {}
      };

      ws.onerror = () => {
        if (!cancelled) {
          setOrbState('ERROR');
          setInfraCaption('Unable to reach live voice server. Use Reconnect or send text below.');
        }
      };

      ws.onclose = () => {
        if (!cancelled) {
          setOrbState((prev) => (prev === 'ERROR' ? 'ERROR' : 'IDLE'));
        }
      };

      // Request microphone stream for 16kHz PCM streaming
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
          }
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        mediaStreamRef.current = stream;

        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        const inputCtx = new AudioCtx({ sampleRate: 16000 });
        inputCtxRef.current = inputCtx;

        const source = inputCtx.createMediaStreamSource(stream);
        const processor = inputCtx.createScriptProcessor(4096, 1, 1);
        processorRef.current = processor;

        processor.onaudioprocess = (evt) => {
          if (cancelled || isMutedRef.current) return;
          const samples = evt.inputBuffer.getChannelData(0);

          let sumSq = 0;
          for (let i = 0; i < samples.length; i++) {
            sumSq += samples[i] * samples[i];
          }
          const rms = Math.sqrt(sumSq / samples.length);
          const norm = Math.min(1, rms * 6);
          if (activeSourcesRef.current.length === 0) {
            setAudioLevel(norm);
          }

          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            const pcm16 = downsampleTo16k(samples, inputCtx.sampleRate);
            const b64 = arrayBufferToBase64(pcm16.buffer as ArrayBuffer);
            wsRef.current.send(JSON.stringify({ type: 'audio', data: b64 }));
          }
        };

        source.connect(processor);
        processor.connect(inputCtx.destination);
      } catch (micErr: any) {
        if (!cancelled) {
          setInfraCaption('Microphone access unavailable — you can still type below to speak with INFRA Live.');
        }
      }
    };

    connectVoice();

    return () => {
      cancelled = true;
      cleanupMediaAndSocket();
    };
  }, [isOpen, userDisplayName, playPcm24Chunk, stopAllPlayback, reconnectTrigger]);

  const toggleMute = () => {
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    if (nextMuted) {
      setOrbState('IDLE');
    } else {
      setOrbState(activeSourcesRef.current.length > 0 ? 'SPEAKING' : 'LISTENING');
    }
  };

  const handleSendTextFallback = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = textFallbackInput.trim();
    if (!trimmed) return;
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      stopAllPlayback();
      wsRef.current.send(JSON.stringify({ type: 'text', text: trimmed }));
      setUserCaption(trimmed);
      setConversationHistory((prev) => [...prev, { role: 'user', text: trimmed }]);
      setOrbState('THINKING');
      setTextFallbackInput('');
    }
  };

  const handleEndCall = () => {
    stopAllPlayback();
    if (onSaveVoiceTranscriptToChat && conversationHistory.length > 0) {
      const formatted: { user: string; infra: string }[] = [];
      for (let i = 0; i < conversationHistory.length; i += 2) {
        formatted.push({
          user: conversationHistory[i]?.text || '',
          infra: conversationHistory[i + 1]?.text || ''
        });
      }
      onSaveVoiceTranscriptToChat(formatted);
    }
    onClose();
  };

  if (!isOpen) return null;

  const baseScale = orbState === 'SPEAKING' ? 1.06 + audioLevel * 0.35 : 1 + audioLevel * 0.25;

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="fixed inset-0 z-50 bg-[#000000] flex flex-col justify-between p-5 sm:p-8 select-none overflow-hidden pb-[max(1.5rem,env(safe-area-inset-bottom))]"
      >
        {/* Top Bar */}
        <div className="flex items-center justify-between w-full max-w-xl mx-auto z-10 gap-2">
          <div className="flex items-center gap-2 text-xs font-mono">
            <Radio size={14} className={orbState === 'ERROR' ? 'text-red-400' : 'text-emerald-400 animate-pulse'} />
            <span className="font-bold tracking-wider uppercase text-white">INFRA LIVE</span>
            <span className="text-[#8e918f]">· {providerLabel}</span>
            {strictTeenMode && (
              <span className="hidden sm:inline-flex items-center gap-1 text-emerald-400">
                · <ShieldCheck size={12} /> Teen Safe
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const next = languageMode === 'auto' ? 'hindi' : languageMode === 'hindi' ? 'english' : 'auto';
                setLanguageMode(next);
                if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
                  wsRef.current.send(JSON.stringify({ type: 'set_language', languageMode: next }));
                }
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#1A1A1A] hover:bg-[#252525] text-xs font-semibold text-gray-300 border border-[#323236] transition-all min-h-[40px] cursor-pointer"
              title="Switch language preference"
            >
              <Languages size={14} />
              <span className="capitalize">{languageMode === 'auto' ? 'Auto (Multi)' : languageMode}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowTranscript(!showTranscript)}
              className={cn(
                "w-10 h-10 rounded-full flex items-center justify-center border transition-all cursor-pointer",
                showTranscript
                  ? "bg-[#4285f4]/15 border-[#4285f4]/40 text-[#4285f4]"
                  : "bg-[#111111] border-[#323236] text-[#A0A0A0] hover:text-white"
              )}
              title="Toggle Live Transcript"
              aria-label="Toggle Transcript"
            >
              <MessageSquare size={17} />
            </button>

            <button
              type="button"
              onClick={handleEndCall}
              className="w-10 h-10 rounded-full bg-[#111111] hover:bg-[#222222] border border-[#323236] text-white flex items-center justify-center transition-all cursor-pointer active:scale-95"
              title="Close Voice Session"
              aria-label="Close"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Central Orb & Live Captions */}
        <div className="flex-1 flex flex-col items-center justify-center relative my-4">
          <div
            className="absolute w-72 h-72 sm:w-96 sm:h-96 rounded-full blur-3xl opacity-25 pointer-events-none"
            style={{ backgroundColor: '#4285f4' }}
          />

          <motion.div
            animate={{
              scale: baseScale,
              rotate: orbState === 'THINKING' || orbState === 'CONNECTING' ? 360 : 0
            }}
            transition={{
              rotate: orbState === 'THINKING' || orbState === 'CONNECTING'
                ? { duration: 3, repeat: Infinity, ease: 'linear' }
                : { duration: 0.2 },
              scale: { type: 'spring', stiffness: 260, damping: 20 }
            }}
            className="relative w-44 h-44 sm:w-52 sm:h-52 rounded-full flex items-center justify-center cursor-pointer shadow-2xl"
            onClick={() => {
              if (orbState === 'SPEAKING') {
                stopAllPlayback();
                if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
                  wsRef.current.send(JSON.stringify({ type: 'interrupt' }));
                }
                setOrbState(isMuted ? 'IDLE' : 'LISTENING');
              }
            }}
            title={orbState === 'SPEAKING' ? 'Tap to interrupt INFRA' : undefined}
          >
            <div
              className="absolute inset-0 rounded-full transition-all duration-300 blur-md opacity-70"
              style={{
                background:
                  orbState === 'ERROR'
                    ? 'linear-gradient(135deg, #ef4444, #991b1b)'
                    : 'radial-gradient(circle at 30% 30%, #4285f4, #1f1f24)'
              }}
            />

            <div className="relative w-36 h-36 sm:w-44 sm:h-44 rounded-full bg-gradient-to-br from-[#121214] via-[#1a1a24] to-[#0a0a0f] border border-white/20 flex flex-col items-center justify-center shadow-inner overflow-hidden">
              <Sparkles
                size={34}
                className={cn(
                  "transition-all duration-300",
                  orbState === 'SPEAKING' || orbState === 'LISTENING'
                    ? "text-[#4285f4] scale-110"
                    : orbState === 'THINKING' || orbState === 'CONNECTING'
                    ? "text-[#4285f4] animate-spin"
                    : orbState === 'ERROR'
                    ? "text-red-400"
                    : "text-white/60"
                )}
              />
              <span className="text-[11px] font-mono font-bold tracking-widest uppercase mt-2 text-white/80">
                {orbState}
              </span>
            </div>
          </motion.div>

          {/* Captions */}
          <div className="w-full max-w-lg mt-7 text-center space-y-2.5 px-4 min-h-[84px]">
            {userCaption && (
              <motion.div
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                className="text-xs sm:text-sm font-medium text-[#4285f4] italic"
              >
                &ldquo;{userCaption}&rdquo;
              </motion.div>
            )}
            <motion.p
              key={infraCaption}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              className="text-sm sm:text-base font-medium text-white leading-relaxed"
            >
              {infraCaption}
            </motion.p>

            {orbState === 'ERROR' && (
              <button
                type="button"
                onClick={() => setReconnectTrigger((n) => n + 1)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#4285f4] hover:bg-[#3b78e7] text-white text-xs font-bold cursor-pointer mt-2"
              >
                <RotateCcw size={13} />
                <span>Reconnect Live Voice</span>
              </button>
            )}
          </div>
        </div>

        {/* Transcript Drawer */}
        <AnimatePresence>
          {showTranscript && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="w-full max-w-xl mx-auto mb-3 bg-[#111111]/95 border border-[#323236] rounded-2xl p-3.5 max-h-40 overflow-y-auto custom-scrollbar"
            >
              <div className="text-[10px] font-mono text-[#A0A0A0] uppercase tracking-wider mb-2">Live Transcript</div>
              {conversationHistory.length === 0 ? (
                <div className="text-xs text-gray-500">No dialogue yet. Speak or type below!</div>
              ) : (
                <div className="space-y-1.5 text-xs">
                  {conversationHistory.map((item, idx) => (
                    <div key={idx} className={item.role === 'user' ? 'text-[#4285f4] text-right' : 'text-gray-200 text-left'}>
                      <span className="font-bold uppercase text-[10px] text-gray-500 mr-1.5">
                        {item.role === 'user' ? 'You:' : 'INFRA:'}
                      </span>
                      {item.text}
                    </div>
                  ))}
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Text Fallback Input */}
        <form onSubmit={handleSendTextFallback} className="w-full max-w-md mx-auto mb-4 flex items-center gap-2">
          <input
            type="text"
            value={textFallbackInput}
            onChange={(e) => setTextFallbackInput(e.target.value)}
            placeholder="Or type a message to Live Voice..."
            className="flex-1 bg-[#141416] border border-[#2c2c32] focus:border-[#4285f4] rounded-full px-4 py-2 text-xs text-white placeholder:text-[#707078] focus:outline-none"
          />
          <button
            type="submit"
            disabled={!textFallbackInput.trim()}
            className="w-9 h-9 rounded-full bg-[#4285f4] hover:bg-[#3b78e7] text-white flex items-center justify-center disabled:opacity-30 cursor-pointer shrink-0"
            aria-label="Send text to live voice"
          >
            <Send size={14} />
          </button>
        </form>

        {/* Bottom Control Bar */}
        <div className="w-full max-w-md mx-auto flex items-center justify-around gap-4 z-10">
          <button
            type="button"
            onClick={toggleMute}
            className={cn(
              "w-14 h-14 rounded-full flex items-center justify-center transition-all cursor-pointer shadow-lg active:scale-95",
              isMuted
                ? "bg-red-500/20 text-red-400 border border-red-500/40"
                : "bg-[#1A1A1A] hover:bg-[#252525] text-white border border-[#323236]"
            )}
            title={isMuted ? "Unmute Microphone" : "Mute Microphone"}
            aria-label="Toggle Microphone"
          >
            {isMuted ? <MicOff size={22} /> : <Mic size={22} />}
          </button>

          <button
            type="button"
            onClick={handleEndCall}
            className="w-16 h-16 rounded-full bg-red-600 hover:bg-red-500 text-white flex items-center justify-center transition-all cursor-pointer shadow-xl shadow-red-600/30 active:scale-95"
            title="End Live Voice Call"
            aria-label="End Session"
          >
            <X size={28} />
          </button>

          <button
            type="button"
            onClick={() => {
              if (!isSpeakerMuted) stopAllPlayback();
              setIsSpeakerMuted(!isSpeakerMuted);
            }}
            className={cn(
              "w-14 h-14 rounded-full flex items-center justify-center transition-all cursor-pointer shadow-lg active:scale-95",
              isSpeakerMuted
                ? "bg-amber-500/20 text-amber-400 border border-amber-500/40"
                : "bg-[#1A1A1A] hover:bg-[#252525] text-white border border-[#323236]"
            )}
            title={isSpeakerMuted ? "Unmute Speaker" : "Mute Speaker"}
            aria-label="Toggle Speaker"
          >
            {isSpeakerMuted ? <VolumeX size={22} /> : <Volume2 size={22} />}
          </button>
        </div>
      </motion.div>
    </AnimatePresence>
  );
};

export default InfraLiveVoiceModal;

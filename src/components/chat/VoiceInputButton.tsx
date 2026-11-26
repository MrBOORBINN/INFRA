import React, { useState, useEffect, useRef } from 'react';
import { Mic } from 'lucide-react';

interface VoiceInputButtonProps {
  onTranscript: (text: string, isFinal: boolean) => void;
  onError?: (message: string) => void;
  disabled?: boolean;
}

export const VoiceInputButton: React.FC<VoiceInputButtonProps> = ({
  onTranscript,
  onError,
  disabled = false,
}) => {
  const [isListening, setIsListening] = useState(false);
  const [isSupported, setIsSupported] = useState(true);
  const recognitionRef = useRef<any>(null);

  useEffect(() => {
    const SpeechRecognition =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

    if (!SpeechRecognition) {
      setIsSupported(false);
      return;
    }

    try {
      const recognition = new SpeechRecognition();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = 'en-US';

      recognition.onstart = () => {
        setIsListening(true);
      };

      recognition.onresult = (event: any) => {
        let interimTranscript = '';
        let finalTranscript = '';

        for (let i = event.resultIndex; i < event.results.length; ++i) {
          const transcript = event.results[i][0].transcript;
          if (event.results[i].isFinal) {
            finalTranscript += transcript;
          } else {
            interimTranscript += transcript;
          }
        }

        const combined = finalTranscript || interimTranscript;
        if (combined) {
          onTranscript(combined, Boolean(finalTranscript));
        }
      };

      recognition.onerror = (event: any) => {
        console.warn('[VoiceInput] Speech recognition error:', event.error);
        if (event.error !== 'no-speech') {
          setIsListening(false);
          onError?.(`Microphone dictation error: ${event.error}`);
        }
      };

      recognition.onend = () => {
        setIsListening(false);
      };

      recognitionRef.current = recognition;
    } catch (e) {
      console.warn('[VoiceInput] Initialization error:', e);
      setIsSupported(false);
    }

    return () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {}
      }
    };
  }, [onTranscript, onError]);

  const toggleListening = () => {
    if (!isSupported) {
      onError?.('Speech recognition is not supported in this browser. Try Chrome, Edge, or Safari.');
      return;
    }

    if (isListening) {
      try {
        recognitionRef.current?.stop();
      } catch {}
      setIsListening(false);
    } else {
      try {
        recognitionRef.current?.start();
        setIsListening(true);
      } catch (err) {
        console.warn('[VoiceInput] Start error:', err);
        onError?.('Could not access microphone for dictation.');
      }
    }
  };

  return (
    <button
      type="button"
      onClick={toggleListening}
      disabled={disabled}
      className={`p-2 rounded-full transition-all flex items-center justify-center cursor-pointer ${
        isListening
          ? 'accent-soft accent-text border accent-border shadow-sm animate-pulse'
          : 'text-[#A0A0A0] hover:text-white hover:bg-[#1A1A1A]'
      } disabled:opacity-40 disabled:cursor-not-allowed`}
      title={isListening ? 'Listening... Click to stop' : 'Voice Input (Speech to Text)'}
      aria-label={isListening ? 'Stop voice recording' : 'Start voice recording'}
    >
      <Mic className="w-[18px] h-[18px]" />
    </button>
  );
};

export default VoiceInputButton;

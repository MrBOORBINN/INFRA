import React, { useEffect, useRef, useState, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Camera, RefreshCw, X, Check, RotateCcw, AlertCircle, Aperture } from 'lucide-react';

interface CameraCaptureModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCaptureFile: (file: File) => void | Promise<void>;
}

export const CameraCaptureModal: React.FC<CameraCaptureModalProps> = ({
  isOpen,
  onClose,
  onCaptureFile,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isStarting, setIsStarting] = useState(false);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {}
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const startStream = useCallback(
    async (mode: 'environment' | 'user') => {
      stopStream();
      setError(null);
      setIsStarting(true);

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setIsStarting(false);
        setError('Camera access is not supported in this browser or requires a secure HTTPS context.');
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: mode },
            width: { ideal: 1280 },
            height: { ideal: 960 },
          },
          audio: false,
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
      } catch (err: any) {
        const name = String(err?.name || '');
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setError('Camera permission was denied. Enable camera access in your browser site settings and retry.');
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setError('No camera device was detected on this device.');
        } else {
          setError(err?.message || 'Unable to start camera preview.');
        }
      } finally {
        setIsStarting(false);
      }
    },
    [stopStream]
  );

  useEffect(() => {
    if (isOpen && !previewDataUrl) {
      startStream(facingMode);
    }
    return () => {
      stopStream();
    };
  }, [isOpen, facingMode, previewDataUrl, startStream, stopStream]);

  const handleClose = () => {
    stopStream();
    setPreviewDataUrl(null);
    setError(null);
    onClose();
  };

  const handleCapture = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    stopStream();
    setPreviewDataUrl(dataUrl);
  };

  const handleRetake = () => {
    setPreviewDataUrl(null);
  };

  const handleAttach = async () => {
    if (!previewDataUrl) return;
    const res = await fetch(previewDataUrl);
    const blob = await res.blob();
    const file = new File([blob], `camera-capture-${Date.now()}.jpg`, { type: 'image/jpeg' });
    await onCaptureFile(file);
    handleClose();
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div
          className="fixed inset-0 z-[90] bg-black/85 backdrop-blur-md flex items-center justify-center p-3 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label="Camera Capture"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            className="w-full max-w-lg rounded-3xl bg-[#141416] border border-white/15 overflow-hidden shadow-2xl"
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
              <div className="flex items-center gap-2.5">
                <Camera size={18} className="text-[#4285f4]" />
                <h2 className="text-sm font-bold text-white">Camera Capture</h2>
              </div>
              <button
                type="button"
                onClick={handleClose}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl hover:bg-white/10 text-[#8e918f] hover:text-white cursor-pointer"
                aria-label="Close camera modal"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-4">
              <div className="relative aspect-[4/3] w-full rounded-2xl bg-black border border-white/10 overflow-hidden flex items-center justify-center">
                {error ? (
                  <div className="p-6 text-center space-y-3 max-w-xs">
                    <AlertCircle size={28} className="text-red-400 mx-auto" />
                    <p className="text-xs text-red-200 leading-relaxed">{error}</p>
                    <button
                      type="button"
                      onClick={() => startStream(facingMode)}
                      className="min-h-[40px] px-4 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold text-white cursor-pointer"
                    >
                      Try Again
                    </button>
                  </div>
                ) : previewDataUrl ? (
                  <img
                    src={previewDataUrl}
                    alt="Captured snapshot preview"
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <>
                    <video
                      ref={videoRef}
                      playsInline
                      muted
                      autoPlay
                      className="w-full h-full object-cover"
                    />
                    {isStarting && (
                      <div className="absolute inset-0 bg-black/60 flex items-center justify-center">
                        <div className="w-7 h-7 border-2 border-[#4285f4] border-t-transparent rounded-full animate-spin" />
                      </div>
                    )}
                  </>
                )}
              </div>

              <div className="flex items-center justify-between gap-3">
                {!previewDataUrl ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
                      disabled={isStarting}
                      className="min-h-[44px] px-4 rounded-2xl bg-[#1e1e22] hover:bg-[#2a2a30] border border-white/10 text-xs font-semibold text-zinc-200 flex items-center gap-2 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw size={15} />
                      <span>Switch Camera</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleCapture}
                      disabled={Boolean(error) || isStarting}
                      className="min-h-[44px] flex-1 px-5 rounded-2xl bg-[#4285f4] hover:bg-[#3b78e7] text-xs font-bold text-white flex items-center justify-center gap-2 cursor-pointer disabled:opacity-40"
                    >
                      <Aperture size={16} />
                      <span>Take Photo</span>
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={handleRetake}
                      className="min-h-[44px] px-4 rounded-2xl bg-[#1e1e22] hover:bg-[#2a2a30] border border-white/10 text-xs font-semibold text-zinc-200 flex items-center gap-2 cursor-pointer"
                    >
                      <RotateCcw size={15} />
                      <span>Retake</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleAttach}
                      className="min-h-[44px] flex-1 px-5 rounded-2xl bg-[#4285f4] hover:bg-[#3b78e7] text-xs font-bold text-white flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <Check size={16} />
                      <span>Attach Photo</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};

export default CameraCaptureModal;

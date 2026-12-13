import React, { useState, useEffect, useCallback } from 'react';
import { motion } from 'motion/react';
import { Mail, ShieldCheck, RefreshCw, LogOut, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { applyActionCode, sendEmailVerification, signOut, User } from 'firebase/auth';
import { auth } from '../firebase';
import InfraLogo from './InfraLogo';
import LiquidBackground from './LiquidBackground';
import { LegalDocType } from './LegalPages';
import { cn } from '../lib/utils';
import { NotificationService } from '../services/notificationService';

interface EmailVerificationScreenProps {
  user: User | any;
  onVerified: () => void;
  onOpenLegal?: (page: LegalDocType) => void;
}

const RESEND_COOLDOWN_SEC = 60;

export const EmailVerificationScreen: React.FC<EmailVerificationScreenProps> = ({
  user,
  onVerified,
  onOpenLegal,
}) => {
  const storageKey = `infra_verif_cooldown_${user?.uid || 'anon'}`;
  const [cooldownRemaining, setCooldownRemaining] = useState<number>(() => {
    try {
      const until = Number(localStorage.getItem(storageKey) || '0');
      const diff = Math.ceil((until - Date.now()) / 1000);
      return diff > 0 ? diff : 0;
    } catch {
      return 0;
    }
  });
  const [sending, setSending] = useState(false);
  const [checking, setChecking] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'error' | 'success' | 'info'; text: string } | null>(null);
  const [linkExpired, setLinkExpired] = useState(false);

  // Cooldown ticker
  useEffect(() => {
    if (cooldownRemaining <= 0) return;
    const timer = setInterval(() => {
      setCooldownRemaining((prev) => {
        if (prev <= 1) {
          try {
            localStorage.removeItem(storageKey);
          } catch {}
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldownRemaining, storageKey]);

  const startCooldown = useCallback((seconds = RESEND_COOLDOWN_SEC) => {
    setCooldownRemaining(seconds);
    try {
      localStorage.setItem(storageKey, String(Date.now() + seconds * 1000));
    } catch {}
  }, [storageKey]);

  // Handle verification action links (?mode=verifyEmail&oobCode=...)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const mode = params.get('mode');
    const oobCode = params.get('oobCode');
    if (mode !== 'verifyEmail' || !oobCode) return;

    let cancelled = false;
    (async () => {
      setChecking(true);
      try {
        await applyActionCode(auth, oobCode);
        await auth.currentUser?.reload();
        await auth.currentUser?.getIdToken(true).catch(() => null);
        // Strip action params from URL cleanly
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('mode');
        cleanUrl.searchParams.delete('oobCode');
        cleanUrl.searchParams.delete('apiKey');
        window.history.replaceState({}, '', cleanUrl.pathname + cleanUrl.search);

        if (!cancelled && auth.currentUser?.emailVerified) {
          void NotificationService.emitServerNotification('security_updated', 'Email address verified.', `email_verified_${auth.currentUser.uid}`);
          setStatusMsg({ type: 'success', text: 'Email verified successfully. Opening INFRA workspace...' });
          onVerified();
        }
      } catch (err: any) {
        if (cancelled) return;
        const code = String(err?.code || '');
        if (code === 'auth/expired-action-code' || code === 'auth/invalid-action-code') {
          setLinkExpired(true);
          setStatusMsg({
            type: 'error',
            text: 'Your verification link has expired or was already used. Tap Resend Email below to receive a fresh link.',
          });
        } else {
          setStatusMsg({
            type: 'error',
            text: err?.message || 'Could not validate this verification link. Please request a new email.',
          });
        }
      } finally {
        if (!cancelled) setChecking(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [onVerified]);

  const handleCheckVerification = async () => {
    if (!auth.currentUser) return;
    setChecking(true);
    setStatusMsg(null);
    try {
      await auth.currentUser.reload();
      if (auth.currentUser.emailVerified) {
        await auth.currentUser.getIdToken(true).catch(() => null);
        void NotificationService.emitServerNotification('security_updated', 'Email address verified.', `email_verified_${auth.currentUser.uid}`);
        setStatusMsg({ type: 'success', text: 'Email verified! Entering INFRA workspace...' });
        onVerified();
      } else {
        setStatusMsg({
          type: 'error',
          text: 'Verification not detected yet. Open the verification email in your inbox or spam folder, then tap Continue.',
        });
      }
    } catch (err: any) {
      setStatusMsg({
        type: 'error',
        text: err?.message || 'Unable to check verification status right now.',
      });
    } finally {
      setChecking(false);
    }
  };

  const handleResendEmail = async () => {
    if (!auth.currentUser || cooldownRemaining > 0 || sending) return;
    setSending(true);
    setStatusMsg(null);
    setLinkExpired(false);
    try {
      const actionCodeSettings =
        typeof window !== 'undefined'
          ? { url: window.location.origin, handleCodeInApp: false }
          : undefined;
      await sendEmailVerification(auth.currentUser, actionCodeSettings);
      startCooldown(RESEND_COOLDOWN_SEC);
      setStatusMsg({
        type: 'success',
        text: `A fresh verification link was sent to ${user?.email}.`,
      });
    } catch (err: any) {
      const code = String(err?.code || '');
      if (code === 'auth/too-many-requests') {
        startCooldown(RESEND_COOLDOWN_SEC);
        setStatusMsg({
          type: 'error',
          text: 'Verification email requests are temporarily rate-limited. Please wait for the cooldown before trying again.',
        });
      } else {
        setStatusMsg({
          type: 'error',
          text: err?.message || 'Failed to send verification email.',
        });
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="min-h-screen bg-black text-white flex items-center justify-center p-4 relative overflow-hidden">
      <LiquidBackground imageUrl={null} />
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3 }}
        className="relative z-10 w-full max-w-md bg-[#141416]/95 backdrop-blur-2xl border border-white/15 rounded-3xl p-6 sm:p-8 shadow-2xl space-y-5 text-center"
      >
        <div className="flex justify-center">
          <InfraLogo size="lg" animated />
        </div>

        <div className="space-y-2">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#4285f4]/15 border border-[#4285f4]/30 text-[#60a5fa] text-xs font-semibold">
            <Mail size={14} />
            <span>Email Verification Required</span>
          </div>
          <h1 className="text-xl font-bold text-white tracking-tight">
            {linkExpired ? 'Verification Link Expired' : 'Verify your email to activate INFRA'}
          </h1>
          <p className="text-xs text-[#9ca3af] leading-relaxed">
            We sent a secure verification link to <strong className="text-white">{user?.email || 'your email'}</strong>.
            Your workspace, chats, and integrations stay locked until your email address is verified.
          </p>
        </div>

        {statusMsg && (
          <div
            role="status"
            className={cn(
              'p-3.5 rounded-2xl border text-xs text-left leading-relaxed flex items-start gap-2.5',
              statusMsg.type === 'error'
                ? 'bg-red-500/10 border-red-500/30 text-red-200'
                : statusMsg.type === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                : 'bg-white/5 border-white/15 text-zinc-200'
            )}
          >
            {statusMsg.type === 'error' ? (
              <AlertTriangle size={16} className="shrink-0 mt-0.5 text-red-400" />
            ) : (
              <CheckCircle2 size={16} className="shrink-0 mt-0.5 text-emerald-400" />
            )}
            <span>{statusMsg.text}</span>
          </div>
        )}

        <div className="space-y-2.5 pt-1">
          <button
            type="button"
            disabled={checking}
            onClick={handleCheckVerification}
            className="w-full min-h-[46px] py-2.5 rounded-2xl bg-[#4285f4] hover:bg-[#3b78e7] text-white text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
          >
            <ShieldCheck size={16} />
            <span>{checking ? 'Checking Verification Status...' : "I've Verified — Continue"}</span>
          </button>

          <button
            type="button"
            disabled={sending || cooldownRemaining > 0}
            onClick={handleResendEmail}
            className="w-full min-h-[46px] py-2.5 rounded-2xl bg-[#1c1c20] hover:bg-[#25252b] border border-white/10 text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={15} className={sending ? 'animate-spin' : ''} />
            <span>
              {sending
                ? 'Sending Verification Email...'
                : cooldownRemaining > 0
                ? `Resend Email (${cooldownRemaining}s)`
                : 'Resend Email'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void signOut(auth)}
            className="w-full min-h-[42px] py-2 rounded-xl text-xs font-medium text-[#8e918f] hover:text-white flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            <LogOut size={14} />
            <span>Sign Out</span>
          </button>
        </div>

        {onOpenLegal && (
          <div className="pt-3 border-t border-white/10 flex items-center justify-center gap-4 text-[11px] text-[#8e918f]">
            <button type="button" onClick={() => onOpenLegal('privacy')} className="hover:text-white underline cursor-pointer">
              Privacy Policy
            </button>
            <button type="button" onClick={() => onOpenLegal('terms')} className="hover:text-white underline cursor-pointer">
              Terms &amp; Conditions
            </button>
          </div>
        )}
      </motion.div>
    </div>
  );
};

export default EmailVerificationScreen;

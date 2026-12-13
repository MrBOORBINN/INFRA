import React, { useState, useEffect, useRef } from 'react';
import { motion } from 'motion/react';
import {
  Mail,
  Lock,
  UserPlus,
  LogIn,
  KeyRound,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  Smartphone,
} from 'lucide-react';
import InfraLogo from './InfraLogo';
import { LegalDocType } from './LegalPages';
import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithPopup,
  signInWithPhoneNumber,
  RecaptchaVerifier,
  ConfirmationResult,
} from 'firebase/auth';
import { auth, googleProvider } from '../firebase';

interface AuthScreenProps {
  externalError?: string | null;
  onOpenLegal?: (page: LegalDocType) => void;
}

type AuthTabMode = 'signin' | 'signup' | 'phone' | 'reset';

const COUNTRY_CODES = [
  { code: '+91', label: 'IN +91' },
  { code: '+1', label: 'US +1' },
  { code: '+44', label: 'UK +44' },
  { code: '+61', label: 'AU +61' },
  { code: '+971', label: 'AE +971' },
  { code: '+65', label: 'SG +65' },
  { code: '+49', label: 'DE +49' },
  { code: '+81', label: 'JP +81' },
];

function mapFirebaseAuthError(err: any): string {
  const code = String(err?.code || '');
  const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
  switch (code) {
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
      return 'Incorrect email or password. Please verify your credentials and try again.';
    case 'auth/user-not-found':
      return 'No account found with that email. Switch to Create Account to register.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Switch to Sign In instead.';
    case 'auth/weak-password':
      return 'Password is too weak. Use at least 6 characters (8+ with letters and numbers recommended).';
    case 'auth/too-many-requests':
      return 'Too many attempts detected. Please wait a few minutes or try again later.';
    case 'auth/popup-blocked':
      return 'Google sign-in popup was blocked by your browser. Please allow popups or sign in with email or phone.';
    case 'auth/unauthorized-domain':
      return `Sign-in is not yet authorized on "${host}". Add "${host}" to Authorized Domains in your authentication settings.`;
    case 'auth/operation-not-allowed':
      return 'This sign-in method is not yet enabled on the authentication project.';
    case 'auth/invalid-phone-number':
      return 'Please enter a valid mobile number with country code.';
    case 'auth/invalid-verification-code':
      return 'The 6-digit verification code is incorrect. Please check your SMS and retry.';
    case 'auth/code-expired':
      return 'Verification code expired. Tap Resend Code to get a new SMS.';
    case 'auth/captcha-check-failed':
      return 'Security check could not be verified. Please refresh and try again.';
    case 'auth/network-request-failed':
      return 'Network error while reaching authentication servers. Check your connection and retry.';
    default:
      return err?.message || 'Authentication failed. Please try again.';
  }
}

const AuthScreen: React.FC<AuthScreenProps> = ({ externalError, onOpenLegal }) => {
  const [mode, setMode] = useState<AuthTabMode>('signin');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Email auth state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Phone OTP auth state
  const [countryCode, setCountryCode] = useState('+91');
  const [phoneDigits, setPhoneDigits] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [confirmationResult, setConfirmationResult] = useState<ConfirmationResult | null>(null);
  const [otpResendCooldown, setOtpResendCooldown] = useState(0);
  const recaptchaRef = useRef<RecaptchaVerifier | null>(null);

  useEffect(() => {
    return () => {
      try {
        recaptchaRef.current?.clear();
      } catch {}
      recaptchaRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (otpResendCooldown <= 0) return;
    const t = setInterval(() => {
      setOtpResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(t);
  }, [otpResendCooldown]);

  const clearRecaptcha = () => {
    try {
      recaptchaRef.current?.clear();
    } catch {}
    recaptchaRef.current = null;
  };

  const switchMode = (next: AuthTabMode) => {
    setMode(next);
    setError('');
    setNotice('');
    if (next !== 'phone') {
      setConfirmationResult(null);
      setOtpCode('');
    }
  };

  const handleGoogleSignIn = async () => {
    setError('');
    setNotice('');
    setLoading(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (gErr: any) {
      if (gErr?.code === 'auth/popup-closed-by-user' || gErr?.code === 'auth/cancelled-popup-request') {
        return;
      }
      setError(mapFirebaseAuthError(gErr));
    } finally {
      setLoading(false);
    }
  };

  const getOrCreateRecaptcha = () => {
    clearRecaptcha();
    const verifier = new RecaptchaVerifier(auth, 'infra-recaptcha-container', {
      size: 'invisible',
    });
    recaptchaRef.current = verifier;
    return verifier;
  };

  const formatE164Phone = () => {
    const raw = phoneDigits.trim();
    if (raw.startsWith('+')) {
      const cleaned = `+${raw.slice(1).replace(/\D/g, '')}`;
      return cleaned;
    }
    const digitsOnly = raw.replace(/\D/g, '');
    return `${countryCode}${digitsOnly}`;
  };

  const handleSendPhoneOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setError('');
    setNotice('');

    const fullPhone = formatE164Phone();
    const digitsCount = fullPhone.replace(/\D/g, '').length;
    if (digitsCount < 8 || digitsCount > 15) {
      setError('Enter a valid phone number including digits (8-15 digits).');
      return;
    }

    setLoading(true);
    try {
      const verifier = getOrCreateRecaptcha();
      const result = await signInWithPhoneNumber(auth, fullPhone, verifier);
      setConfirmationResult(result);
      setOtpResendCooldown(60);
      setNotice(`Verification code sent via SMS to ${fullPhone}.`);
    } catch (phoneErr: any) {
      clearRecaptcha();
      setError(mapFirebaseAuthError(phoneErr));
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyPhoneOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');

    if (!confirmationResult) {
      setError('Request an SMS code first.');
      return;
    }
    const cleanedOtp = otpCode.replace(/\D/g, '');
    if (cleanedOtp.length !== 6) {
      setError('Enter the 6-digit SMS verification code.');
      return;
    }

    setLoading(true);
    try {
      await confirmationResult.confirm(cleanedOtp);
    } catch (otpErr: any) {
      setError(mapFirebaseAuthError(otpErr));
    } finally {
      setLoading(false);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError('Please enter a valid email address.');
      return;
    }

    if (mode === 'reset') {
      setLoading(true);
      try {
        await sendPasswordResetEmail(auth, trimmedEmail);
        setNotice(`Password reset link sent to ${trimmedEmail}. Check your inbox and spam folder.`);
      } catch (resetErr: any) {
        setError(mapFirebaseAuthError(resetErr));
      } finally {
        setLoading(false);
      }
      return;
    }

    if (!password || password.length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }

    if (mode === 'signup') {
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
      setLoading(true);
      try {
        const cred = await createUserWithEmailAndPassword(auth, trimmedEmail, password);
        if (cred.user && !cred.user.emailVerified) {
          const actionCodeSettings =
            typeof window !== 'undefined'
              ? { url: window.location.origin, handleCodeInApp: false }
              : undefined;
          await sendEmailVerification(cred.user, actionCodeSettings).catch(() => {});
          try {
            localStorage.setItem(`infra_verif_cooldown_${cred.user.uid}`, String(Date.now() + 60_000));
          } catch {}
        }
      } catch (signupErr: any) {
        setError(mapFirebaseAuthError(signupErr));
      } finally {
        setLoading(false);
      }
      return;
    }

    setLoading(true);
    try {
      await signInWithEmailAndPassword(auth, trimmedEmail, password);
    } catch (loginErr: any) {
      setError(mapFirebaseAuthError(loginErr));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen w-full flex items-center justify-center p-4 sm:p-6 relative overflow-hidden bg-[#000000]">
      <div id="infra-recaptcha-container" className="hidden" />
      <motion.div
        initial={{ opacity: 0, y: 18 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35 }}
        className="w-full max-w-md p-6 sm:p-9 rounded-[32px] relative z-10 border border-[#26262a] bg-[#141416] shadow-2xl"
      >
        <div className="flex flex-col items-center mb-6 text-center">
          <div className="mb-4">
            <InfraLogo size="lg" animated />
          </div>
          <h1 className="text-3xl font-black tracking-tight text-white mb-1.5">
            INFRA
          </h1>
          <p className="text-zinc-400 max-w-[300px] leading-relaxed text-xs sm:text-sm">
            Log in or sign up to access your private INFRA workspace.
          </p>
        </div>

        {/* Auth Method Switcher */}
        {mode !== 'reset' ? (
          <div className="grid grid-cols-3 gap-1.5 p-1 bg-[#0a0a0c] border border-[#26262a] rounded-2xl mb-5">
            <button
              type="button"
              onClick={() => switchMode('signin')}
              className={`min-h-[44px] rounded-xl text-xs font-bold transition-all cursor-pointer ${
                mode === 'signin'
                  ? 'bg-[#222228] text-white border border-white/15 shadow-sm'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => switchMode('signup')}
              className={`min-h-[44px] rounded-xl text-xs font-bold transition-all cursor-pointer ${
                mode === 'signup'
                  ? 'bg-[#222228] text-white border border-white/15 shadow-sm'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              Sign Up
            </button>
            <button
              type="button"
              onClick={() => switchMode('phone')}
              className={`min-h-[44px] rounded-xl text-xs font-bold transition-all cursor-pointer ${
                mode === 'phone'
                  ? 'bg-[#222228] text-white border border-white/15 shadow-sm'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              Phone OTP
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between mb-5 px-1">
            <button
              type="button"
              onClick={() => switchMode('signin')}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-400 hover:text-white transition-colors cursor-pointer min-h-[40px]"
            >
              <ArrowLeft size={14} />
              <span>Back to Sign In</span>
            </button>
            <span className="text-xs font-bold text-white">Reset Password</span>
          </div>
        )}

        {/* Google Sign-In */}
        {mode !== 'reset' && (
          <>
            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={loading}
              className="w-full min-h-[48px] py-3 px-4 bg-white text-gray-900 hover:bg-gray-100 rounded-2xl text-sm font-bold flex items-center justify-center gap-3 transition-all cursor-pointer shadow-lg active:scale-[0.98] disabled:opacity-50 mb-5"
            >
              <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
              </svg>
              <span>Continue with Google</span>
            </button>

            <div className="relative flex items-center justify-center mb-5">
              <div className="border-t border-white/10 w-full" />
              <span className="bg-[#141416] px-3 text-[11px] font-mono text-zinc-400 uppercase tracking-wider shrink-0">
                {mode === 'phone' ? 'or with phone number' : 'or with email'}
              </span>
              <div className="border-t border-white/10 w-full" />
            </div>
          </>
        )}

        {mode === 'phone' ? (
          confirmationResult ? (
            <form onSubmit={handleVerifyPhoneOtp} className="space-y-4">
              <div className="space-y-2">
                <label className="text-xs font-semibold text-zinc-300 block text-left">
                  Enter 6-digit verification code
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="000000"
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                  className="w-full min-h-[48px] bg-[#0a0a0c] border border-[#26262a] rounded-2xl py-3 px-4 text-center tracking-[0.45em] font-mono text-lg text-white placeholder:text-zinc-600 focus:outline-none focus:ring-2 focus:ring-[#4285f4]/60"
                  required
                />
              </div>

              <button
                type="submit"
                disabled={loading || otpCode.length < 6}
                className="w-full min-h-[48px] flex items-center justify-center gap-2 bg-[#4285f4] hover:bg-[#3b78e7] text-white font-bold py-3 px-6 rounded-2xl transition-all active:scale-[0.98] disabled:opacity-50 cursor-pointer text-sm shadow-lg"
              >
                {loading ? (
                  <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                ) : (
                  <>
                    <CheckCircle2 size={17} />
                    <span>Verify &amp; Sign In</span>
                  </>
                )}
              </button>

              <div className="flex items-center justify-between text-xs pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setConfirmationResult(null);
                    setOtpCode('');
                    setNotice('');
                    setError('');
                  }}
                  className="text-zinc-400 hover:text-white py-2 cursor-pointer"
                >
                  Change number
                </button>
                <button
                  type="button"
                  disabled={otpResendCooldown > 0 || loading}
                  onClick={() => void handleSendPhoneOtp()}
                  className="text-[#60a5fa] hover:text-white disabled:text-zinc-500 py-2 cursor-pointer"
                >
                  {otpResendCooldown > 0 ? `Resend in ${otpResendCooldown}s` : 'Resend Code'}
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleSendPhoneOtp} className="space-y-4">
              <div className="flex gap-2">
                <select
                  aria-label="Country code"
                  value={countryCode}
                  onChange={(e) => setCountryCode(e.target.value)}
                  className="min-h-[48px] bg-[#0a0a0c] border border-[#26262a] rounded-2xl px-3 text-xs font-mono text-white focus:outline-none focus:ring-2 focus:ring-[#4285f4]/60 shrink-0"
                >
                  {COUNTRY_CODES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.label}
                    </option>
                  ))}
                </select>
                <div className="relative flex-1">
                  <Smartphone className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-400" size={17} />
                  <input
                    type="tel"
                    autoComplete="tel"
                    placeholder="Phone number"
                    value={phoneDigits}
                    onChange={(e) => setPhoneDigits(e.target.value)}
                    className="w-full min-h-[48px] bg-[#0a0a0c] border border-[#26262a] rounded-2xl py-3 pl-10 pr-4 text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#4285f4]/60 text-sm"
                    required
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[48px] flex items-center justify-center gap-2.5 bg-[#4285f4] hover:bg-[#3b78e7] text-white font-bold py-3 px-6 rounded-2xl transition-all active:scale-[0.98] disabled:opacity-50 cursor-pointer text-sm shadow-lg"
              >
                {loading ? (
                  <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                ) : (
                  <>
                    <Smartphone size={17} />
                    <span>Send SMS Code</span>
                  </>
                )}
              </button>
            </form>
          )
        ) : (
          <form onSubmit={handleEmailSubmit} className="space-y-4">
            <div className="space-y-3">
              <div className="relative">
                <Mail className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-400" size={17} />
                <input
                  type="email"
                  autoComplete="email"
                  placeholder="Email address"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full min-h-[48px] bg-[#0a0a0c] border border-[#26262a] rounded-2xl py-3 pl-11 pr-4 text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#4285f4]/60 transition-all text-sm"
                  required
                />
              </div>

              {mode !== 'reset' && (
                <div className="relative">
                  <Lock className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-400" size={17} />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                    placeholder="Password (min 6 characters)"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full min-h-[48px] bg-[#0a0a0c] border border-[#26262a] rounded-2xl py-3 pl-11 pr-11 text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#4285f4]/60 transition-all text-sm"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 text-zinc-400 hover:text-white cursor-pointer"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              )}

              {mode === 'signup' && (
                <div className="relative">
                  <Lock className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-400" size={17} />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="Confirm password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="w-full min-h-[48px] bg-[#0a0a0c] border border-[#26262a] rounded-2xl py-3 pl-11 pr-4 text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#4285f4]/60 transition-all text-sm"
                    required
                  />
                </div>
              )}
            </div>

            {mode === 'signin' && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => switchMode('reset')}
                  className="text-xs text-[#4285f4] hover:text-[#60a5fa] font-medium cursor-pointer py-1"
                >
                  Forgot password?
                </button>
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full min-h-[48px] flex items-center justify-center gap-2.5 bg-[#4285f4] hover:bg-[#3b78e7] text-white font-bold py-3 px-6 rounded-2xl transition-all active:scale-[0.98] disabled:opacity-50 cursor-pointer text-sm shadow-lg"
            >
              {loading ? (
                <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
              ) : mode === 'reset' ? (
                <>
                  <KeyRound size={17} />
                  <span>Send Reset Link</span>
                </>
              ) : mode === 'signup' ? (
                <>
                  <UserPlus size={17} />
                  <span>Create Account</span>
                </>
              ) : (
                <>
                  <LogIn size={17} />
                  <span>Sign In</span>
                </>
              )}
            </button>
          </form>
        )}

        {(error || externalError) && (
          <div
            role="alert"
            className="mt-4 p-3.5 bg-red-500/10 border border-red-500/25 rounded-2xl text-red-300 text-xs text-left leading-relaxed"
          >
            {error || externalError}
          </div>
        )}

        {notice && (
          <div
            role="status"
            className="mt-4 p-3.5 bg-emerald-500/10 border border-emerald-500/25 rounded-2xl text-emerald-300 text-xs text-left leading-relaxed flex items-start gap-2"
          >
            <CheckCircle2 size={16} className="shrink-0 mt-0.5 text-emerald-400" />
            <span>{notice}</span>
          </div>
        )}

        <div className="mt-6 pt-4 border-t border-white/10 text-center space-y-2">
          <p className="text-[11px] text-zinc-400 leading-relaxed">
            By signing in or creating an account, you agree to our{' '}
            <button
              type="button"
              onClick={() => onOpenLegal?.('terms')}
              className="text-zinc-200 hover:text-white underline underline-offset-2 cursor-pointer"
            >
              Terms &amp; Conditions
            </button>{' '}
            and{' '}
            <button
              type="button"
              onClick={() => onOpenLegal?.('privacy')}
              className="text-zinc-200 hover:text-white underline underline-offset-2 cursor-pointer"
            >
              Privacy Policy
            </button>
            .
          </p>
        </div>
      </motion.div>
    </div>
  );
};

export default AuthScreen;

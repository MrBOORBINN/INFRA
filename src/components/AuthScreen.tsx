import React, { useState } from 'react';
import { motion } from 'motion/react';
import { Sparkles, Mail, Lock, UserPlus, LogIn, ArrowRight, Zap, ExternalLink, AlertTriangle } from 'lucide-react';
import LiquidBackground from './LiquidBackground';
import { signInWithEmailAndPassword, createUserWithEmailAndPassword, signInWithPopup, signInAnonymously } from 'firebase/auth';
import { auth, googleProvider } from '../firebase';

interface AuthScreenProps {
  onGuestLogin?: (guestUser: any) => void;
  externalError?: string | null;
}

const AuthScreen: React.FC<AuthScreenProps> = ({ onGuestLogin, externalError }) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [showConsoleGuide, setShowConsoleGuide] = useState(false);
  const [isLogin, setIsLogin] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const handleGuestSignIn = async () => {
    setError('');
    setShowConsoleGuide(false);
    setLoading(true);
    try {
      try { localStorage.removeItem('infra_guest_user'); } catch {}
      const cred = await signInAnonymously(auth);
      if (onGuestLogin) {
        onGuestLogin(cred.user);
      }
    } catch (gErr: any) {
      if (gErr?.code === 'auth/operation-not-allowed' || gErr?.code === 'auth/admin-restricted-operation') {
        setError('Guest (Anonymous) sign-in is disabled in Firebase Console. Please enable Anonymous auth or sign in with Google/Email.');
        setShowConsoleGuide(true);
      } else {
        setError(gErr?.message || 'Guest access is currently unavailable.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError('');
    setShowConsoleGuide(false);
    setLoading(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (gErr: any) {
      if (gErr?.code === 'auth/popup-closed-by-user' || gErr?.code === 'auth/cancelled-popup-request') {
        // User closed the popup, no action needed
      } else if (gErr?.code === 'auth/popup-blocked') {
        setError('Popup was blocked by your browser. Please allow popups for this site, or click "Instant Demo / Guest Access" below.');
      } else if (gErr?.code === 'auth/operation-not-allowed') {
        setError('Google sign-in is not enabled in Firebase Console. You can enter with Instant Demo / Guest Access.');
      } else {
        setError(gErr?.message || 'Google sign-in could not be completed. You can use Instant Demo / Guest Access below.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent, forceSignup = false) => {
    e.preventDefault();
    setError('');
    setShowConsoleGuide(false);
    const trimmedEmail = email.trim();

    if (!trimmedEmail) {
      setError('Please enter your email address.');
      return;
    }
    if (!password || password.length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }

    setLoading(true);

    try {
      if (isLogin && !forceSignup) {
        // Attempt login first
        try {
          await signInWithEmailAndPassword(auth, trimmedEmail, password);
          return;
        } catch (loginErr: any) {
          const code = loginErr?.code || '';
          
          if (code === 'auth/operation-not-allowed' || loginErr?.message?.includes('operation-not-allowed')) {
            setError('Email/Password provider is not enabled in Firebase Console for this project. Please sign in with "Continue with Google" or "Instant Demo / Guest Access" below.');
            setShowConsoleGuide(true);
            return;
          }

          if (code === 'auth/invalid-credential' || code === 'auth/user-not-found' || loginErr?.message?.includes('invalid-credential')) {
            try {
              await createUserWithEmailAndPassword(auth, trimmedEmail, password);
              return;
            } catch (createErr: any) {
              const createCode = createErr?.code || '';
              if (createCode === 'auth/operation-not-allowed' || createErr?.message?.includes('operation-not-allowed')) {
                setError('Email/Password provider is not enabled in Firebase Console for this project. Please sign in with "Continue with Google" or "Instant Demo / Guest Access" below.');
                setShowConsoleGuide(true);
              } else if (createCode === 'auth/email-already-in-use') {
                setError('Incorrect password for this email. Please check your password and try again.');
              } else if (createCode === 'auth/weak-password') {
                setError('Password should be at least 6 characters long.');
              } else if (createCode === 'auth/invalid-email') {
                setError('Please enter a valid email address.');
              } else {
                setError(createErr?.message || 'Authentication failed. Please verify your credentials.');
              }
              return;
            }
          } else if (code === 'auth/wrong-password') {
            setError('Incorrect password. Please verify your password and try again.');
            return;
          } else if (code === 'auth/too-many-requests') {
            setError('Too many failed attempts. Please wait a moment before trying again.');
            return;
          } else {
            setError(loginErr?.message || 'Failed to sign in. Please try again.');
            return;
          }
        }
      } else {
        // Explicit sign up mode
        try {
          await createUserWithEmailAndPassword(auth, trimmedEmail, password);
          return;
        } catch (createErr: any) {
          const code = createErr?.code || '';
          if (code === 'auth/operation-not-allowed' || createErr?.message?.includes('operation-not-allowed')) {
            setError('Email/Password provider is not enabled in Firebase Console for this project. Please sign in with "Continue with Google" or "Instant Demo / Guest Access" below.');
            setShowConsoleGuide(true);
            return;
          }
          if (code === 'auth/email-already-in-use') {
            try {
              await signInWithEmailAndPassword(auth, trimmedEmail, password);
              return;
            } catch {
              setError('An account with this email already exists. Please switch to Sign In or enter the correct password.');
              setIsLogin(true);
              return;
            }
          } else if (code === 'auth/weak-password') {
            setError('Password should be at least 6 characters long.');
            return;
          } else if (code === 'auth/invalid-email') {
            setError('Please enter a valid email address.');
            return;
          } else {
            setError(createErr?.message || 'Failed to create account.');
            return;
          }
        }
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen w-full flex items-center justify-center p-4 sm:p-6 relative overflow-hidden bg-[#0A0A0C]">
      <LiquidBackground imageUrl={null} />
      <motion.div 
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-md glass-card p-6 sm:p-10 rounded-[36px] relative z-10 border border-white/10 bg-[#141416]/90 backdrop-blur-2xl shadow-2xl"
      >
        <div className="flex flex-col items-center mb-6 text-center">
          <div className="w-18 h-18 sm:w-20 sm:h-20 rounded-[28px] bg-[#1F1F24] border border-white/15 flex items-center justify-center mb-4 sm:mb-5 shadow-2xl overflow-hidden">
            <Sparkles size={38} className="text-white" />
          </div>
          <h1 className="text-3xl sm:text-4xl font-black tracking-tighter bg-clip-text text-transparent bg-gradient-to-r from-white to-white/60 mb-1.5">
            INFRA
          </h1>
          <p className="text-[#8e918f] max-w-[280px] leading-relaxed text-xs sm:text-sm">
            Intelligent Android AI companion with 70 free credits & live voice intelligence.
          </p>
        </div>

        {/* Primary Action: Google Sign-In & Instant Demo */}
        <div className="space-y-3 mb-6">
          <button
            type="button"
            onClick={handleGoogleSignIn}
            disabled={loading}
            className="w-full min-h-[50px] py-3 px-4 bg-white text-gray-900 hover:bg-gray-100 rounded-2xl text-sm font-bold flex items-center justify-center gap-3 transition-all cursor-pointer shadow-lg active:scale-98"
          >
            <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24">
              <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
              <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
              <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
              <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
            </svg>
            <span>Continue with Google</span>
          </button>

          <button
            type="button"
            onClick={handleGuestSignIn}
            disabled={loading}
            className="w-full min-h-[50px] py-3 px-4 bg-[#1F1F24] hover:bg-[#2A2A32] border border-white/15 rounded-2xl text-white text-sm font-bold flex items-center justify-center gap-2.5 transition-all cursor-pointer active:scale-98"
          >
            <Zap size={18} className="text-white" />
            <span>Instant Demo / Guest Access (10 Free Chat Credits)</span>
          </button>
        </div>

        {/* Divider */}
        <div className="relative flex items-center justify-center mb-6">
          <div className="border-t border-white/10 w-full" />
          <span className="bg-[#141416] px-3 text-[11px] font-mono text-[#8e918f] uppercase tracking-wider shrink-0">
            or with email & password
          </span>
          <div className="border-t border-white/10 w-full" />
        </div>

        {/* Email & Password Form */}
        <form onSubmit={(e) => handleSubmit(e, false)} className="space-y-4">
          <div className="space-y-3">
            <div className="relative">
              <Mail className="absolute left-4 top-1/2 -translate-y-1/2 text-[#8e918f]" size={18} />
              <input
                type="email"
                placeholder="Email address"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full bg-white/5 border border-white/10 rounded-2xl py-3.5 pl-12 pr-4 text-white focus:outline-none focus:ring-2 focus:ring-[#4285f4]/50 transition-all text-sm"
                required
              />
            </div>
            <div className="relative">
              <Lock className="absolute left-4 top-1/2 -translate-y-1/2 text-[#8e918f]" size={18} />
              <input
                type="password"
                placeholder="Password (min 6 characters)"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full bg-white/5 border border-white/10 rounded-2xl py-3.5 pl-12 pr-4 text-white focus:outline-none focus:ring-2 focus:ring-[#4285f4]/50 transition-all text-sm"
                required
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full min-h-[50px] flex items-center justify-center gap-2.5 bg-[#25252A] hover:bg-[#32323A] border border-white/10 text-white font-bold py-3.5 px-6 rounded-2xl transition-all active:scale-[0.98] disabled:opacity-50 cursor-pointer text-sm"
          >
            {loading ? (
              <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
            ) : (
              <>
                {isLogin ? <LogIn size={18} /> : <UserPlus size={18} />}
                <span>{isLogin ? 'Sign In with Email' : 'Create Account'}</span>
              </>
            )}
          </button>

          {/* Error Message & Console Activation Guide */}
          {(error || externalError) && (
            <div className="p-4 bg-red-500/10 border border-red-500/20 rounded-2xl text-red-300 text-xs text-left space-y-2">
              <p className="leading-relaxed">{error || externalError}</p>
              {showConsoleGuide && (
                <div className="pt-2 border-t border-red-500/20 space-y-2">
                  <div className="text-[11px] text-gray-300">
                    To enable Email/Password login for your project:
                    <ol className="list-decimal pl-4 mt-1 space-y-0.5 text-gray-400">
                      <li>Go to Firebase Console &gt; Authentication &gt; Sign-in method</li>
                      <li>Click "Email/Password" and toggle "Enable"</li>
                      <li>Click "Save"</li>
                    </ol>
                  </div>
                  <a
                    href="https://console.firebase.google.com/project/gen-lang-client-0140681773/authentication/providers"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-500/20 hover:bg-red-500/30 text-white text-xs font-semibold transition-colors"
                  >
                    <span>Open Firebase Console</span>
                    <ExternalLink size={12} />
                  </a>
                </div>
              )}
            </div>
          )}
        </form>

        <div className="mt-5 text-center">
          <button 
            type="button"
            onClick={() => {
              setIsLogin(!isLogin);
              setError('');
              setShowConsoleGuide(false);
            }}
            className="text-xs sm:text-sm text-[#8e918f] hover:text-white transition-colors cursor-pointer"
          >
            {isLogin ? "Don't have an account? Create one" : "Already have an account? Sign in"}
          </button>
        </div>

        <p className="mt-6 text-[10px] text-[#8e918f] leading-relaxed text-center opacity-50">
          By continuing, you agree to INFRA's Terms of Service and Privacy Policy. All chats and messages are saved securely.
        </p>
      </motion.div>
    </div>
  );
};

export default AuthScreen;

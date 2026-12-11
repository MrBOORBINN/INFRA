import React from 'react';
import { ArrowLeft, ShieldCheck, FileText, Lock, Database, Globe, Trash2, AlertCircle } from 'lucide-react';
import InfraLogo from './InfraLogo';

export type LegalDocType = 'privacy' | 'terms';

interface LegalPagesProps {
  activePage: LegalDocType;
  onNavigate: (page: LegalDocType) => void;
  onBack: () => void;
}

export const LegalPages: React.FC<LegalPagesProps> = ({ activePage, onNavigate, onBack }) => {
  const isPrivacy = activePage === 'privacy';
  const lastUpdated = '2026-12-04';

  return (
    <div className="min-h-screen w-full bg-black text-[#e3e3e3] flex flex-col">
      <header className="sticky top-0 z-20 bg-black/95 backdrop-blur-md border-b border-white/10 px-4 sm:px-8 py-3.5">
        <div className="max-w-4xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onBack}
              className="min-h-[44px] min-w-[44px] px-3 rounded-xl bg-[#141416] hover:bg-[#1c1c20] border border-white/10 text-zinc-200 flex items-center gap-2 text-xs font-semibold transition-colors cursor-pointer"
              aria-label="Back to INFRA"
            >
              <ArrowLeft size={16} />
              <span>Back</span>
            </button>
            <InfraLogo size="sm" showWordmark />
          </div>

          <div className="flex items-center gap-1.5 bg-[#141416] border border-white/10 rounded-xl p-1">
            <button
              type="button"
              onClick={() => onNavigate('privacy')}
              className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                isPrivacy ? 'bg-[#4285f4] text-white' : 'text-[#8e918f] hover:text-white'
              }`}
            >
              Privacy Policy
            </button>
            <button
              type="button"
              onClick={() => onNavigate('terms')}
              className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                !isPrivacy ? 'bg-[#4285f4] text-white' : 'text-[#8e918f] hover:text-white'
              }`}
            >
              Terms &amp; Conditions
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-8 py-8 sm:py-12 space-y-6">
        <div className="p-6 sm:p-8 rounded-3xl bg-[#141416] border border-white/10 space-y-3">
          <div className="flex items-center gap-2.5 text-xs font-mono text-[#38bdf8] uppercase tracking-wider">
            {isPrivacy ? <ShieldCheck size={16} /> : <FileText size={16} />}
            <span>INFRA Legal Documentation</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
            {isPrivacy ? 'Privacy Policy' : 'Terms & Conditions'}
          </h1>
          <p className="text-xs text-[#8e918f]">Effective Date: {lastUpdated} · Applies to INFRA Web &amp; Mobile Workspace</p>
        </div>

        <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/25 flex items-start gap-3 text-xs text-amber-200 leading-relaxed">
          <AlertCircle size={16} className="shrink-0 mt-0.5 text-amber-400" />
          <p>
            <strong>Compliance Notice:</strong> This policy reflects INFRA's actual technical implementation. Before public or commercial distribution, have qualified legal counsel review these documents against your operating jurisdiction (e.g., DPDP Act, GDPR, CCPA).
          </p>
        </div>

        {isPrivacy ? (
          <div className="space-y-5 text-sm leading-relaxed text-zinc-300">
            <section className="p-6 rounded-3xl bg-[#141416] border border-white/10 space-y-2.5">
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <Lock size={16} className="text-[#4285f4]" />
                1. Account &amp; Authentication Information
              </h2>
              <p>
                INFRA authenticates every session using Firebase Authentication (Google Sign-In or Email &amp; Password). We store your account identifier (UID), email address, verification status, display name, and profile avatar URL solely to identify and isolate your workspace. Anonymous or unauthenticated access is disabled.
              </p>
            </section>

            <section className="p-6 rounded-3xl bg-[#141416] border border-white/10 space-y-2.5">
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <Database size={16} className="text-[#8b5cf6]" />
                2. Conversations, Files &amp; 350 MB Private Cloud Storage
              </h2>
              <p>
                Your conversation history, notebook snippets, user preferences, memory entries, and uploaded files are partitioned strictly under your authenticated UID in Firebase Firestore, Firebase Storage, and local IndexedDB cache. Other users cannot access your data. INFRA enforces up to 350 MB of Private Cloud storage per user and checks inline chat attachments for safe formats and size bounds.
              </p>
            </section>

            <section className="p-6 rounded-3xl bg-[#141416] border border-white/10 space-y-2.5">
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <Globe size={16} className="text-[#22d3ee]" />
                3. AI Model Processing, Camera &amp; Web Grounding
              </h2>
              <p>
                When you send a prompt, attach a document or photo, capture a snapshot via your camera, or activate Live Web Research, the selected content is sent over TLS to INFRA's backend server, which routes requests through configured AI model providers without exposing server API keys to your browser. Camera and microphone access run strictly on explicit user action and never record in the background.
              </p>
            </section>

            <section className="p-6 rounded-3xl bg-[#141416] border border-white/10 space-y-2.5">
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <Trash2 size={16} className="text-rose-400" />
                4. Data Export, Retention &amp; Account Deletion
              </h2>
              <p>
                You retain full ownership of your data. In <strong>Settings &rarr; Privacy Center</strong>, you can export your profile, chats, memories, and preferences as JSON at any time, or execute full account deletion to erase your server records, Firestore collections, and authentication account permanently.
              </p>
            </section>
          </div>
        ) : (
          <div className="space-y-5 text-sm leading-relaxed text-zinc-300">
            <section className="p-6 rounded-3xl bg-[#141416] border border-white/10 space-y-2.5">
              <h2 className="text-base font-bold text-white">1. Acceptance &amp; Account Responsibility</h2>
              <p>
                By signing in to or using INFRA, you agree to these Terms &amp; Conditions and our Privacy Policy. You are responsible for safeguarding your login credentials, ensuring accurate account verification, and maintaining lawful use of all generated outputs.
              </p>
            </section>

            <section className="p-6 rounded-3xl bg-[#141416] border border-white/10 space-y-2.5">
              <h2 className="text-base font-bold text-white">2. Acceptable Use &amp; Safety Standards</h2>
              <p>
                You agree not to use INFRA to generate harmful, illegal, abusive, or deceptive material, probe or bypass server authentication and rate limits, upload malicious executables, or submit sensitive regulated credentials in prompts. INFRA enforces automated safety checks, credit quotas, and age-tier safeguards where applicable.
              </p>
            </section>

            <section className="p-6 rounded-3xl bg-[#141416] border border-white/10 space-y-2.5">
              <h2 className="text-base font-bold text-white">3. AI Outputs &amp; Accuracy Disclaimer</h2>
              <p>
                AI responses generated by INFRA ATOM, INFRA VOLT, INFRA CORE, INFRA CODE, INFRA VISION, and INFRA RESEARCH are provided for informational and productivity assistance. Outputs—including code, summaries, calculations, and web-grounded citations—may occasionally be incomplete or inaccurate and should be independently reviewed before production, legal, financial, or medical reliance.
              </p>
            </section>

            <section className="p-6 rounded-3xl bg-[#141416] border border-white/10 space-y-2.5">
              <h2 className="text-base font-bold text-white">4. Service Availability &amp; Quotas</h2>
              <p>
                INFRA operates with daily credit allowances and rate limits to protect service stability. Features may evolve over time, and accounts may be suspended if automated abuse, unauthorized access attempts, or policy violations occur.
              </p>
            </section>
          </div>
        )}
      </main>
    </div>
  );
};

export default LegalPages;

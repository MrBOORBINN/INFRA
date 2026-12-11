import React from 'react';
import { cn } from '../../lib/utils';

export type InfraIconName =
  | 'thinking'
  | 'deep_research'
  | 'study'
  | 'github'
  | 'infra'
  | 'plugins'
  | 'memory'
  | 'personality'
  | 'email'
  | 'calendar'
  | 'contacts'
  | 'wallet'
  | 'passwords'
  | 'location'
  | 'hub'
  | 'account'
  | 'general'
  | 'voice'
  | 'storage'
  | 'security'
  | 'privacy'
  | 'history'
  | 'ads'
  | 'notifications'
  | 'legal'
  | 'credits'
  | 'bots';

export type InfraIconSize = 'xs' | 'sm' | 'md' | 'lg';

interface InfraIconProps {
  name: InfraIconName;
  size?: InfraIconSize;
  className?: string;
}

const SIZE_CLASSES: Record<InfraIconSize, { box: string; svg: string }> = {
  xs: { box: 'w-6 h-6 rounded-lg', svg: 'w-3.5 h-3.5' },
  sm: { box: 'w-8 h-8 rounded-xl', svg: 'w-4 h-4' },
  md: { box: 'w-10 h-10 rounded-2xl', svg: 'w-5 h-5' },
  lg: { box: 'w-12 h-12 rounded-2xl', svg: 'w-6 h-6' },
};

const ICON_BACKGROUNDS: Record<InfraIconName, string> = {
  thinking: 'bg-gradient-to-br from-violet-500/25 via-purple-500/20 to-fuchsia-500/25 border-violet-400/35 text-violet-200',
  deep_research: 'bg-gradient-to-br from-cyan-500/25 via-sky-500/20 to-blue-500/25 border-cyan-400/35 text-cyan-200',
  study: 'bg-gradient-to-br from-amber-500/25 via-orange-500/20 to-yellow-500/25 border-amber-400/35 text-amber-200',
  github: 'bg-gradient-to-br from-slate-500/30 via-zinc-700/30 to-neutral-800/40 border-white/20 text-white',
  infra: 'bg-gradient-to-br from-blue-500/30 via-indigo-500/25 to-cyan-500/20 border-blue-400/40 text-white',
  plugins: 'bg-gradient-to-br from-teal-500/25 via-emerald-500/20 to-cyan-500/25 border-teal-400/35 text-teal-200',
  memory: 'bg-gradient-to-br from-pink-500/25 via-rose-500/20 to-fuchsia-500/25 border-pink-400/35 text-pink-200',
  personality: 'bg-gradient-to-br from-indigo-500/25 via-violet-500/20 to-purple-500/25 border-indigo-400/35 text-indigo-200',
  email: 'bg-gradient-to-br from-rose-500/25 via-red-500/20 to-orange-500/25 border-rose-400/35 text-rose-200',
  calendar: 'bg-gradient-to-br from-blue-500/25 via-sky-500/20 to-indigo-500/25 border-blue-400/35 text-blue-200',
  contacts: 'bg-gradient-to-br from-emerald-500/25 via-green-500/20 to-teal-500/25 border-emerald-400/35 text-emerald-200',
  wallet: 'bg-gradient-to-br from-amber-500/30 via-yellow-500/20 to-orange-500/25 border-amber-400/40 text-amber-200',
  passwords: 'bg-gradient-to-br from-zinc-500/25 via-slate-600/25 to-neutral-700/30 border-white/20 text-zinc-200',
  location: 'bg-gradient-to-br from-sky-500/25 via-cyan-500/20 to-emerald-500/25 border-sky-400/35 text-sky-200',
  hub: 'bg-gradient-to-br from-blue-500/20 via-indigo-500/15 to-purple-500/20 border-blue-400/30 text-blue-200',
  account: 'bg-gradient-to-br from-sky-500/20 via-blue-500/15 to-indigo-500/20 border-sky-400/30 text-sky-200',
  general: 'bg-gradient-to-br from-slate-500/25 via-zinc-500/20 to-neutral-600/25 border-white/20 text-zinc-200',
  voice: 'bg-gradient-to-br from-fuchsia-500/25 via-purple-500/20 to-pink-500/25 border-fuchsia-400/35 text-fuchsia-200',
  storage: 'bg-gradient-to-br from-amber-500/20 via-orange-500/20 to-red-500/20 border-amber-400/30 text-amber-200',
  security: 'bg-gradient-to-br from-emerald-500/25 via-green-500/20 to-lime-500/20 border-emerald-400/35 text-emerald-200',
  privacy: 'bg-gradient-to-br from-cyan-500/25 via-teal-500/20 to-emerald-500/20 border-cyan-400/35 text-cyan-200',
  history: 'bg-gradient-to-br from-violet-500/25 via-indigo-500/20 to-blue-500/20 border-violet-400/35 text-violet-200',
  ads: 'bg-gradient-to-br from-lime-500/20 via-emerald-500/15 to-teal-500/20 border-lime-400/30 text-lime-200',
  notifications: 'bg-gradient-to-br from-orange-500/25 via-amber-500/20 to-yellow-500/20 border-orange-400/35 text-orange-200',
  legal: 'bg-gradient-to-br from-neutral-500/25 via-zinc-600/20 to-stone-600/25 border-white/20 text-zinc-200',
  credits: 'bg-gradient-to-br from-amber-500/30 via-orange-500/25 to-yellow-500/25 border-amber-400/40 text-amber-300',
  bots: 'bg-gradient-to-br from-blue-500/25 via-cyan-500/20 to-teal-500/25 border-blue-400/35 text-blue-200',
};

function renderGlyph(name: InfraIconName, svgClass: string) {
  switch (name) {
    case 'thinking':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <path d="M9 18h6M10 21h4" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
          <path
            d="M12 3a6.5 6.5 0 0 0-4.2 11.45c.68.58 1.2 1.35 1.35 2.25h5.7c.15-.9.67-1.67 1.35-2.25A6.5 6.5 0 0 0 12 3Z"
            fill="currentColor"
            fillOpacity="0.22"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <circle cx="12" cy="9.5" r="1.6" fill="currentColor" />
        </svg>
      );
    case 'deep_research':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <circle cx="10.5" cy="10.5" r="6.5" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.8" />
          <path d="M4.5 10.5h12M10.5 4c1.9 1.9 1.9 11.1 0 13" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
          <path d="m15.5 15.5 4.5 4.5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
        </svg>
      );
    case 'study':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <path
            d="M3 9.2 12 4.5l9 4.7-9 4.7-9-4.7Z"
            fill="currentColor"
            fillOpacity="0.24"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <path d="M6.5 11.5v5c0 1.4 2.46 2.75 5.5 2.75s5.5-1.35 5.5-2.75v-5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
          <path d="M20.5 10.5v5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
        </svg>
      );
    case 'github':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={svgClass} aria-hidden="true">
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M12 2.25a9.75 9.75 0 0 0-3.08 19c.49.09.67-.21.67-.47v-1.66c-2.72.59-3.29-1.15-3.29-1.15-.44-1.13-1.08-1.43-1.08-1.43-.89-.61.07-.6.07-.6.98.07 1.5 1.01 1.5 1.01.87 1.5 2.29 1.07 2.85.82.09-.63.34-1.07.62-1.32-2.17-.25-4.46-1.09-4.46-4.84 0-1.07.38-1.94 1.01-2.63-.1-.25-.44-1.25.1-2.6 0 0 .82-.26 2.68 1a9.35 9.35 0 0 1 4.88 0c1.86-1.26 2.68-1 2.68-1 .54 1.35.2 2.35.1 2.6.63.69 1.01 1.56 1.01 2.63 0 3.76-2.29 4.59-4.47 4.83.35.3.66.9.66 1.82v2.7c0 .26.18.57.68.47A9.75 9.75 0 0 0 12 2.25Z"
          />
        </svg>
      );
    case 'infra':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <path
            d="M12 3.2 14.3 9.7 20.8 12 14.3 14.3 12 20.8 9.7 14.3 3.2 12 9.7 9.7 12 3.2Z"
            fill="currentColor"
            fillOpacity="0.25"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <circle cx="18.2" cy="5.8" r="1.4" fill="currentColor" />
          <circle cx="5.8" cy="18.2" r="1.4" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
    case 'plugins':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <path
            d="M9.5 4.5a2 2 0 1 1 4 0V6H17a1.5 1.5 0 0 1 1.5 1.5V11H20a2 2 0 1 1 0 4h-1.5v3.5A1.5 1.5 0 0 1 17 20H6.5A1.5 1.5 0 0 1 5 18.5V15h1.5a2 2 0 1 0 0-4H5V7.5A1.5 1.5 0 0 1 6.5 6h3V4.5Z"
            fill="currentColor"
            fillOpacity="0.22"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'memory':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <path
            d="M9 4.5a3.5 3.5 0 0 0-3.5 3.5c0 .4.07.78.2 1.13A3.5 3.5 0 0 0 4.5 12c0 1.3.7 2.43 1.75 3.03A3.25 3.25 0 0 0 9.5 19.5h1V4.5H9Zm6 0h-1.5v15h1a3.25 3.25 0 0 0 3.25-4.47A3.5 3.5 0 0 0 19.5 12a3.5 3.5 0 0 0-1.2-2.87c.13-.35.2-.73.2-1.13A3.5 3.5 0 0 0 15 4.5Z"
            fill="currentColor"
            fillOpacity="0.22"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'personality':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <circle cx="12" cy="12" r="8.2" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.75" />
          <circle cx="9.2" cy="10.2" r="1.15" fill="currentColor" />
          <circle cx="14.8" cy="10.2" r="1.15" fill="currentColor" />
          <path d="M8.8 14.3c.85 1.25 2 1.9 3.2 1.9s2.35-.65 3.2-1.9" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
        </svg>
      );
    case 'email':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <rect x="3.2" y="5.5" width="17.6" height="13" rx="2.6" fill="currentColor" fillOpacity="0.2" stroke="currentColor" strokeWidth="1.75" />
          <path d="m4.8 7.5 7.2 5.4 7.2-5.4" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'calendar':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" fill="currentColor" fillOpacity="0.2" stroke="currentColor" strokeWidth="1.75" />
          <path d="M3.5 9.5h17M8 3.2v3.3M16 3.2v3.3" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
          <rect x="7.5" y="12.5" width="3" height="3" rx="0.7" fill="currentColor" />
          <rect x="13.5" y="12.5" width="3" height="3" rx="0.7" fill="currentColor" opacity="0.6" />
        </svg>
      );
    case 'contacts':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <circle cx="10.5" cy="8.5" r="3.4" fill="currentColor" fillOpacity="0.24" stroke="currentColor" strokeWidth="1.75" />
          <path d="M4.2 19a6.3 6.3 0 0 1 12.6 0" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
          <circle cx="17.5" cy="9.2" r="2.1" stroke="currentColor" strokeWidth="1.6" />
          <path d="M17.5 14a4.2 4.2 0 0 1 3.3 3.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case 'wallet':
    case 'credits':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <rect x="3.2" y="6" width="17.6" height="13" rx="2.8" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.75" />
          <path d="M15.2 11h5.6v3.5h-5.6a1.75 1.75 0 0 1 0-3.5Z" fill="currentColor" fillOpacity="0.35" stroke="currentColor" strokeWidth="1.6" />
          <circle cx="16.1" cy="12.75" r="0.9" fill="currentColor" />
          <path d="M6.5 6 15.5 3.6a1.2 1.2 0 0 1 1.5 1.15V6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case 'passwords':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <circle cx="8.5" cy="12" r="3.8" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.75" />
          <circle cx="8.5" cy="12" r="1.2" fill="currentColor" />
          <path d="M12.3 12H20.5M17.2 12v3M20 12v2.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );
    case 'location':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <path
            d="M12 21s6.2-5.45 6.2-10.8a6.2 6.2 0 1 0-12.4 0C5.8 15.55 12 21 12 21Z"
            fill="currentColor"
            fillOpacity="0.22"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <circle cx="12" cy="10.2" r="2.2" fill="currentColor" />
        </svg>
      );
    case 'hub':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <rect x="4" y="4" width="7" height="7" rx="2" fill="currentColor" fillOpacity="0.28" stroke="currentColor" strokeWidth="1.6" />
          <rect x="13" y="4" width="7" height="7" rx="2" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.6" />
          <rect x="4" y="13" width="7" height="7" rx="2" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.6" />
          <rect x="13" y="13" width="7" height="7" rx="2" fill="currentColor" fillOpacity="0.28" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      );
    case 'account':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <circle cx="12" cy="8.4" r="3.6" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.75" />
          <path d="M5 19.5a7 7 0 0 1 14 0" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
        </svg>
      );
    case 'general':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <circle cx="12" cy="12" r="3.2" fill="currentColor" fillOpacity="0.26" stroke="currentColor" strokeWidth="1.75" />
          <path
            d="M12 3.5v2.1M12 18.4v2.1M4.9 6.6l1.7 1.3M17.4 16.1l1.7 1.3M3.5 12h2.1M18.4 12h2.1M4.9 17.4l1.7-1.3M17.4 7.9l1.7-1.3"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'voice':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <rect x="9" y="3.5" width="6" height="10.5" rx="3" fill="currentColor" fillOpacity="0.24" stroke="currentColor" strokeWidth="1.75" />
          <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.8M9 20.8h6" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
        </svg>
      );
    case 'storage':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <ellipse cx="12" cy="6.5" rx="7.5" ry="2.8" fill="currentColor" fillOpacity="0.24" stroke="currentColor" strokeWidth="1.7" />
          <path d="M4.5 6.5v11c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8v-11" stroke="currentColor" strokeWidth="1.7" />
          <path d="M4.5 12c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      );
    case 'security':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <path
            d="M12 3.2 19 6.2v5.4c0 4.55-3.05 8.18-7 9.4-3.95-1.22-7-4.85-7-9.4V6.2l7-3Z"
            fill="currentColor"
            fillOpacity="0.22"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <path d="m9.2 12 2 2 3.8-4" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'privacy':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <path
            d="M3.2 12s3.5-5.8 8.8-5.8 8.8 5.8 8.8 5.8-3.5 5.8-8.8 5.8S3.2 12 3.2 12Z"
            fill="currentColor"
            fillOpacity="0.2"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <circle cx="12" cy="12" r="2.4" fill="currentColor" />
        </svg>
      );
    case 'history':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4 9.2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M4 4.8v4.4h4.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M12 8.2v4.2l2.8 1.6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );
    case 'ads':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <path
            d="M12 3.5a8.5 8.5 0 1 0 8.5 8.5H12V3.5Z"
            fill="currentColor"
            fillOpacity="0.22"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <path d="M15.2 4.2A8.5 8.5 0 0 1 19.8 8.8H15.2V4.2Z" fill="currentColor" fillOpacity="0.35" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
        </svg>
      );
    case 'notifications':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <path
            d="M18 15.2V10.5a6 6 0 1 0-12 0v4.7L4.4 17h15.2L18 15.2Z"
            fill="currentColor"
            fillOpacity="0.22"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <path d="M10 19.5a2.1 2.1 0 0 0 4 0" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
        </svg>
      );
    case 'legal':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <path
            d="M7 3.8h7.5L19 8.3V20a1.2 1.2 0 0 1-1.2 1.2H7A1.2 1.2 0 0 1 5.8 20V5A1.2 1.2 0 0 1 7 3.8Z"
            fill="currentColor"
            fillOpacity="0.2"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <path d="M9 12h6M9 15.5h4.2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      );
    case 'bots':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={svgClass} aria-hidden="true">
          <rect x="4.5" y="7" width="15" height="12" rx="3.5" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.75" />
          <path d="M12 3.5V7" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
          <circle cx="9.2" cy="12.5" r="1.2" fill="currentColor" />
          <circle cx="14.8" cy="12.5" r="1.2" fill="currentColor" />
        </svg>
      );
  }
}

export const InfraIcon: React.FC<InfraIconProps> = ({ name, size = 'md', className }) => {
  const s = SIZE_CLASSES[size];
  const color = ICON_BACKGROUNDS[name];
  return (
    <span
      className={cn(
        'inline-flex items-center justify-center shrink-0 border shadow-sm',
        s.box,
        color,
        className
      )}
    >
      {renderGlyph(name, s.svg)}
    </span>
  );
};

export default InfraIcon;

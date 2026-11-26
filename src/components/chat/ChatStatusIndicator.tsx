import React from 'react';
import {
  Globe,
  Brain,
  FileText,
  Shield,
  Code2,
  Play,
  Database,
  BookOpen,
  Calculator,
  Check,
  Clock,
  Activity,
  ShieldAlert,
} from 'lucide-react';
import type { MessageStatus, StatusIconKey } from '../../utils/statusIndicators';

interface ChatStatusIndicatorProps {
  status?: MessageStatus | null;
  statusLabel?: string;
  isError?: boolean;
  onRetry?: () => void;
}

const ICON_MAP: Record<StatusIconKey, React.ComponentType<{ size?: number; className?: string }>> = {
  'globe': Globe,
  'brain': Brain,
  'file-text': FileText,
  'shield': Shield,
  'code': Code2,
  'play': Play,
  'database': Database,
  'book-open': BookOpen,
  'calculator': Calculator,
  'check': Check,
  'clock': Clock,
  'activity': Activity,
};

function resolveIcon(status?: MessageStatus | null, statusLabel?: string, isError?: boolean) {
  if (isError) return ShieldAlert;
  if (status?.icon && ICON_MAP[status.icon]) {
    return ICON_MAP[status.icon];
  }
  const lower = (statusLabel || '').toLowerCase();
  if (lower.includes('search')) return Globe;
  if (lower.includes('thinking')) return Brain;
  if (lower.includes('looking') || lower.includes('document')) return FileText;
  if (lower.includes('accuracy') || lower.includes('checking')) return Shield;
  if (lower.includes('code')) return Code2;
  if (lower.includes('command') || lower.includes('running')) return Play;
  if (lower.includes('data')) return Database;
  if (lower.includes('source') || lower.includes('reading')) return BookOpen;
  if (lower.includes('calculat')) return Calculator;
  if (lower.includes('final')) return Check;
  if (lower.includes('almost')) return Clock;
  return Activity;
}

export const ChatStatusIndicator: React.FC<ChatStatusIndicatorProps> = ({
  status,
  statusLabel,
  isError,
  onRetry
}) => {
  const displayLabel = status?.text || statusLabel;
  if (!displayLabel) return null;

  const Icon = resolveIcon(status, displayLabel, isError);

  return (
    <div
      role="status"
      aria-live="polite"
      className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
        isError
          ? 'bg-red-950/50 border-red-500/30 text-red-200'
          : 'bg-[#141416] border-white/10 text-[#d4d4d8]'
      }`}
    >
      <Icon
        size={13}
        className={`shrink-0 ${
          isError ? 'text-red-400' : 'text-[#4285f4]'
        }`}
      />
      <span className="truncate max-w-[260px]">{displayLabel}</span>
      {isError && onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="ml-1 text-[11px] font-semibold underline hover:text-white cursor-pointer"
        >
          Retry
        </button>
      )}
    </div>
  );
};

export default ChatStatusIndicator;

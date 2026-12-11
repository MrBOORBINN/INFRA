import React, { useState, useEffect } from 'react';
import { Menu, RefreshCw, CheckCircle2, FolderCode, Shield, Highlighter, Zap, Bot } from 'lucide-react';
import { ModelSelector } from './Sidebar';
import { ModelType } from '../services/infBrainService';
import { sanitizeImageSrc } from '../utils/safeUrl';
import { cn } from '../lib/utils';
import { Message, AgentState } from '../types';
import { exportConversationToPDF } from '../utils/pdfExport';
import { GlobalTaskIndicator } from './GlobalTaskIndicator';
import { infCloudService } from '../services/infCloudService';
import { InfraIcon } from './icons/InfraIconSystem';

interface HeaderProps {
  setIsSidebarOpen: (o: boolean) => void;
  isSidebarOpen: boolean;
  modelType: ModelType;
  setModelType: (m: ModelType) => void;
  isModelMenuOpen: boolean;
  setIsModelMenuOpen: (o: boolean) => void;
  handleSummarizeChat: () => void;
  isSummarizing: boolean;
  messages: Message[];
  currentSessionTitle?: string;
  setIsProfileModalOpen: (o: boolean) => void;
  profileData: any;
  onOpenNotebook?: () => void;
  notebookCount?: number;
  userCredits?: number;
  onOpenTopUp?: () => void;
  onOpenWorkspace?: () => void;
  onOpenMasterControl?: () => void;
  isOwner?: boolean;
  activeAgent?: AgentState | null;
  onOpenBots?: () => void;
  activeBot?: { id: string; name: string; shortName: string; accentHex: string } | null;
}

const Header: React.FC<HeaderProps> = ({
  setIsSidebarOpen,
  isSidebarOpen,
  modelType,
  setModelType,
  isModelMenuOpen,
  setIsModelMenuOpen,
  handleSummarizeChat,
  isSummarizing,
  messages,
  currentSessionTitle = 'New Conversation',
  setIsProfileModalOpen,
  profileData,
  onOpenNotebook,
  notebookCount = 0,
  userCredits = 500,
  onOpenTopUp,
  onOpenWorkspace,
  onOpenMasterControl,
  isOwner = false,
  onOpenBots,
  activeBot,
}) => {
  const [syncStatus, setSyncStatus] = useState<'syncing' | 'synced'>('synced');

  useEffect(() => {
    const unsubscribe = infCloudService.subscribe((snap) => {
      if (snap.activeUploadsCount > 0 || snap.pendingSyncCount > 0 || !snap.isOnline) {
        setSyncStatus('syncing');
      } else {
        setSyncStatus('synced');
      }
    });
    return unsubscribe;
  }, []);

  const isLowCredits = userCredits < 20;

  return (
    <header className="min-h-[58px] sm:min-h-[64px] flex items-center justify-between px-3 sm:px-5 border-b border-[#414141] bg-[#000000]/95 backdrop-blur-md sticky top-0 z-30">
      <div className="flex items-center gap-2 sm:gap-3">
        <button 
          onClick={() => setIsSidebarOpen(!isSidebarOpen)}
          className="w-11 h-11 flex items-center justify-center hover:bg-[#1A1A1A] rounded-2xl transition-colors text-[#A0A0A0] hover:text-white cursor-pointer active:scale-95"
          title="Toggle Sidebar"
          aria-label="Toggle Navigation Sidebar"
        >
          <Menu size={22} />
        </button>

        <ModelSelector 
          currentModel={modelType}
          onSelect={setModelType}
          isOpen={isModelMenuOpen}
          onToggle={() => setIsModelMenuOpen(!isModelMenuOpen)}
        />

        {onOpenBots && (
          <button
            type="button"
            onClick={onOpenBots}
            className="flex items-center gap-1.5 px-2.5 min-h-[38px] rounded-xl bg-[#141416] hover:bg-[#1c1c20] border border-[#26262a] text-xs font-medium text-zinc-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            title="Switch INFRA Bot or create a custom bot"
            aria-label="Open INFRA Bots"
          >
            <InfraIcon name="bots" size="xs" />
            <span className="hidden sm:inline">{activeBot?.shortName || 'Bots'}</span>
          </button>
        )}

        <div className="hidden lg:flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#141416] border border-[#26262a]">
          {syncStatus === 'syncing' ? (
            <RefreshCw size={12} className="text-[#4285f4] animate-spin" />
          ) : (
            <CheckCircle2 size={12} className="text-[#34a853]" />
          )}
          <span className="text-[11px] font-mono text-[#A0A0A0]">
            {syncStatus === 'syncing' ? 'Syncing' : 'Encrypted'}
          </span>
        </div>
      </div>

      <div className="flex items-center gap-2 sm:gap-2.5">
        {/* Global Persistent Task Indicator */}
        <GlobalTaskIndicator />

        {onOpenWorkspace && (
          <button
            type="button"
            onClick={onOpenWorkspace}
            className="hidden sm:flex items-center gap-1.5 px-3 min-h-[40px] rounded-xl bg-[#141416] hover:bg-[#1c1c20] border border-[#26262a] text-xs font-medium text-zinc-200 transition-colors cursor-pointer"
            title="Open AI Workspace IDE"
          >
            <FolderCode size={15} className="text-zinc-300" />
            <span>Workspace</span>
          </button>
        )}

        {onOpenNotebook && (
          <button
            type="button"
            onClick={onOpenNotebook}
            className="hidden md:flex items-center gap-1.5 px-3 min-h-[40px] rounded-xl bg-[#141416] hover:bg-[#1c1c20] border border-[#26262a] text-xs font-medium text-zinc-200 transition-colors cursor-pointer tabular-nums"
            title="Personal Notebook"
          >
            <Highlighter size={14} className="text-amber-400" />
            <span>{notebookCount}</span>
          </button>
        )}

        {onOpenTopUp && (
          <button
            type="button"
            onClick={onOpenTopUp}
            className={cn(
              'hidden sm:flex items-center gap-1.5 px-3 min-h-[40px] rounded-xl border text-xs font-medium tabular-nums transition-colors cursor-pointer',
              isLowCredits
                ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                : 'bg-[#141416] hover:bg-[#1c1c20] border-[#26262a] text-zinc-200'
            )}
            title="INFRA Token Wallet"
          >
            <InfraIcon name="wallet" size="xs" />
            <span>{userCredits}</span>
          </button>
        )}

        {isOwner && onOpenMasterControl && (
          <button
            type="button"
            onClick={onOpenMasterControl}
            className="flex items-center gap-1.5 px-3 min-h-[40px] rounded-xl bg-[#141416] hover:bg-[#1c1c20] border border-emerald-500/30 text-xs font-medium text-emerald-300 transition-colors cursor-pointer"
            title="System Owner Console"
          >
            <Shield size={14} />
            <span className="hidden sm:inline">Owner</span>
          </button>
        )}

        {/* Profile & Customize Hub Button */}
        <button 
          onClick={() => setIsProfileModalOpen(true)}
          className="flex items-center gap-2 p-1.5 pl-2 pr-3 rounded-xl bg-[#141416] hover:bg-[#1c1c20] border border-[#26262a] transition-colors cursor-pointer min-h-[40px]"
          title="Customize, Integrations & Settings"
          aria-label="Open Customize and Settings"
        >
          <div className="w-7 h-7 rounded-lg bg-[#26262a] flex items-center justify-center text-xs font-bold overflow-hidden shrink-0">
            {(() => {
              const safeAvatar = sanitizeImageSrc(profileData?.avatarUrl);
              return safeAvatar ? (
                <img src={safeAvatar} alt="Avatar" className="w-full h-full object-cover" />
              ) : (
                profileData?.avatar || 'U'
              );
            })()}
          </div>
          <span className="text-xs font-medium text-white hidden sm:inline">Customize</span>
        </button>
      </div>
    </header>
  );
};

export default Header;

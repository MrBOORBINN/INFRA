import React, { useState, useEffect } from 'react';
import { Menu, FileText, Cloud, CheckCircle2, Download, Highlighter, Zap, Mic } from 'lucide-react';
import { ModelSelector } from './Sidebar';
import { ModelType } from '../services/infBrainService';
import { cn } from '../lib/utils';
import { Message, AgentState } from '../types';
import { exportConversationToPDF } from '../utils/pdfExport';
import { GlobalTaskIndicator } from './GlobalTaskIndicator';
import { infCloudService } from '../services/infCloudService';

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
  userCredits = 70,
  onOpenTopUp,
  onOpenWorkspace,
  onOpenMasterControl,
  isOwner = false,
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

        <div className="hidden lg:flex items-center gap-2 px-3 py-1 rounded-full bg-[#111111] border border-[#414141]">
          {syncStatus === 'syncing' ? (
            <Cloud size={12} className="text-[#4285f4] animate-pulse" />
          ) : (
            <CheckCircle2 size={12} className="text-[#34a853]" />
          )}
          <span className="text-[10px] font-mono text-[#A0A0A0] uppercase tracking-wider">
            {syncStatus === 'syncing' ? 'Syncing...' : 'Encrypted & Synced'}
          </span>
        </div>
      </div>

      <div className="flex items-center gap-2 sm:gap-3">
        {/* Global Persistent Task Indicator */}
        <GlobalTaskIndicator />

        {/* Profile & Settings Button */}
        <button 
          onClick={() => setIsProfileModalOpen(true)}
          className="flex items-center gap-2 p-1.5 pl-2 pr-3 rounded-full bg-[#111111] hover:bg-[#1A1A1A] border border-[#414141] transition-all cursor-pointer min-h-[44px]"
          title="Settings & Profile"
          aria-label="Open Settings and Profile"
        >
          <div className="w-8 h-8 rounded-full bg-[#2C2C2C] border border-[#414141] flex items-center justify-center text-xs sm:text-sm font-bold overflow-hidden shrink-0">
            {profileData?.avatarUrl ? (
              <img src={profileData.avatarUrl} alt="Avatar" className="w-full h-full object-cover" />
            ) : (
              profileData?.avatar || 'U'
            )}
          </div>
          <span className="text-xs sm:text-sm font-semibold text-white hidden sm:inline">Settings</span>
        </button>
      </div>
    </header>
  );
};

export default Header;

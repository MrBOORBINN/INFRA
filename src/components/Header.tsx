import React, { useState, useEffect, useRef } from 'react';
import { Menu, RefreshCw, CheckCircle2, FolderCode, Shield, Highlighter, Bell, CheckCheck, Trash2, Settings } from 'lucide-react';
import { ModelSelector } from './Sidebar';
import { ModelType } from '../services/infBrainService';
import { sanitizeImageSrc } from '../utils/safeUrl';
import { cn } from '../lib/utils';
import { Message, AgentState, NotificationFeedItem } from '../types';
import { GlobalTaskIndicator } from './GlobalTaskIndicator';
import { infCloudService } from '../services/infCloudService';
import { InfraIcon } from './icons/InfraIconSystem';
import { NotificationService } from '../services/notificationService';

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
  onOpenNotifications?: () => void;
}

const Header: React.FC<HeaderProps> = ({
  setIsSidebarOpen,
  isSidebarOpen,
  modelType,
  setModelType,
  isModelMenuOpen,
  setIsModelMenuOpen,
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
  onOpenNotifications,
}) => {
  const [syncStatus, setSyncStatus] = useState<'syncing' | 'synced'>('synced');
  const [isBellOpen, setIsBellOpen] = useState(false);
  const [notifItems, setNotifItems] = useState<NotificationFeedItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const bellRef = useRef<HTMLDivElement>(null);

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

  useEffect(() => {
    return NotificationService.subscribeFeed((state) => {
      setNotifItems(state.items);
      setUnreadCount(state.unreadCount);
    });
  }, []);

  useEffect(() => {
    if (!isBellOpen) return;
    void NotificationService.fetchServerNotifications();
    const handleClickOutside = (e: MouseEvent) => {
      if (bellRef.current && !bellRef.current.contains(e.target as Node)) {
        setIsBellOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isBellOpen]);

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

        {/* Notification Center Bell */}
        <div className="relative" ref={bellRef}>
          <button
            type="button"
            onClick={() => setIsBellOpen((prev) => !prev)}
            className="relative w-10 h-10 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl bg-[#141416] hover:bg-[#1c1c20] border border-[#26262a] text-zinc-300 hover:text-white transition-colors cursor-pointer"
            title="Notifications"
            aria-label="Open Notification Center"
          >
            <Bell size={17} />
            {unreadCount > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#4285f4] text-[10px] font-bold text-white flex items-center justify-center tabular-nums shadow">
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            )}
          </button>

          {isBellOpen && (
            <div className="absolute right-0 mt-2 w-[min(92vw,340px)] rounded-2xl bg-[#141416] border border-[#26262a] shadow-2xl overflow-hidden z-50">
              <div className="px-3.5 py-2.5 border-b border-[#26262a] flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-white">Notifications</span>
                <div className="flex items-center gap-1">
                  {unreadCount > 0 && (
                    <button
                      type="button"
                      onClick={() => void NotificationService.markServerNotificationsRead()}
                      className="min-h-[30px] px-2 py-1 rounded-lg hover:bg-white/10 text-[11px] text-zinc-300 hover:text-white flex items-center gap-1 cursor-pointer"
                      title="Mark all as read"
                    >
                      <CheckCheck size={12} />
                      <span>Read all</span>
                    </button>
                  )}
                  {notifItems.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void NotificationService.clearServerNotifications()}
                      className="min-h-[30px] px-2 py-1 rounded-lg hover:bg-red-500/15 text-[11px] text-zinc-400 hover:text-red-300 flex items-center gap-1 cursor-pointer"
                      title="Clear notification history"
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                  {onOpenNotifications && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsBellOpen(false);
                        onOpenNotifications();
                      }}
                      className="min-h-[30px] px-2 py-1 rounded-lg hover:bg-white/10 text-zinc-400 hover:text-white cursor-pointer"
                      title="Notification settings"
                    >
                      <Settings size={13} />
                    </button>
                  )}
                </div>
              </div>

              {notifItems.length === 0 ? (
                <div className="p-6 text-center text-xs text-zinc-500">
                  No notifications yet.
                </div>
              ) : (
                <div className="max-h-80 overflow-y-auto divide-y divide-[#26262a] custom-scrollbar">
                  {notifItems.slice(0, 25).map((item) => {
                    const dotColor =
                      item.level === 'success'
                        ? 'bg-emerald-400'
                        : item.level === 'warning'
                        ? 'bg-amber-400'
                        : item.level === 'error'
                        ? 'bg-red-400'
                        : 'bg-[#4285f4]';
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          if (!item.read) {
                            void NotificationService.markServerNotificationsRead([item.id]);
                          }
                        }}
                        className={cn(
                          'w-full px-3.5 py-2.5 text-left hover:bg-[#1c1c20] transition-colors flex items-start gap-2.5 cursor-pointer',
                          !item.read && 'bg-[#4285f4]/5'
                        )}
                      >
                        <span className={cn('w-2 h-2 rounded-full mt-1.5 shrink-0', dotColor)} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-white truncate">{item.title}</span>
                            {!item.read && <span className="w-1.5 h-1.5 rounded-full bg-[#4285f4] shrink-0" />}
                          </div>
                          <p className="text-[11px] text-zinc-400 leading-snug mt-0.5">{item.message}</p>
                          <div className="text-[10px] font-mono text-zinc-500 mt-1">
                            {new Date(item.createdAt).toLocaleString([], {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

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

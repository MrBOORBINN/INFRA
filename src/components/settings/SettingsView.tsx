import React, { useState, useMemo, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  ArrowLeft, 
  Search, 
  ChevronRight, 
  User, 
  Sparkles, 
  Sliders, 
  Brain, 
  Puzzle, 
  Code2, 
  Monitor, 
  BarChart3, 
  Bell, 
  Mic, 
  Shield, 
  Key, 
  HardDrive, 
  EyeOff, 
  History, 
  ShieldCheck, 
  LogOut, 
  Check, 
  X, 
  AlertTriangle, 
  Download, 
  Trash2, 
  RefreshCw, 
  Volume2, 
  Info,
  Camera,
  ExternalLink,
  Zap,
  FileText,
  Clock,
  GitBranch,
  Play,
  Upload,
  FolderOpen,
  LayoutGrid,
  CheckCircle2
} from 'lucide-react';
import {
  UserSettings,
  Memory,
  UserProfileData,
  Session,
  UserUsageSummary,
  UsageLedgerEntry
} from '../../types';
import { cn } from '../../lib/utils';
import { sanitizeImageSrc } from '../../utils/safeUrl';
import { getLocalSettings, updateRemoteSettingsCategory } from '../../services/settingsService';
import { INFRA_MODEL_CATALOG } from '../../services/infBrainService';
import { inspectGitHubRepository } from '../../services/pluginService';
import { workspaceService } from '../../services/workspaceService';
import { NotificationService } from '../../services/notificationService';
import {
  fetchIntegrations,
  connectGoogleWorkspacePlugin,
  disconnectIntegrationPlugin,
  updateIntegrationPluginSettings,
  queryIntegrationPlugin,
  IntegrationPublicView
} from '../../services/integrationsService';
import { auth, db } from '../../firebase';
import { deleteUser, sendPasswordResetEmail, sendEmailVerification } from 'firebase/auth';
import { doc, deleteDoc } from 'firebase/firestore';
import { infCloudService, CloudFileDoc, MALIK_CLOUD_QUOTA_BYTES } from '../../services/infCloudService';
import { LegalDocType } from '../LegalPages';
import { PluginsDirectoryPanel } from '../plugins/PluginsDirectoryPanel';
import { InfraIcon, InfraIconName } from '../icons/InfraIconSystem';
import { getApiUrl } from '../../lib/apiBase';

export type SettingsPageId = 
  | 'menu'
  | 'account'
  | 'workspace'
  | 'premium'
  | 'personalization'
  | 'memory'
  | 'plugins'
  | 'email'
  | 'calendar'
  | 'contacts'
  | 'wallet'
  | 'passwords'
  | 'location'
  | 'general'
  | 'usage'
  | 'notifications'
  | 'voice'
  | 'safety'
  | 'security'
  | 'storage'
  | 'privacy'
  | 'history'
  | 'ads';

interface SettingsViewProps {
  isOpen: boolean;
  onClose: () => void;
  user: any;
  profileData: UserProfileData;
  setProfileData: React.Dispatch<React.SetStateAction<any>>;
  onSignOut: () => void;
  userCredits?: number;
  onOpenTopUp?: () => void;
  memories?: Memory[];
  onDeleteMemory?: (id: string) => void;
  onClearAllMemories?: () => void;
  sessions?: Session[];
  onClearAllSessions?: () => void;
  onSelectSession?: (id: string | number) => void;
  initialPage?: SettingsPageId;
  isGuest?: boolean;
  onOpenWorkspace?: () => void;
  onOpenLegal?: (page: LegalDocType) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  isOpen,
  onClose,
  user,
  profileData,
  setProfileData,
  onSignOut,
  userCredits = 500,
  onOpenTopUp,
  memories = [],
  onDeleteMemory,
  onClearAllMemories,
  sessions = [],
  onClearAllSessions,
  initialPage,
  onOpenLegal,
}) => {
  const [activePage, setActivePage] = useState<SettingsPageId>(initialPage || 'menu');
  const [searchQuery, setSearchQuery] = useState('');
  const [settings, setSettings] = useState<UserSettings>(getLocalSettings());

  useEffect(() => {
    if (isOpen && initialPage) {
      setActivePage(initialPage);
    }
  }, [isOpen, initialPage]);
  const [infoModalOpen, setInfoModalOpen] = useState(false);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [saveToast, setSaveToast] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmModal, setConfirmModal] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    onConfirm: () => Promise<void> | void;
  } | null>(null);

  // Usage summary, itemized ledger & refill clock state
  const [usageSummary, setUsageSummary] = useState<UserUsageSummary | null>(null);
  const [ledgerEntries, setLedgerEntries] = useState<UsageLedgerEntry[]>([]);
  const [refillCountdown, setRefillCountdown] = useState<string>('--:--:--');
  const [realStorageBytes, setRealStorageBytes] = useState<number>(settings.usage.storageUsedBytes);
  const [cloudFilesList, setCloudFilesList] = useState<CloudFileDoc[]>([]);
  const [deletingCloudFileId, setDeletingCloudFileId] = useState<string | null>(null);

  // Connected integrations (Email / Calendar)
  const [integrationsList, setIntegrationsList] = useState<IntegrationPublicView[]>([]);
  const [integrationsLoading, setIntegrationsLoading] = useState(false);
  const [integrationsError, setIntegrationsError] = useState<string | null>(null);
  const [emailQuery, setEmailQuery] = useState('');
  const [emailResults, setEmailResults] = useState<Array<{ title: string; subtitle?: string; url?: string }>>([]);
  const [emailStatusMsg, setEmailStatusMsg] = useState<string | null>(null);
  const [isEmailBusy, setIsEmailBusy] = useState(false);
  const [calendarQuery, setCalendarQuery] = useState('');
  const [calendarResults, setCalendarResults] = useState<Array<{ title: string; subtitle?: string; url?: string }>>([]);
  const [calendarStatusMsg, setCalendarStatusMsg] = useState<string | null>(null);
  const [isCalendarBusy, setIsCalendarBusy] = useState(false);

  // Location settings & browser geolocation state
  const [isDetectingLocation, setIsDetectingLocation] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [locationCityDraft, setLocationCityDraft] = useState<string>(settings.location?.city || '');
  const [locationRegionDraft, setLocationRegionDraft] = useState<string>(settings.location?.region || '');
  const [locationCountryDraft, setLocationCountryDraft] = useState<string>(settings.location?.country || '');

  // Request deduplication & short cache refs
  const inFlightUsageRef = useRef<Promise<void> | null>(null);
  const lastUsageFetchRef = useRef<number>(0);
  const inFlightIntegrationsRef = useRef<Promise<void> | null>(null);
  const lastIntegrationsFetchRef = useRef<number>(0);

  const refreshCloudStorageView = async () => {
    try {
      const [quota, files] = await Promise.all([
        infCloudService.getCloudQuotaStatus(),
        infCloudService.listUserFiles(),
      ]);
      setRealStorageBytes(Math.max(quota.usedBytes, quota.reservedBytes));
      setCloudFilesList(files);
    } catch {}
  };

  useEffect(() => {
    if (activePage !== 'storage') return;
    void refreshCloudStorageView();
    return infCloudService.subscribe((snap) => {
      setRealStorageBytes((prev) => Math.max(prev, snap.totalCloudBytes, snap.cachedBytes));
    });
  }, [activePage]);

  // Safety audit & private library state
  const [safetyEvents, setSafetyEvents] = useState<Array<{
    id: string;
    timestamp: string;
    category: string;
    action: string;
    teenMode: boolean;
    summary: string;
  }>>([]);
  const [libraryDocs, setLibraryDocs] = useState<Array<{
    id: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
    createdAt: string;
  }>>([]);
  const [isUploadingLibrary, setIsUploadingLibrary] = useState(false);
  const libraryInputRef = useRef<HTMLInputElement>(null);

  // GitHub Repo Sandbox inspector state
  const [repoUrlInput, setRepoUrlInput] = useState<string>('');
  const [isInspectingRepo, setIsInspectingRepo] = useState<boolean>(false);
  const [inspectedRepo, setInspectedRepo] = useState<any | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [isInstallingRepo, setIsInstallingRepo] = useState<boolean>(false);
  const [repoInstallLogs, setRepoInstallLogs] = useState<string[]>([]);

  const loadIntegrationsState = React.useCallback(async (force = false) => {
    const now = Date.now();
    if (!force && integrationsList.length > 0 && now - lastIntegrationsFetchRef.current < 10_000) {
      return;
    }
    if (inFlightIntegrationsRef.current) return inFlightIntegrationsRef.current;

    const promise = (async () => {
      setIntegrationsLoading(true);
      try {
        const res = await fetchIntegrations();
        if (res.error) {
          setIntegrationsError(res.error);
        } else {
          setIntegrationsError(null);
          setIntegrationsList(res.integrations);
          lastIntegrationsFetchRef.current = Date.now();
        }
      } finally {
        setIntegrationsLoading(false);
        inFlightIntegrationsRef.current = null;
      }
    })();

    inFlightIntegrationsRef.current = promise;
    return promise;
  }, [integrationsList.length]);

  useEffect(() => {
    if (!isOpen) return;
    if (activePage === 'email' || activePage === 'calendar' || activePage === 'menu') {
      void loadIntegrationsState(false);
    }
  }, [isOpen, activePage, loadIntegrationsState]);

  // Sync browser geolocation permission when visiting Location tab
  useEffect(() => {
    if (!isOpen || activePage !== 'location') return;
    setLocationCityDraft(settings.location?.city || '');
    setLocationRegionDraft(settings.location?.region || '');
    setLocationCountryDraft(settings.location?.country || '');
    if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'geolocation' as PermissionName })
        .then((perm) => {
          const stateVal = perm.state === 'granted' || perm.state === 'denied' ? perm.state : 'prompt';
          if (settings.location?.permissionStatus !== stateVal) {
            void handleUpdate('location', { permissionStatus: stateVal });
          }
        })
        .catch(() => {});
    }
  }, [isOpen, activePage]);

  // Poll usage summary + load ledger, safety & library when opened (deduplicated)
  React.useEffect(() => {
    if (!isOpen) return;
    let isMounted = true;
    const getAuthHeaders = async () => {
      const idToken = await auth.currentUser?.getIdToken().catch(() => null);
      const headers: Record<string, string> = {};
      if (idToken) headers['Authorization'] = `Bearer ${idToken}`;
      return headers;
    };

    const fetchUsage = async (force = false) => {
      const now = Date.now();
      if (!force && now - lastUsageFetchRef.current < 3000) return;
      if (inFlightUsageRef.current) return inFlightUsageRef.current;

      const reqPromise = (async () => {
        try {
          const headers = await getAuthHeaders();
          const [usageRes, ledgerRes] = await Promise.all([
            fetch(getApiUrl('/api/usage'), { headers }),
            activePage === 'wallet' || activePage === 'usage'
              ? fetch(getApiUrl('/api/usage/ledger?limit=25'), { headers })
              : Promise.resolve(null),
          ]);
          if (usageRes.ok) {
            const data = await usageRes.json();
            if (isMounted) {
              if (data.usage) setUsageSummary(data.usage);
              if (Array.isArray(data.ledger)) setLedgerEntries(data.ledger);
            }
          }
          if (ledgerRes && ledgerRes.ok) {
            const lData = await ledgerRes.json();
            if (isMounted && Array.isArray(lData.entries)) {
              setLedgerEntries(lData.entries);
            }
          }
          lastUsageFetchRef.current = Date.now();
        } catch (err) {
          console.warn("[SettingsView] Usage fetch error:", err);
        } finally {
          inFlightUsageRef.current = null;
        }
      })();
      inFlightUsageRef.current = reqPromise;
      return reqPromise;
    };

    const fetchPlatformMeta = async () => {
      try {
        const headers = await getAuthHeaders();
        const [safetyRes, libRes] = await Promise.all([
          fetch(getApiUrl('/api/safety/events'), { headers }),
          fetch(getApiUrl('/api/library'), { headers })
        ]);
        if (!isMounted) return;
        if (safetyRes.ok) {
          const d = await safetyRes.json();
          if (Array.isArray(d.events)) setSafetyEvents(d.events);
        }
        if (libRes.ok) {
          const d = await libRes.json();
          if (Array.isArray(d.documents)) setLibraryDocs(d.documents);
        }
      } catch (err) {
        console.warn("[SettingsView] Meta fetch error:", err);
      }
    };

    void fetchUsage(false);
    if (activePage === 'menu' || activePage === 'plugins' || activePage === 'safety' || activePage === 'usage') {
      void fetchPlatformMeta();
    }
    const interval = setInterval(() => void fetchUsage(true), 15000);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [isOpen, activePage, user?.uid]);

  // Real-time countdown timer for 500-token refill cycle
  React.useEffect(() => {
    const remainingTokens = usageSummary?.creditsRemaining ?? userCredits;
    const allocatedTokens = usageSummary?.refillAmount ?? usageSummary?.creditsAllocated ?? 500;
    const isBelowCap = remainingTokens < allocatedTokens;
    const targetTs =
      isBelowCap && typeof usageSummary?.refillAt === 'number' && usageSummary.refillAt > 0
        ? usageSummary.refillAt
        : usageSummary?.refillTimestamp;
    if (!targetTs) {
      setRefillCountdown('--:--:--');
      return;
    }

    const updateClock = () => {
      const diff = Math.max(0, targetTs - Date.now());
      if (diff <= 0) {
        setRefillCountdown(isBelowCap ? 'Refilling now...' : 'Ready (500/500)');
        return;
      }
      const totalSec = Math.ceil(diff / 1000);
      const hours = Math.floor(totalSec / 3600);
      const minutes = Math.floor((totalSec % 3600) / 60);
      const seconds = totalSec % 60;
      setRefillCountdown(
        isBelowCap
          ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
          : `${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`
      );
    };

    updateClock();
    const timer = setInterval(updateClock, 1000);
    return () => clearInterval(timer);
  }, [usageSummary?.refillTimestamp, usageSummary?.refillAt, usageSummary?.creditsRemaining, usageSummary?.refillAmount, usageSummary?.creditsAllocated, userCredits]);

  const handleInspectRepo = async () => {
    if (!repoUrlInput.trim()) return;
    setIsInspectingRepo(true);
    setInspectError(null);
    setInspectedRepo(null);

    const res = await inspectGitHubRepository(repoUrlInput.trim());
    setIsInspectingRepo(false);
    if (res.success && res.repo) {
      setInspectedRepo(res.repo);
    } else {
      setInspectError(res.error || "Failed to inspect repository.");
    }
  };

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Sync settings helper
  const handleUpdate = async <K extends keyof UserSettings>(
    category: K, 
    values: Partial<UserSettings[K]>,
    toastMsg?: string
  ) => {
    const userId = user?.uid || user?.id || '';
    const updated = await updateRemoteSettingsCategory(userId, category, values);
    setSettings(updated);
    if (toastMsg) {
      setSaveToast(toastMsg);
      setTimeout(() => setSaveToast(null), 2500);
    }
  };

  // Search items registry (Clean user-facing settings)
  const searchItems: Array<{
    id: SettingsPageId;
    title: string;
    desc: string;
    icon: any;
    iconName: InfraIconName;
    keywords: string;
  }> = useMemo(() => {
    return [
      { id: 'plugins', title: 'Plugins', desc: 'Enable or disable web search, vision & library tools', icon: Puzzle, iconName: 'plugins', keywords: 'plugins tools web search code sandbox vision library' },
      { id: 'memory', title: 'Memory', desc: 'Persistent preferences, project memory, controls', icon: Brain, iconName: 'memory', keywords: 'memory context recall facts remember delete' },
      { id: 'personalization', title: 'Personality', desc: 'Default INFRA model, tone, languages, custom instructions', icon: Sliders, iconName: 'personality', keywords: 'personality model atom volt core code vision research style instructions hinglish tone length' },
      { id: 'email', title: 'Email', desc: 'Connect Gmail inbox & search recent messages', icon: Bell, iconName: 'email', keywords: 'email gmail inbox mail oauth connect read' },
      { id: 'calendar', title: 'Calendar', desc: 'Connect Google Calendar events & schedules', icon: Clock, iconName: 'calendar', keywords: 'calendar google schedule events meetings reminders' },
      { id: 'contacts', title: 'Contacts', desc: 'Coming Soon — contact directory sync', icon: User, iconName: 'contacts', keywords: 'contacts address book people sync coming soon' },
      { id: 'wallet', title: 'Wallet', desc: '500-token wallet, itemized ledger & refill countdown', icon: Sparkles, iconName: 'wallet', keywords: 'wallet tokens balance 500 refill cost history transactions' },
      { id: 'passwords', title: 'Passwords', desc: 'Coming Soon — encrypted credential vault', icon: Key, iconName: 'passwords', keywords: 'passwords vault credentials keys security coming soon' },
      { id: 'location', title: 'Location', desc: 'Device geolocation, city & assistant context sharing', icon: Monitor, iconName: 'location', keywords: 'location gps geolocation city region timezone weather context' },
      { id: 'workspace', title: 'Workspace Preferences', desc: 'Workspace title, autosave & default export format', icon: FolderOpen, iconName: 'hub', keywords: 'workspace autosave export format markdown json pdf' },
      { id: 'account', title: 'Account Profile', desc: 'Display name, avatar, email, UID', icon: User, iconName: 'account', keywords: 'name profile picture avatar photo email uid' },
      { id: 'premium', title: 'INFRA Credits & Plan', desc: 'Tokens, tier status, top-up controls', icon: Sparkles, iconName: 'credits', keywords: 'premium subscription credits tokens billing plans' },
      { id: 'general', title: 'Appearance & General', desc: 'Fast Answers, surface style, pure black theme', icon: Monitor, iconName: 'general', keywords: 'theme pure black dark fast answers sound motion keyboard' },
      { id: 'usage', title: 'Usage & Limits', desc: 'Token ledger, quota allowance, credit consumption', icon: BarChart3, iconName: 'wallet', keywords: 'usage limits stats metrics credits messages tokens' },
      { id: 'notifications', title: 'Notifications', desc: 'Chat alerts, security notices, permissions', icon: Bell, iconName: 'notifications', keywords: 'notifications alerts push sound web' },
      { id: 'voice', title: 'Voice & Speech', desc: 'Speech voice, speech rate, preview, microphone', icon: Mic, iconName: 'voice', keywords: 'voice speech audio mic tts speed sound' },
      { id: 'safety', title: 'Safety Settings', desc: 'Safe Search, prompt injection shield, audit log', icon: Shield, iconName: 'security', keywords: 'safety content moderation filter guardrails prompt shield' },
      { id: 'security', title: 'Security & Login', desc: 'Password reset, email verification, active sessions', icon: Key, iconName: 'security', keywords: 'security password email verify login auth' },
      { id: 'storage', title: 'File Storage', desc: 'Uploaded files list, 350 MB quota, cache', icon: HardDrive, iconName: 'storage', keywords: 'storage files uploads mb bytes cache' },
      { id: 'privacy', title: 'Privacy Center', desc: 'Export all data, delete account & data', icon: EyeOff, iconName: 'privacy', keywords: 'privacy export json download data delete account' },
      { id: 'history', title: 'History & Conversations', desc: 'Chat history management, clear conversations', icon: History, iconName: 'history', keywords: 'history chats export clear' },
      { id: 'ads', title: 'Ads Controls', desc: '100% ad-free experience guarantee', icon: ShieldCheck, iconName: 'ads', keywords: 'ads tracking privacy advertising free' },
    ];
  }, []);

  const filteredItems = useMemo(() => {
    if (!searchQuery.trim()) return [];
    const q = searchQuery.toLowerCase();
    return searchItems.filter(item => 
      item.title.toLowerCase().includes(q) || 
      item.desc.toLowerCase().includes(q) || 
      item.keywords.includes(q)
    );
  }, [searchQuery, searchItems]);

  // Voice test
  const handleTestVoice = (voiceName: string, rate: number) => {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance("Hello! I am INFRA, your ultra-fast intelligent assistant.");
      utterance.rate = rate;
      const voices = window.speechSynthesis.getVoices();
      const match = voices.find(v => v.name.toLowerCase().includes(voiceName.toLowerCase()));
      if (match) utterance.voice = match;
      window.speechSynthesis.speak(utterance);
    }
  };

  // Notification request with Android 13+ support
  const handleRequestNotification = async () => {
    const granted = await NotificationService.requestPermission();
    if (granted) {
      handleUpdate('notifications', { enabled: true }, 'Notifications enabled!');
      NotificationService.send({
        title: "INFRA AI",
        body: "Notifications are successfully enabled on this device.",
        channel: 'task_completion'
      });
    } else {
      handleUpdate('notifications', { enabled: false });
      setActionError("Notification permission was denied. Please allow notifications in your device or browser settings.");
    }
  };

  const handleSendTestNotification = async () => {
    const sent = await NotificationService.send({
      title: "INFRA",
      body: "Your requested task is ready.",
      channel: 'task_completion'
    });
    if (sent) {
      setSaveToast("Test push notification sent!");
    } else {
      setActionError("Could not send test notification. Ensure permission is granted above.");
    }
  };

  // Export full account data as JSON (merges server + local state)
  const handleExportAllData = async () => {
    let serverPayload: any = null;
    try {
      const idToken = await auth.currentUser?.getIdToken().catch(() => null);
      const headers: Record<string, string> = {};
      if (idToken) headers['Authorization'] = `Bearer ${idToken}`;
      const res = await fetch(getApiUrl('/api/privacy/export'), { method: 'POST', headers });
      if (res.ok) {
        const json = await res.json();
        serverPayload = json.data || null;
      }
    } catch {}

    const fullData = {
      exportedAt: new Date().toISOString(),
      user: {
        uid: user?.uid || '',
        email: user?.email || profileData.email,
        displayName: profileData.fullName || user?.displayName,
      },
      settings,
      memories,
      sessionsCount: sessions.length,
      sessions: sessions.map(s => ({ id: s.id, title: s.title, createdAt: s.created_at })),
      serverRecords: serverPayload,
    };
    const blob = new Blob([JSON.stringify(fullData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `INFRA-Account-Export-${new Date().toISOString().split('T')[0]}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setSaveToast("Account data exported successfully!");
    setTimeout(() => setSaveToast(null), 2500);
  };

  // Upload document to private user library
  const handleUploadLibraryFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 512 * 1024) {
      setActionError("Library documents are limited to 512KB per text/code file.");
      return;
    }
    setIsUploadingLibrary(true);
    try {
      const content = await file.text();
      const idToken = await auth.currentUser?.getIdToken().catch(() => null);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (idToken) headers['Authorization'] = `Bearer ${idToken}`;
      const res = await fetch(getApiUrl('/api/library'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: file.name, mimeType: file.type || 'text/plain', content })
      });
      const data = await res.json();
      if (res.ok && data.document) {
        setLibraryDocs(prev => [data.document, ...prev]);
        setSaveToast(`Indexed "${file.name}" into your Private Library`);
        setTimeout(() => setSaveToast(null), 2500);
      } else {
        setActionError(data.error || "Failed to index document.");
      }
    } catch (err: any) {
      setActionError(err?.message || "Failed to read document.");
    } finally {
      setIsUploadingLibrary(false);
      if (libraryInputRef.current) libraryInputRef.current.value = '';
    }
  };

  const handleDeleteLibraryDoc = async (docId: string) => {
    try {
      const idToken = await auth.currentUser?.getIdToken().catch(() => null);
      const headers: Record<string, string> = {};
      if (idToken) headers['Authorization'] = `Bearer ${idToken}`;
      const res = await fetch(getApiUrl(`/api/library/${encodeURIComponent(docId)}`), { method: 'DELETE', headers });
      if (res.ok) {
        setLibraryDocs(prev => prev.filter(d => d.id !== docId));
        setSaveToast("Removed from Private Library");
        setTimeout(() => setSaveToast(null), 2000);
      }
    } catch {}
  };

  // Password reset email
  const handleSendPasswordReset = async () => {
    const targetEmail = user?.email || profileData.email;
    if (!targetEmail) {
      setActionError("No email address associated with this account.");
      return;
    }
    try {
      await sendPasswordResetEmail(auth, targetEmail);
      setSaveToast(`Password reset link sent to ${targetEmail}`);
      setTimeout(() => setSaveToast(null), 3000);
    } catch (err: any) {
      setActionError(err?.message || "Failed to send password reset email.");
    }
  };

  // Email verification
  const handleSendVerification = async () => {
    if (auth.currentUser) {
      try {
        await sendEmailVerification(auth.currentUser);
        setSaveToast("Verification email sent! Check your inbox.");
        setTimeout(() => setSaveToast(null), 3000);
      } catch (err: any) {
        setActionError(err?.message || "Failed to send verification email.");
      }
    } else {
      setActionError("You must be signed in to verify your email.");
    }
  };

  // Avatar upload
  const handleAvatarChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (file.size > 5 * 1024 * 1024) {
        setActionError("File exceeds 5MB limit. Please choose a smaller image.");
        return;
      }
      const reader = new FileReader();
      reader.onloadend = () => {
        const base64 = reader.result as string;
        setProfileData((prev: any) => ({ ...prev, avatarUrl: base64 }));
        handleUpdate('account', { avatarUrl: base64 }, "Profile picture updated!");
      };
      reader.readAsDataURL(file);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/90 backdrop-blur-md">
      {/* Toast Notification */}
      <AnimatePresence>
        {saveToast && (
          <motion.div 
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            className="fixed top-6 z-[150] px-5 py-3 rounded-full bg-[#2C2C2C] border border-[#414141] text-white text-xs font-semibold shadow-2xl flex items-center gap-2"
          >
            <Check size={16} className="text-[#34a853]" />
            <span>{saveToast}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Error Modal */}
      <AnimatePresence>
        {actionError && (
          <div className="fixed inset-0 z-[160] flex items-center justify-center p-4 bg-black/80">
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="w-full max-w-sm bg-[#1A1A1A] border border-[#414141] rounded-2xl p-6 text-center space-y-4 shadow-2xl"
            >
              <div className="w-12 h-12 rounded-full bg-red-500/20 text-red-400 flex items-center justify-center mx-auto">
                <AlertTriangle size={24} />
              </div>
              <h3 className="text-base font-bold text-white">Notice</h3>
              <p className="text-xs text-[#A0A0A0] leading-relaxed">{actionError}</p>
              <button 
                onClick={() => setActionError(null)}
                className="w-full py-2.5 bg-[#2C2C2C] hover:bg-[#383838] border border-[#414141] rounded-xl text-xs font-bold text-white transition-colors"
              >
                Understood
              </button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Logout Confirmation */}
      <AnimatePresence>
        {logoutConfirmOpen && (
          <div className="fixed inset-0 z-[160] flex items-center justify-center p-4 bg-black/80">
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="w-full max-w-sm bg-[#1A1A1A] border border-[#414141] rounded-2xl p-6 space-y-4 shadow-2xl"
            >
              <div className="w-12 h-12 rounded-full bg-red-500/20 text-red-400 flex items-center justify-center mx-auto">
                <LogOut size={22} />
              </div>
              <div className="text-center">
                <h3 className="text-base font-bold text-white">Log out of INFRA?</h3>
                <p className="text-xs text-[#A0A0A0] mt-1">Your saved chats, custom instructions, and memories remain secure on the cloud.</p>
              </div>
              <div className="flex items-center gap-3 pt-2">
                <button 
                  onClick={() => setLogoutConfirmOpen(false)}
                  className="flex-1 py-2.5 rounded-xl border border-[#414141] bg-[#2C2C2C] hover:bg-[#383838] text-xs font-semibold text-white transition-colors"
                >
                  Cancel
                </button>
                <button 
                  onClick={() => {
                    setLogoutConfirmOpen(false);
                    onClose();
                    onSignOut();
                  }}
                  className="flex-1 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-xs font-bold text-white transition-colors shadow-lg shadow-red-600/20"
                >
                  Log Out
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Main Customize & Settings Hub Frame */}
      <motion.div 
        initial={{ opacity: 0, scale: 0.98, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.98, y: 10 }}
        className="relative w-full max-w-5xl h-[92vh] max-h-[860px] bg-[#000000] border border-[#26262a] rounded-3xl shadow-2xl flex flex-col overflow-hidden text-white"
      >
        {/* Top Header */}
        <div className="h-14 sm:h-16 px-4 sm:px-6 border-b border-[#26262a] flex items-center justify-between shrink-0 bg-[#000000]">
          <div className="flex items-center gap-2 min-w-0">
            {activePage !== 'menu' ? (
              <button 
                onClick={() => setActivePage('menu')}
                className="md:hidden min-h-[40px] min-w-[40px] px-2 -ml-1 rounded-xl hover:bg-[#141416] text-zinc-400 hover:text-white transition-colors flex items-center justify-center cursor-pointer"
                title="Back to Customize Hub"
              >
                <ArrowLeft size={18} />
              </button>
            ) : null}
            <button
              onClick={() => setActivePage('menu')}
              className="hidden md:flex items-center gap-2 px-2.5 py-1.5 rounded-xl hover:bg-[#141416] text-zinc-300 hover:text-white transition-colors cursor-pointer"
              title="Customize Overview"
            >
              <LayoutGrid size={16} className="text-zinc-400" />
              <span className="text-xs font-semibold tracking-tight">Customize & Integrations</span>
            </button>
          </div>

          <h1 className="text-sm sm:text-base font-bold tracking-tight text-white capitalize text-center truncate">
            {searchItems.find(i => i.id === activePage)?.title || 'Customize INFRA'}
          </h1>

          <div className="flex items-center gap-1.5">
            <button 
              onClick={() => setInfoModalOpen(true)}
              className="min-h-[40px] min-w-[40px] rounded-xl hover:bg-[#141416] text-zinc-400 hover:text-white transition-colors flex items-center justify-center cursor-pointer"
              title="System Information"
            >
              <Info size={17} />
            </button>
            <button 
              onClick={onClose}
              className="min-h-[40px] min-w-[40px] rounded-xl hover:bg-[#141416] text-zinc-400 hover:text-white transition-colors flex items-center justify-center cursor-pointer"
              title="Close"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Two-Pane Body (Left Nav on Desktop + Content Pane) */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Desktop Left Rail Navigation */}
          <aside className="hidden md:flex w-64 shrink-0 border-r border-[#26262a] bg-[#060608] flex-col">
            <div className="p-3 border-b border-[#26262a]">
              <div className="relative">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter sections..."
                  className="w-full h-9 pl-8 pr-7 rounded-xl bg-[#141416] border border-[#26262a] text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-500"
                />
                {searchQuery && (
                  <button
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto custom-scrollbar p-2.5 space-y-4">
              {searchQuery.trim() ? (
                <div className="space-y-1">
                  {filteredItems.map((item) => {
                    const active = activePage === item.id;
                    return (
                      <button
                        key={item.id}
                        onClick={() => setActivePage(item.id as SettingsPageId)}
                        className={cn(
                          'w-full min-h-[40px] px-3 py-2 rounded-xl flex items-center gap-2.5 text-left text-xs transition-colors cursor-pointer',
                          active ? 'bg-[#1c1c20] text-white font-semibold border border-[#26262a]' : 'text-zinc-400 hover:text-white hover:bg-[#141416]'
                        )}
                      >
                        <InfraIcon name={item.iconName} size="xs" />
                        <span className="truncate">{item.title}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <>
                  <div className="space-y-1">
                    <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                      Core Integrations &amp; AI
                    </div>
                    {([
                      { id: 'plugins', label: 'Plugins', iconName: 'plugins' },
                      { id: 'memory', label: 'Memory', iconName: 'memory' },
                      { id: 'personalization', label: 'Personality', iconName: 'personality' },
                      { id: 'email', label: 'Email', iconName: 'email' },
                      { id: 'calendar', label: 'Calendar', iconName: 'calendar' },
                      { id: 'contacts', label: 'Contacts', iconName: 'contacts', badge: 'Soon' },
                      { id: 'wallet', label: 'Wallet', iconName: 'wallet', badge: `${usageSummary?.creditsRemaining ?? userCredits}` },
                      { id: 'passwords', label: 'Passwords', iconName: 'passwords', badge: 'Soon' },
                      { id: 'location', label: 'Location', iconName: 'location' },
                    ] as Array<{ id: SettingsPageId; label: string; iconName: InfraIconName; badge?: string }>).map((nav) => {
                      const active = activePage === nav.id;
                      return (
                        <button
                          key={nav.id}
                          onClick={() => setActivePage(nav.id)}
                          className={cn(
                            'w-full min-h-[40px] px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 text-left text-xs transition-colors cursor-pointer',
                            active
                              ? 'bg-[#1c1c20] text-white font-semibold border border-[#26262a]'
                              : 'text-zinc-400 hover:text-white hover:bg-[#141416]'
                          )}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <InfraIcon name={nav.iconName} size="xs" />
                            <span className="truncate">{nav.label}</span>
                          </div>
                          {nav.badge && (
                            <span className="px-1.5 py-0.5 rounded-md bg-white/5 border border-white/10 text-[9px] font-mono text-zinc-300 shrink-0">
                              {nav.badge}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  <div className="space-y-1 pt-2 border-t border-[#26262a]">
                    <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                      Workspace &amp; System
                    </div>
                    {([
                      { id: 'account', label: 'Account', iconName: 'account' },
                      { id: 'workspace', label: 'Workspace & Export', iconName: 'hub' },
                      { id: 'general', label: 'Appearance', iconName: 'general' },
                      { id: 'voice', label: 'Voice & Speech', iconName: 'voice' },
                      { id: 'usage', label: 'Usage & Limits', iconName: 'credits' },
                      { id: 'premium', label: 'Tokens & Plan', iconName: 'credits' },
                      { id: 'notifications', label: 'Notifications', iconName: 'notifications' },
                      { id: 'safety', label: 'Safety', iconName: 'security' },
                      { id: 'security', label: 'Security & Login', iconName: 'security' },
                      { id: 'storage', label: 'File Storage', iconName: 'storage' },
                      { id: 'privacy', label: 'Privacy Center', iconName: 'privacy' },
                      { id: 'history', label: 'History & Data', iconName: 'history' },
                      { id: 'ads', label: 'Ads Controls', iconName: 'ads' },
                    ] as Array<{ id: SettingsPageId; label: string; iconName: InfraIconName }>).map((nav) => {
                      const active = activePage === nav.id;
                      return (
                        <button
                          key={nav.id}
                          onClick={() => setActivePage(nav.id)}
                          className={cn(
                            'w-full min-h-[38px] px-2.5 py-1.5 rounded-xl flex items-center gap-2.5 text-left text-xs transition-colors cursor-pointer',
                            active
                              ? 'bg-[#1c1c20] text-white font-semibold border border-[#26262a]'
                              : 'text-zinc-400 hover:text-white hover:bg-[#141416]'
                          )}
                        >
                          <InfraIcon name={nav.iconName} size="xs" />
                          <span className="truncate">{nav.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {onOpenLegal && (
                    <div className="space-y-1 pt-2 border-t border-[#26262a]">
                      <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                        Legal
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenLegal('privacy')}
                        className="w-full min-h-[36px] px-2.5 py-1.5 rounded-xl flex items-center gap-2.5 text-left text-xs text-zinc-400 hover:text-white hover:bg-[#141416] transition-colors cursor-pointer"
                      >
                        <InfraIcon name="privacy" size="xs" />
                        <span>Privacy Policy</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenLegal('terms')}
                        className="w-full min-h-[36px] px-2.5 py-1.5 rounded-xl flex items-center gap-2.5 text-left text-xs text-zinc-400 hover:text-white hover:bg-[#141416] transition-colors cursor-pointer"
                      >
                        <InfraIcon name="legal" size="xs" />
                        <span>Terms &amp; Conditions</span>
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="p-2.5 border-t border-[#26262a]">
              <button
                onClick={() => setLogoutConfirmOpen(true)}
                className="w-full min-h-[40px] px-3 py-2 rounded-xl flex items-center gap-2.5 text-xs font-medium text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
              >
                <LogOut size={15} />
                <span>Log out</span>
              </button>
            </div>
          </aside>

          {/* Main Content Body */}
          <div className="flex-1 overflow-y-auto custom-scrollbar p-4 sm:p-6 space-y-5 bg-[#000000]">
            {/* Mobile Quick Navigation Strip when viewing a subpage */}
            {activePage !== 'menu' && (
              <div className="md:hidden flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
                {[
                  { id: 'plugins', label: 'Plugins' },
                  { id: 'memory', label: 'Memory' },
                  { id: 'personalization', label: 'Personality' },
                  { id: 'email', label: 'Email' },
                  { id: 'calendar', label: 'Calendar' },
                  { id: 'contacts', label: 'Contacts' },
                  { id: 'wallet', label: 'Wallet' },
                  { id: 'passwords', label: 'Passwords' },
                  { id: 'location', label: 'Location' },
                  { id: 'account', label: 'Account' },
                  { id: 'security', label: 'Security' },
                  { id: 'general', label: 'Appearance' },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => setActivePage(tab.id as SettingsPageId)}
                    className={cn(
                      'min-h-[36px] px-3 py-1.5 rounded-xl text-xs whitespace-nowrap transition-colors cursor-pointer border',
                      activePage === tab.id
                        ? 'bg-[#1c1c20] text-white border-[#3a3a40] font-semibold'
                        : 'bg-[#141416] text-zinc-400 border-[#26262a] hover:text-white'
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            )}

            {activePage === 'menu' ? (
              <>
                {/* Mobile Search Bar */}
                <div className="relative md:hidden">
                  <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-500" />
                  <input 
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search customize & settings..."
                    className="w-full h-11 pl-10 pr-9 rounded-2xl bg-[#141416] border border-[#26262a] text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-500 transition-colors"
                  />
                  {searchQuery && (
                    <button 
                      onClick={() => setSearchQuery('')}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white"
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>

                {/* Filtered Search Results View */}
                {searchQuery.trim() ? (
                  <div className="space-y-3">
                    <div className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider px-1">
                      Matching Sections ({filteredItems.length})
                    </div>
                    {filteredItems.length === 0 ? (
                      <div className="py-12 text-center text-xs text-zinc-500 bg-[#141416] rounded-2xl border border-[#26262a]">
                        No settings matching "{searchQuery}"
                      </div>
                    ) : (
                      <div className="bg-[#141416] border border-[#26262a] rounded-2xl divide-y divide-[#26262a] overflow-hidden">
                        {filteredItems.map(item => (
                          <button
                            key={item.id}
                            onClick={() => {
                              setActivePage(item.id as SettingsPageId);
                              setSearchQuery('');
                            }}
                            className="w-full min-h-[52px] px-4 py-3 flex items-center justify-between text-left hover:bg-[#1c1c20] transition-colors cursor-pointer"
                          >
                            <div className="flex items-center gap-3">
                              <InfraIcon name={item.iconName} size="sm" />
                              <div>
                                <div className="text-xs font-semibold text-white">{item.title}</div>
                                <div className="text-[11px] text-zinc-400">{item.desc}</div>
                              </div>
                            </div>
                            <ChevronRight size={16} className="text-zinc-500" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-6">
                    {/* User Personalization & Core Integrations Grid */}
                    <div className="space-y-3">
                      <div className="flex items-center justify-between px-1">
                        <div>
                          <h2 className="text-sm font-bold text-white tracking-tight">Customize &amp; Integrations</h2>
                          <p className="text-xs text-zinc-400">Configure INFRA plugins, memory, personality, email, calendar, wallet, and location.</p>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {(() => {
                          const gmailInt = integrationsList.find((i) => i.id === 'gmail');
                          const calInt = integrationsList.find((i) => i.id === 'google_calendar');
                          const liveTokens = usageSummary?.creditsRemaining ?? userCredits;
                          const locLabel = settings.location?.city
                            ? [settings.location.city, settings.location.country].filter(Boolean).join(', ')
                            : 'Not configured';
                          return [
                            {
                              id: 'plugins',
                              title: 'Plugins',
                              desc: 'Connected apps, web search & private library',
                              iconName: 'plugins' as InfraIconName,
                            },
                            {
                              id: 'memory',
                              title: 'Memory',
                              desc: settings.memory.enabled ? `${memories.length} memories active` : 'Memory disabled',
                              iconName: 'memory' as InfraIconName,
                            },
                            {
                              id: 'personalization',
                              title: 'Personality',
                              desc: `${settings.personalization.aiStyle} tone · ${settings.personalization.language}`,
                              iconName: 'personality' as InfraIconName,
                            },
                            {
                              id: 'email',
                              title: 'Email',
                              desc: gmailInt?.connected ? `Connected (${gmailInt.accountLabel || 'Gmail'})` : 'Connect Gmail (read-only)',
                              iconName: 'email' as InfraIconName,
                            },
                            {
                              id: 'calendar',
                              title: 'Calendar',
                              desc: calInt?.connected ? `Connected (${calInt.accountLabel || 'Calendar'})` : 'Connect Google Calendar',
                              iconName: 'calendar' as InfraIconName,
                            },
                            {
                              id: 'contacts',
                              title: 'Contacts',
                              desc: 'Coming Soon',
                              iconName: 'contacts' as InfraIconName,
                              badge: 'Coming Soon',
                            },
                            {
                              id: 'wallet',
                              title: 'Wallet',
                              desc: `${liveTokens} / 500 tokens available`,
                              iconName: 'wallet' as InfraIconName,
                            },
                            {
                              id: 'passwords',
                              title: 'Passwords',
                              desc: 'Coming Soon',
                              iconName: 'passwords' as InfraIconName,
                              badge: 'Coming Soon',
                            },
                            {
                              id: 'location',
                              title: 'Location',
                              desc: settings.location?.shareWithAssistant ? `Shared · ${locLabel}` : locLabel,
                              iconName: 'location' as InfraIconName,
                            },
                          ];
                        })().map((card) => (
                          <button
                            key={card.id}
                            onClick={() => setActivePage(card.id as SettingsPageId)}
                            className="min-h-[76px] p-4 rounded-2xl bg-[#141416] hover:bg-[#1a1a1e] border border-[#26262a] hover:border-[#3a3a42] text-left flex items-center justify-between gap-3 transition-colors cursor-pointer group"
                          >
                            <div className="flex items-center gap-3.5 min-w-0">
                              <InfraIcon name={card.iconName} size="md" />
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="text-xs font-semibold text-white truncate">{card.title}</span>
                                  {card.badge && (
                                    <span className="px-1.5 py-0.5 rounded-md bg-white/5 border border-white/10 text-[9px] font-semibold text-zinc-400 shrink-0">
                                      {card.badge}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-zinc-400 truncate mt-0.5">{card.desc}</div>
                              </div>
                            </div>
                            <ChevronRight size={16} className="text-zinc-500 group-hover:text-zinc-300 shrink-0" />
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Account & System Settings Group */}
                    <div className="space-y-2.5">
                      <div className="text-[11px] font-semibold text-zinc-500 uppercase tracking-wider px-1">Account &amp; System</div>
                      <div className="bg-[#141416] border border-[#26262a] rounded-2xl divide-y divide-[#26262a] overflow-hidden">
                        <button 
                          onClick={() => setActivePage('account')}
                          className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between hover:bg-[#1c1c20] transition-colors text-left cursor-pointer"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-9 h-9 rounded-full bg-zinc-800 border border-[#26262a] flex items-center justify-center font-bold text-xs text-white overflow-hidden shrink-0">
                              {settings.account.avatarUrl || profileData.avatarUrl ? (
                                <img src={sanitizeImageSrc(settings.account.avatarUrl || profileData.avatarUrl)} alt="Avatar" className="w-full h-full object-cover" />
                              ) : (
                                (profileData.fullName || user?.displayName || 'U')[0]?.toUpperCase()
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-white truncate">{profileData.fullName || user?.displayName || settings.account.displayName}</div>
                              <div className="text-[11px] text-zinc-400 truncate">{user?.email || profileData.email || settings.account.email || 'Account email'}</div>
                            </div>
                          </div>
                          <ChevronRight size={16} className="text-zinc-500 shrink-0" />
                        </button>

                        {([
                          { id: 'workspace', title: 'Workspace & Export', desc: settings.workspace.name || 'Autosave & export preferences', iconName: 'hub' },
                          { id: 'general', title: 'Appearance & General', desc: 'Pure black theme, Fast Answers & keyboard', iconName: 'general' },
                          { id: 'voice', title: 'Voice & Speech', desc: `${settings.voice.voiceName} · ${settings.voice.speechRate}x`, iconName: 'voice' },
                          { id: 'usage', title: 'Usage & Limits', desc: `${usageSummary?.creditsRemaining ?? userCredits} / 500 tokens remaining`, iconName: 'credits' },
                          { id: 'premium', title: 'Plan & Token Top-Up', desc: `Current tier: ${settings.premium.status}`, iconName: 'credits' },
                          { id: 'notifications', title: 'Notifications', desc: settings.notifications.enabled ? 'Enabled' : 'Disabled', iconName: 'notifications' },
                          { id: 'safety', title: 'Safety & Guardrails', desc: 'Content protection & audit events', iconName: 'security' },
                          { id: 'security', title: 'Security & Login', desc: 'Password reset & email verification', iconName: 'security' },
                          { id: 'storage', title: 'File Storage', desc: '350 MB private cloud quota', iconName: 'storage' },
                          { id: 'privacy', title: 'Privacy Center', desc: 'Export JSON data & account deletion', iconName: 'privacy' },
                          { id: 'history', title: 'History & Conversations', desc: `${sessions.length} stored conversations`, iconName: 'history' },
                          { id: 'ads', title: 'Ads Controls', desc: 'Zero ads, zero trackers', iconName: 'ads' },
                        ] as Array<{ id: SettingsPageId; title: string; desc: string; iconName: InfraIconName }>).map((row) => (
                          <button
                            key={row.id}
                            onClick={() => setActivePage(row.id)}
                            className="w-full min-h-[52px] px-4 py-3 flex items-center justify-between hover:bg-[#1c1c20] transition-colors text-left cursor-pointer"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <InfraIcon name={row.iconName} size="sm" />
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-white truncate">{row.title}</div>
                                <div className="text-[11px] text-zinc-400 truncate">{row.desc}</div>
                              </div>
                            </div>
                            <ChevronRight size={16} className="text-zinc-500 shrink-0" />
                          </button>
                        ))}
                      </div>
                    </div>

                    {onOpenLegal && (
                      <div className="space-y-2.5">
                        <div className="text-[11px] font-semibold text-zinc-500 uppercase tracking-wider px-1">Legal</div>
                        <div className="bg-[#141416] border border-[#26262a] rounded-2xl divide-y divide-[#26262a] overflow-hidden">
                          <button
                            type="button"
                            onClick={() => onOpenLegal('privacy')}
                            className="w-full min-h-[52px] px-4 py-3 flex items-center justify-between hover:bg-[#1c1c20] transition-colors text-left cursor-pointer"
                          >
                            <div className="flex items-center gap-3">
                              <div className="w-8 h-8 rounded-xl bg-[#0c0c0e] border border-[#26262a] flex items-center justify-center text-zinc-300 shrink-0">
                                <ShieldCheck size={15} />
                              </div>
                              <div>
                                <div className="text-xs font-semibold text-white">Privacy Policy</div>
                                <div className="text-[11px] text-zinc-400">How INFRA stores and protects your data</div>
                              </div>
                            </div>
                            <ChevronRight size={16} className="text-zinc-500 shrink-0" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenLegal('terms')}
                            className="w-full min-h-[52px] px-4 py-3 flex items-center justify-between hover:bg-[#1c1c20] transition-colors text-left cursor-pointer"
                          >
                            <div className="flex items-center gap-3">
                              <div className="w-8 h-8 rounded-xl bg-[#0c0c0e] border border-[#26262a] flex items-center justify-center text-zinc-300 shrink-0">
                                <FileText size={15} />
                              </div>
                              <div>
                                <div className="text-xs font-semibold text-white">Terms &amp; Conditions</div>
                                <div className="text-[11px] text-zinc-400">Service usage rules and account responsibilities</div>
                              </div>
                            </div>
                            <ChevronRight size={16} className="text-zinc-500 shrink-0" />
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Log out button (mobile view / quick access) */}
                    <div className="md:hidden bg-[#141416] border border-[#26262a] rounded-2xl overflow-hidden">
                      <button 
                        onClick={() => setLogoutConfirmOpen(true)}
                        className="w-full min-h-[52px] px-4 py-3 flex items-center justify-between hover:bg-red-500/10 transition-colors text-left text-red-400 cursor-pointer"
                      >
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-xl bg-red-500/15 text-red-400 flex items-center justify-center">
                            <LogOut size={16} />
                          </div>
                          <div>
                            <div className="text-xs font-bold text-red-400">Log out</div>
                            <div className="text-[11px] text-zinc-400">Sign out from this device</div>
                          </div>
                        </div>
                        <ChevronRight size={16} className="text-red-400/60" />
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              /* Sub-Pages Renderer */
              <div className="space-y-6">
              {/* ACCOUNT SUB-PAGE */}
              {activePage === 'account' && (
                <div className="space-y-6">
                  <div className="bg-[#2C2C2C] border border-[#414141] rounded-2xl p-5 space-y-5">
                    <div className="flex items-center gap-4">
                      <div className="relative">
                        <div className="w-16 h-16 rounded-full bg-gradient-to-br from-[#ff4e00] to-[#9b72cb] flex items-center justify-center font-bold text-xl text-white overflow-hidden shadow-lg">
                          {(() => {
                            const safeAvatar = sanitizeImageSrc(settings.account.avatarUrl || profileData.avatarUrl);
                            return safeAvatar ? (
                              <img src={safeAvatar} alt="Avatar" className="w-full h-full object-cover" />
                            ) : (
                              (profileData.fullName || user?.displayName || 'U')[0]?.toUpperCase()
                            );
                          })()}
                        </div>
                        <input 
                          type="file" 
                          ref={fileInputRef} 
                          onChange={handleAvatarChange} 
                          accept="image/*" 
                          className="hidden" 
                        />
                        <button 
                          onClick={() => fileInputRef.current?.click()}
                          className="absolute -bottom-1 -right-1 p-1.5 rounded-full bg-[#1A1A1A] border border-[#414141] text-white hover:bg-[#383838] transition-colors"
                          title="Change Profile Photo"
                        >
                          <Camera size={12} />
                        </button>
                      </div>
                      <div className="flex-1 min-w-0">
                        <h3 className="text-sm font-bold text-white truncate">{profileData.fullName || user?.displayName || 'User'}</h3>
                        <p className="text-xs text-[#A0A0A0] truncate">{user?.email || profileData.email || 'No email on file'}</p>
                        <div className="flex flex-wrap items-center gap-1.5 mt-1">
                          <span className="inline-block text-[10px] bg-[#4285f4]/15 text-[#4285f4] px-2 py-0.5 rounded font-mono">
                            {user?.uid ? `UID: ${user.uid.slice(0, 10)}...` : 'Signed out'}
                          </span>
                          {auth.currentUser?.emailVerified && (
                            <span className="inline-flex items-center gap-1 text-[10px] bg-emerald-500/15 text-emerald-400 px-2 py-0.5 rounded font-semibold">
                              <CheckCircle2 size={10} />
                              <span>Verified</span>
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="space-y-3 pt-3 border-t border-[#414141]">
                      <div className="space-y-1">
                        <label className="text-[11px] font-bold text-[#A0A0A0] uppercase">Display Name</label>
                        <input 
                          type="text" 
                          value={profileData.fullName || ''} 
                          onChange={(e) => {
                            const val = e.target.value;
                            setProfileData((prev: any) => ({ ...prev, fullName: val }));
                          }}
                          placeholder="Your display name"
                          className="w-full px-3 py-2 bg-[#1A1A1A] border border-[#414141] rounded-xl text-xs text-white focus:outline-none focus:border-[#4285f4]"
                        />
                      </div>

                      <button 
                        onClick={() => {
                          handleUpdate('account', { displayName: profileData.fullName }, "Display name updated!");
                        }}
                        className="w-full py-2.5 bg-[#4285f4] hover:bg-[#3b78e7] text-white font-bold text-xs rounded-xl transition-colors"
                      >
                        Save Profile Changes
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* WORKSPACE PREFERENCES SUB-PAGE */}
              {activePage === 'workspace' && (
                <div className="space-y-4">
                  <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-5 space-y-4">
                    <div className="space-y-1">
                      <label className="text-[11px] font-bold text-[#A0A0A0] uppercase">Workspace Title</label>
                      <input 
                        type="text" 
                        value={settings.workspace.name} 
                        onChange={(e) => handleUpdate('workspace', { name: e.target.value })}
                        className="w-full px-3 py-2 bg-[#0c0c0e] border border-[#26262a] rounded-xl text-xs text-white focus:outline-none focus:border-[#4285f4]"
                      />
                    </div>

                    <div className="flex items-center justify-between pt-2">
                      <div>
                        <div className="text-xs font-bold text-white">Autosave Conversations</div>
                        <div className="text-[11px] text-[#A0A0A0]">Automatically commit turns to cloud history</div>
                      </div>
                      <input 
                        type="checkbox" 
                        checked={settings.workspace.autosave} 
                        onChange={(e) => handleUpdate('workspace', { autosave: e.target.checked }, "Autosave updated")}
                        className="w-4 h-4 accent-[#4285f4] rounded cursor-pointer"
                      />
                    </div>

                    <div className="space-y-1 pt-2">
                      <label className="text-[11px] font-bold text-[#A0A0A0] uppercase">Default Export Format</label>
                      <select 
                        value={settings.workspace.defaultExportFormat}
                        onChange={(e) => handleUpdate('workspace', { defaultExportFormat: e.target.value as any }, "Export format set")}
                        className="w-full px-3 py-2 bg-[#0c0c0e] border border-[#26262a] rounded-xl text-xs text-white focus:outline-none"
                      >
                        <option value="markdown">Markdown (.md)</option>
                        <option value="json">JSON Structured Data (.json)</option>
                        <option value="pdf">Formatted PDF Document (.pdf)</option>
                      </select>
                    </div>
                  </div>
                </div>
              )}

              {/* PREMIUM SUB-PAGE */}
              {activePage === 'premium' && (
                <div className="space-y-5">
                  <div className="bg-gradient-to-br from-[#2C2C2C] to-[#1A1A1A] border border-[#4285f4]/30 rounded-2xl p-6 space-y-4 relative overflow-hidden">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Sparkles size={20} className="text-[#4285f4]" />
                        <h3 className="text-sm font-bold text-white">INFRA Premium Access</h3>
                      </div>
                      <span className="px-2.5 py-1 rounded-full bg-[#4285f4]/15 text-[#4285f4] text-[10px] font-mono font-bold uppercase">
                        {settings.premium.status}
                      </span>
                    </div>

                    <p className="text-xs text-[#A0A0A0] leading-relaxed">
                      Enjoy ultra-fast responses, live voice conversations, vision & document analysis, 2D/3D sandboxes, and validated ZIP exports.
                    </p>

                    <div className="grid grid-cols-2 gap-3 pt-2">
                      <div className="p-3 bg-[#111111] rounded-xl border border-[#414141]">
                        <div className="text-[10px] text-[#A0A0A0] uppercase font-bold">Available Credits</div>
                        <div className="text-xl font-bold text-white mt-1">{userCredits}</div>
                      </div>
                      <div className="p-3 bg-[#111111] rounded-xl border border-[#414141]">
                        <div className="text-[10px] text-[#A0A0A0] uppercase font-bold">Model Quota Tier</div>
                        <div className="text-xl font-bold text-[#34a853] mt-1">Free & Fast</div>
                      </div>
                    </div>

                    <button 
                      onClick={() => {
                        onClose();
                        onOpenTopUp?.();
                      }}
                      className="w-full py-2.5 bg-[#4285f4] hover:bg-[#3b78e7] text-white font-bold text-xs rounded-xl transition-all"
                    >
                      Manage Credits & Top Up
                    </button>
                  </div>
                </div>
              )}

              {/* PERSONALIZATION SUB-PAGE */}
              {activePage === 'personalization' && (
                <div className="space-y-4">
                  <div className="bg-[#2C2C2C] border border-[#414141] rounded-2xl p-5 space-y-4">
                    <div className="space-y-1.5">
                      <label className="text-[11px] font-bold text-[#A0A0A0] uppercase">AI Response Style</label>
                      <select 
                        value={settings.personalization.aiStyle}
                        onChange={(e) => handleUpdate('personalization', { aiStyle: e.target.value as any }, "Response style updated")}
                        className="w-full px-3 py-2 bg-[#1A1A1A] border border-[#414141] rounded-xl text-xs text-white focus:outline-none"
                      >
                        <option value="balanced">Balanced & Thoughtful (Recommended)</option>
                        <option value="concise">Concise & Direct (Speed-first)</option>
                        <option value="detailed">Comprehensive & Academic</option>
                        <option value="coding">Code Specialist (Implementation-first)</option>
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[11px] font-bold text-[#A0A0A0] uppercase">Language Preference</label>
                      <select 
                        value={settings.personalization.language}
                        onChange={(e) => handleUpdate('personalization', { language: e.target.value as any }, "Language preference updated")}
                        className="w-full px-3 py-2 bg-[#1A1A1A] border border-[#414141] rounded-xl text-xs text-white focus:outline-none"
                      >
                        <option value="english">English (Standard)</option>
                        <option value="hinglish">Hinglish (Natural Hindi + English mix)</option>
                        <option value="hindi">Hindi (हिंदी)</option>
                        <option value="gujarati">Gujarati (ગુજરાતી / Roman)</option>
                      </select>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <label className="text-[11px] font-bold text-[#A0A0A0] uppercase">Default INFRA Model</label>
                        <select
                          value={settings.personalization.defaultModel || 'atom'}
                          onChange={(e) => handleUpdate('personalization', { defaultModel: e.target.value as any }, "Default model updated")}
                          className="w-full px-3 py-2 bg-[#0c0c0e] border border-[#26262a] rounded-xl text-xs text-white focus:outline-none"
                        >
                          {INFRA_MODEL_CATALOG.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name} — {m.tagline}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <label className="text-[11px] font-bold text-[#A0A0A0] uppercase">Response Length</label>
                        <select
                          value={settings.personalization.responseLength || 'normal'}
                          onChange={(e) => handleUpdate('personalization', { responseLength: e.target.value as any }, "Response length updated")}
                          className="w-full px-3 py-2 bg-[#1A1A1A] border border-[#414141] rounded-xl text-xs text-white focus:outline-none"
                        >
                          <option value="compact">Compact</option>
                          <option value="normal">Normal</option>
                          <option value="comprehensive">Comprehensive</option>
                        </select>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[11px] font-bold text-[#A0A0A0] uppercase">Emoji Frequency</label>
                      <select
                        value={settings.personalization.emojiFrequency || (settings.personalization.enableEmoji === false ? 'none' : 'medium')}
                        onChange={(e) => {
                          const freq = e.target.value as 'none' | 'low' | 'medium' | 'high';
                          handleUpdate(
                            'personalization',
                            { emojiFrequency: freq, enableEmoji: freq !== 'none' },
                            "Emoji preference updated"
                          );
                        }}
                        className="w-full px-3 py-2 bg-[#1A1A1A] border border-[#414141] rounded-xl text-xs text-white focus:outline-none"
                      >
                        <option value="none">None (Zero emojis)</option>
                        <option value="low">Low (Minimal)</option>
                        <option value="medium">Medium (Natural)</option>
                        <option value="high">High (Expressive)</option>
                      </select>
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <div>
                        <div className="text-xs font-bold text-white">Automatic Availability Failover</div>
                        <div className="text-[11px] text-[#A0A0A0]">Seamlessly keep your conversation running if an engine experiences temporary load</div>
                      </div>
                      <input
                        type="checkbox"
                        checked={settings.personalization.allowFallback !== false}
                        onChange={(e) => handleUpdate('personalization', { allowFallback: e.target.checked }, "Failover policy updated")}
                        className="w-4 h-4 accent-[#4285f4] rounded cursor-pointer"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[11px] font-bold text-[#A0A0A0] uppercase">Custom System Instructions</label>
                      <textarea 
                        rows={4}
                        value={profileData.customSystemInstructions || ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          setProfileData((prev: any) => ({ ...prev, customSystemInstructions: val }));
                          try {
                            localStorage.setItem('infra_custom_system_instructions', val);
                            localStorage.setItem('infbott_custom_system_instructions', val);
                          } catch (err) {}
                        }}
                        placeholder="What would you like INFRA to know about you to provide better responses?"
                        className="w-full p-3 bg-[#1A1A1A] border border-[#414141] rounded-xl text-xs text-white placeholder-[#A0A0A0] focus:outline-none focus:border-[#4285f4] custom-scrollbar"
                      />
                    </div>

                    <button 
                      onClick={() => handleUpdate('personalization', { customInstructions: profileData.customSystemInstructions || '' }, "Instructions saved!")}
                      className="w-full py-2.5 bg-[#4285f4] hover:bg-[#3b78e7] text-white font-bold text-xs rounded-xl transition-colors"
                    >
                      Save Custom Instructions
                    </button>
                  </div>
                </div>
              )}

              {/* MEMORY SUB-PAGE */}
              {activePage === 'memory' && (
                <div className="space-y-4">
                  <div className="bg-[#2C2C2C] border border-[#414141] rounded-2xl p-5 space-y-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="text-xs font-bold text-white">Enable Long-Term Memory</div>
                        <div className="text-[11px] text-[#A0A0A0]">Allow INFRA to remember important facts across chats</div>
                      </div>
                      <input 
                        type="checkbox" 
                        checked={settings.memory.enabled} 
                        onChange={(e) => handleUpdate('memory', { enabled: e.target.checked }, "Memory setting updated")}
                        className="w-4 h-4 accent-[#4285f4] rounded cursor-pointer"
                      />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between px-1">
                      <span className="text-[11px] font-bold text-[#A0A0A0] uppercase tracking-wider">
                        Saved Memories ({memories.length})
                      </span>
                      {memories.length > 0 && onClearAllMemories && (
                        <button 
                          onClick={() => {
                            setConfirmModal({
                              title: 'Clear All Saved Memories?',
                              description: 'This permanently deletes all facts stored in your long-term memory across conversations.',
                              confirmLabel: 'Clear All',
                              onConfirm: async () => {
                                await onClearAllMemories();
                                setSaveToast("All memories cleared!");
                                setTimeout(() => setSaveToast(null), 2500);
                              }
                            });
                          }}
                          className="text-[11px] text-red-400 hover:text-red-300 font-semibold"
                        >
                          Clear All
                        </button>
                      )}
                    </div>

                    {memories.length === 0 ? (
                      <div className="p-8 text-center text-xs text-[#A0A0A0] bg-[#111111] rounded-2xl border border-[#414141]/50">
                        No memories saved yet. Talk to INFRA and it will automatically remember key facts!
                      </div>
                    ) : (
                      <div className="bg-[#2C2C2C] border border-[#414141] rounded-2xl divide-y divide-[#414141] overflow-hidden max-h-72 overflow-y-auto custom-scrollbar">
                        {memories.map((m, idx) => (
                          <div key={m.id || `mem-${idx}`} className="p-3.5 flex items-center justify-between gap-3 hover:bg-[#383838] transition-colors">
                            <div className="flex-1 min-w-0">
                              <p className="text-xs text-white leading-relaxed">{m.memory}</p>
                              <span className="text-[10px] text-[#A0A0A0] font-mono mt-1 block">
                                {m.category} · {new Date(m.created_at || Date.now()).toLocaleDateString()}
                              </span>
                            </div>
                            {onDeleteMemory && m.id && (
                              <button 
                                onClick={() => {
                                  onDeleteMemory(m.id!);
                                  setSaveToast("Memory deleted");
                                  setTimeout(() => setSaveToast(null), 2000);
                                }}
                                className="p-1.5 text-[#A0A0A0] hover:text-red-400 hover:bg-red-500/10 rounded-lg transition-colors"
                                title="Delete Memory"
                              >
                                <Trash2 size={14} />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* PLUGINS & PRIVATE LIBRARY SUB-PAGE */}
              {activePage === 'plugins' && (
                <div className="space-y-6">
                  {/* 13-Integration Connected Plugins Directory */}
                  <PluginsDirectoryPanel
                    onStatusNotice={(msg) => {
                      setSaveToast(msg);
                      setTimeout(() => setSaveToast(null), 2500);
                    }}
                  />

                  {/* Plugin Directory */}
                  <div className="space-y-2">
                    <div className="text-xs font-bold text-white uppercase tracking-wider">Tools &amp; Search Grounding</div>
                    <div className="bg-[#2C2C2C] border border-[#414141] rounded-2xl divide-y divide-[#414141] overflow-hidden">
                      {[
                        { key: 'webGrounding', label: 'Live Web Search Grounding', desc: 'Real-time live internet search & verified web citations', icon: ExternalLink },
                        { key: 'librarySearch', label: 'Private Library Document Search', desc: 'Search only your own indexed notes & uploaded files', icon: FolderOpen },
                        { key: 'codeSandbox', label: 'Isolated Code Sandbox', desc: 'Secure sandbox for HTML, JS, Canvas, Three.js 3D & Python', icon: Code2 },
                        { key: 'documentVision', label: 'Vision & Document Understanding', desc: 'Analyze uploaded photos, diagrams, PDFs, CSVs, and code', icon: FileText },
                        { key: 'minecraftEngine', label: 'Minecraft Engineering System', desc: 'Command blocks, datapacks, and schematics', icon: Zap },
                      ].map(plugin => {
                        const Icon = plugin.icon;
                        const isEnabled = (settings.plugins as any)[plugin.key];
                        return (
                          <div key={plugin.key} className="p-4 flex items-center justify-between gap-3">
                            <div className="flex items-center gap-3">
                              <div className="w-8 h-8 rounded-xl bg-[#1A1A1A] flex items-center justify-center text-white">
                                <Icon size={16} />
                              </div>
                              <div>
                                <div className="text-xs font-bold text-white">{plugin.label}</div>
                                <div className="text-[11px] text-[#A0A0A0]">{plugin.desc}</div>
                              </div>
                            </div>
                            <input 
                              type="checkbox" 
                              checked={Boolean(isEnabled)} 
                              onChange={(e) => handleUpdate('plugins', { [plugin.key]: e.target.checked } as any, `${plugin.label} updated`)}
                              className="w-4 h-4 accent-[#4285f4] rounded cursor-pointer shrink-0"
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Private User Document Library Manager */}
                  <div className="space-y-3 p-4 bg-[#18181b] border border-[#3f3f46] rounded-2xl">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <div className="p-1.5 rounded-lg bg-[#4285f4]/15 border border-[#4285f4]/30 text-[#4285f4]">
                          <FolderOpen size={16} />
                        </div>
                        <div>
                          <div className="text-xs font-bold text-white">Private Document Library ({libraryDocs.length})</div>
                          <div className="text-[11px] text-white/50">User-isolated knowledge base — searchable when Private Library Search is ON</div>
                        </div>
                      </div>

                      <div>
                        <input
                          ref={libraryInputRef}
                          type="file"
                          accept=".txt,.md,.json,.ts,.tsx,.js,.jsx,.py,.csv,.html,.css,.yml,.yaml"
                          onChange={handleUploadLibraryFile}
                          className="hidden"
                        />
                        <button
                          type="button"
                          disabled={isUploadingLibrary}
                          onClick={() => libraryInputRef.current?.click()}
                          className="px-3 py-1.5 rounded-xl bg-[#4285f4] hover:bg-[#3b78e7] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <Upload size={13} />
                          <span>{isUploadingLibrary ? 'Indexing...' : 'Index File'}</span>
                        </button>
                      </div>
                    </div>

                    {libraryDocs.length === 0 ? (
                      <div className="p-4 text-center text-xs text-[#A0A0A0] bg-black/40 rounded-xl border border-white/5">
                        No documents indexed yet. Upload text, markdown, JSON, CSV, or code files for private retrieval.
                      </div>
                    ) : (
                      <div className="bg-black/40 border border-white/10 rounded-xl divide-y divide-white/5 max-h-48 overflow-y-auto custom-scrollbar">
                        {libraryDocs.map(doc => (
                          <div key={doc.id} className="px-3 py-2.5 flex items-center justify-between gap-2 text-xs">
                            <div className="min-w-0">
                              <div className="font-medium text-white truncate">{doc.name}</div>
                              <div className="text-[10px] text-[#A0A0A0] font-mono">
                                {(doc.sizeBytes / 1024).toFixed(1)} KB · {new Date(doc.createdAt).toLocaleDateString()}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleDeleteLibraryDoc(doc.id)}
                              className="p-1.5 rounded-lg text-[#A0A0A0] hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
                              title="Remove document"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* GitHub Repository Isolation Sandbox Inspector */}
                  <div className="space-y-3 p-4 bg-[#18181b] border border-[#3f3f46] rounded-2xl">
                    <div className="flex items-center gap-2">
                      <div className="p-1.5 rounded-lg bg-white/10 text-white">
                        <GitBranch size={16} />
                      </div>
                      <div>
                        <div className="text-xs font-bold text-white">GitHub Repository Sandbox Inspector</div>
                        <div className="text-[11px] text-white/50">Audit repository manifests and inspect safety permissions before sandbox execution</div>
                      </div>
                    </div>

                    <div className="flex gap-2 pt-1">
                      <input
                        type="url"
                        placeholder="https://github.com/owner/repository"
                        value={repoUrlInput}
                        onChange={(e) => setRepoUrlInput(e.target.value)}
                        className="flex-1 px-3 py-2 bg-[#121214] border border-[#3f3f46] rounded-xl text-xs text-white placeholder-white/40 focus:outline-none focus:border-blue-400"
                      />
                      <button
                        onClick={handleInspectRepo}
                        disabled={isInspectingRepo || !repoUrlInput.trim()}
                        className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-bold transition-all cursor-pointer shrink-0 flex items-center gap-1.5"
                      >
                        {isInspectingRepo ? (
                          <>
                            <RefreshCw size={12} className="animate-spin" />
                            <span>Auditing...</span>
                          </>
                        ) : (
                          <span>Inspect Repo</span>
                        )}
                      </button>
                    </div>

                    {inspectError && (
                      <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs">
                        {inspectError}
                      </div>
                    )}

                    {inspectedRepo && (
                      <div className="space-y-3 pt-2 text-xs border-t border-white/10">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-white">{inspectedRepo.name}</span>
                          <span className="px-2 py-0.5 rounded-full bg-green-500/20 text-green-300 text-[10px] font-bold">
                            ★ {inspectedRepo.stars} • {inspectedRepo.language}
                          </span>
                        </div>

                        <p className="text-white/70 text-[11px]">{inspectedRepo.description}</p>

                        <div className="p-3 bg-black/40 rounded-xl space-y-2 border border-white/5">
                          <div className="font-bold text-[11px] text-blue-300">Security & Isolation Audit:</div>
                          <ul className="space-y-1 text-[11px] text-white/80">
                            {inspectedRepo.securityAudit.map((item: string, idx: number) => (
                              <li key={`audit-${idx}`} className="flex items-start gap-1.5">
                                <span className="text-blue-400 font-bold">•</span>
                                <span>{item}</span>
                              </li>
                            ))}
                          </ul>
                        </div>

                        <div className="flex flex-wrap gap-1.5 items-center">
                          <span className="text-[10px] text-white/50">Required Permissions:</span>
                          {inspectedRepo.permissionsRequired.map((perm: string) => (
                            <span key={perm} className="px-2 py-0.5 rounded-md bg-white/10 text-white font-mono text-[10px]">
                              {perm}
                            </span>
                          ))}
                        </div>

                        <div className="pt-1 space-y-2">
                          <button
                            disabled={isInstallingRepo}
                            onClick={async () => {
                              setIsInstallingRepo(true);
                              setRepoInstallLogs(['Initializing isolated sandbox clone...']);
                              const installRes = await workspaceService.installRepository(repoUrlInput.trim(), 'default', (prog) => {
                                setRepoInstallLogs(prog.logs);
                              });
                              setIsInstallingRepo(false);
                              if (installRes.success) {
                                setSaveToast(`Installed ${inspectedRepo.name} into isolated workspace`);
                              } else {
                                setInspectError(installRes.error || 'Repository sandbox install failed');
                              }
                              setTimeout(() => setSaveToast(null), 3000);
                            }}
                            className="w-full py-2 rounded-xl bg-green-600 hover:bg-green-500 disabled:opacity-50 text-white font-bold text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer shadow-md"
                          >
                            <Play size={13} className="fill-white" />
                            <span>{isInstallingRepo ? 'Installing into Isolated Sandbox...' : 'Install & Launch in Isolated Sandbox'}</span>
                          </button>
                          {repoInstallLogs.length > 0 && (
                            <div className="p-2.5 rounded-xl bg-black/60 border border-white/10 font-mono text-[10px] text-emerald-300 max-h-32 overflow-y-auto space-y-0.5">
                              {repoInstallLogs.map((l, i) => (
                                <div key={`repolog-${i}`}>{l}</div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* GENERAL & APPEARANCE SUB-PAGE */}
              {activePage === 'general' && (
                <div className="space-y-4">
                  {/* Experience & Behavior */}
                  <div className="bg-[#2C2C2C] border border-[#414141] rounded-2xl p-5 space-y-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="text-xs font-bold text-white">Fast Answers</div>
                        <div className="text-[11px] text-[#A0A0A0]">Prioritize direct, concise replies with minimal latency</div>
                      </div>
                      <input 
                        type="checkbox" 
                        checked={Boolean(settings.general.fastAnswers)} 
                        onChange={(e) => handleUpdate('general', { fastAnswers: e.target.checked }, "Fast Answers updated")}
                        className="w-4 h-4 accent-[#4285f4] rounded cursor-pointer"
                      />
                    </div>

                    <div className="space-y-1.5 pt-2 border-t border-[#414141]">
                      <label className="text-[11px] font-bold text-[#A0A0A0] uppercase">Surface Style</label>
                      <select 
                        value={settings.general.theme}
                        onChange={(e) => handleUpdate('general', { theme: e.target.value as any }, "Theme applied")}
                        className="w-full px-3 py-2 bg-[#1A1A1A] border border-[#414141] rounded-xl text-xs text-white focus:outline-none"
                      >
                        <option value="pure-black">Pure Black OLED (#000000 - Default)</option>
                        <option value="liquid-oled">Liquid Glow (Subtle ambient light)</option>
                        <option value="high-contrast">High Contrast (Max accessibility)</option>
                      </select>
                    </div>

                    <div className="flex items-center justify-between pt-2">
                      <div>
                        <div className="text-xs font-bold text-white">UI Sound Effects</div>
                        <div className="text-[11px] text-[#A0A0A0]">Subtle audio cues for send, receive, and completions</div>
                      </div>
                      <input 
                        type="checkbox" 
                        checked={settings.general.soundEnabled} 
                        onChange={(e) => handleUpdate('general', { soundEnabled: e.target.checked }, "Sound preferences saved")}
                        className="w-4 h-4 accent-[#4285f4] rounded cursor-pointer"
                      />
                    </div>

                    <div className="flex items-center justify-between pt-2">
                      <div>
                        <div className="text-xs font-bold text-white">Enter to Send Message</div>
                        <div className="text-[11px] text-[#A0A0A0]">Press Enter to send, Shift+Enter for new line</div>
                      </div>
                      <input 
                        type="checkbox" 
                        checked={settings.general.enterSendsMessage} 
                        onChange={(e) => handleUpdate('general', { enterSendsMessage: e.target.checked }, "Keyboard behavior saved")}
                        className="w-4 h-4 accent-[#4285f4] rounded cursor-pointer"
                      />
                    </div>

                    <div className="flex items-center justify-between pt-2">
                      <div>
                        <div className="text-xs font-bold text-white">Reduced Motion</div>
                        <div className="text-[11px] text-[#A0A0A0]">Disable liquid fluid backgrounds and micro-animations</div>
                      </div>
                      <input 
                        type="checkbox" 
                        checked={settings.general.reduceMotion} 
                        onChange={(e) => handleUpdate('general', { reduceMotion: e.target.checked }, "Motion preference saved")}
                        className="w-4 h-4 accent-[#4285f4] rounded cursor-pointer"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* EMAIL (GMAIL) SUB-PAGE */}
              {activePage === 'email' && (() => {
                const gmailInt = integrationsList.find((i) => i.id === 'gmail');
                return (
                  <div className="space-y-4">
                    <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-5 space-y-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <InfraIcon name="email" size="md" />
                          <div className="min-w-0">
                            <div className="text-sm font-bold text-white flex items-center gap-2">
                              <span>Gmail Integration</span>
                              <span
                                className={cn(
                                  'px-2 py-0.5 rounded-full text-[10px] font-semibold border',
                                  gmailInt?.connected
                                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                    : 'bg-zinc-800 text-zinc-400 border-[#26262a]'
                                )}
                              >
                                {gmailInt?.connected ? 'Connected' : 'Not Connected'}
                              </span>
                            </div>
                            <p className="text-xs text-zinc-400 truncate">
                              {gmailInt?.connected
                                ? `Signed in as ${gmailInt.accountEmail || gmailInt.accountLabel || 'Google account'} (read-only scope)`
                                : 'Connect Gmail with read-only OAuth scope to query threads inside INFRA.'}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {gmailInt?.connected ? (
                            <button
                              type="button"
                              disabled={isEmailBusy}
                              onClick={async () => {
                                setIsEmailBusy(true);
                                const res = await disconnectIntegrationPlugin('gmail');
                                setIsEmailBusy(false);
                                if (res.ok && res.integrations) {
                                  setIntegrationsList(res.integrations);
                                  setEmailResults([]);
                                  setSaveToast('Gmail disconnected');
                                  setTimeout(() => setSaveToast(null), 2500);
                                } else {
                                  setActionError(res.error || 'Failed to disconnect Gmail.');
                                }
                              }}
                              className="min-h-[36px] px-3 py-1.5 rounded-xl bg-red-600/20 hover:bg-red-600 text-red-300 hover:text-white border border-red-500/30 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                            >
                              Disconnect
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={isEmailBusy}
                              onClick={async () => {
                                setIsEmailBusy(true);
                                const res = await connectGoogleWorkspacePlugin('gmail');
                                setIsEmailBusy(false);
                                if (res.ok) {
                                  if (res.integrations) setIntegrationsList(res.integrations);
                                  else await loadIntegrationsState(true);
                                  setSaveToast(`Connected Gmail (${res.accountLabel || 'Google'})`);
                                  setTimeout(() => setSaveToast(null), 2500);
                                } else {
                                  setActionError(res.message || 'Gmail connection failed.');
                                }
                              }}
                              className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-[#4285f4] hover:bg-[#3b78e7] text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                            >
                              {isEmailBusy ? 'Connecting...' : 'Connect Gmail'}
                            </button>
                          )}
                        </div>
                      </div>

                      {integrationsError && (
                        <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-200">
                          {integrationsError}
                        </div>
                      )}

                      {gmailInt?.connected && (
                        <>
                          <div className="pt-3 border-t border-[#26262a] space-y-3">
                            <div className="flex items-center justify-between">
                              <div>
                                <div className="text-xs font-semibold text-white">Enable Gmail Tool</div>
                                <div className="text-[11px] text-zinc-400">Allow assistant requests to inspect Gmail when needed</div>
                              </div>
                              <input
                                type="checkbox"
                                checked={Boolean(gmailInt.enabled)}
                                onChange={async (e) => {
                                  const res = await updateIntegrationPluginSettings('gmail', { enabled: e.target.checked });
                                  if (res.ok && res.integrations) {
                                    setIntegrationsList(res.integrations);
                                    setSaveToast('Gmail plugin state saved');
                                    setTimeout(() => setSaveToast(null), 2000);
                                  }
                                }}
                                className="w-4 h-4 accent-[#4285f4] rounded cursor-pointer"
                              />
                            </div>
                            <div className="flex items-center justify-between">
                              <div>
                                <div className="text-xs font-semibold text-white">Auto-Context Grounding</div>
                                <div className="text-[11px] text-zinc-400">Attach relevant email context on matching queries</div>
                              </div>
                              <input
                                type="checkbox"
                                checked={Boolean(gmailInt.settings?.autoContext)}
                                onChange={async (e) => {
                                  const res = await updateIntegrationPluginSettings('gmail', { settings: { autoContext: e.target.checked } });
                                  if (res.ok && res.integrations) {
                                    setIntegrationsList(res.integrations);
                                    setSaveToast('Gmail context preference saved');
                                    setTimeout(() => setSaveToast(null), 2000);
                                  }
                                }}
                                className="w-4 h-4 accent-[#4285f4] rounded cursor-pointer"
                              />
                            </div>
                          </div>

                          <div className="pt-3 border-t border-[#26262a] space-y-2.5">
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Live Inbox Check</div>
                            <div className="flex gap-2">
                              <input
                                type="text"
                                value={emailQuery}
                                onChange={(e) => setEmailQuery(e.target.value)}
                                placeholder="Filter subjects or senders (optional)..."
                                className="flex-1 px-3 py-2 rounded-xl bg-[#0c0c0e] border border-[#26262a] text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-[#4285f4]"
                              />
                              <button
                                type="button"
                                disabled={isEmailBusy}
                                onClick={async () => {
                                  setIsEmailBusy(true);
                                  const qRes = await queryIntegrationPlugin('gmail', emailQuery.trim());
                                  setIsEmailBusy(false);
                                  setEmailResults(qRes.items || []);
                                  setEmailStatusMsg(qRes.message || null);
                                  if (!qRes.ok && qRes.message) setActionError(qRes.message);
                                }}
                                className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-[#1c1c20] hover:bg-[#26262c] border border-[#32323a] text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                              >
                                {isEmailBusy ? 'Loading...' : 'Check Inbox'}
                              </button>
                            </div>
                            {emailStatusMsg && <div className="text-[11px] text-zinc-400">{emailStatusMsg}</div>}
                            {emailResults.length > 0 && (
                              <div className="bg-[#0c0c0e] border border-[#26262a] rounded-xl divide-y divide-[#26262a] max-h-56 overflow-y-auto custom-scrollbar">
                                {emailResults.map((item, idx) => (
                                  <div key={`mail-${idx}`} className="px-3 py-2.5 text-xs">
                                    <div className="font-semibold text-white truncate">{item.title}</div>
                                    {item.subtitle && <div className="text-[11px] text-zinc-400 truncate mt-0.5">{item.subtitle}</div>}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* CALENDAR (GOOGLE CALENDAR) SUB-PAGE */}
              {activePage === 'calendar' && (() => {
                const calInt = integrationsList.find((i) => i.id === 'google_calendar');
                return (
                  <div className="space-y-4">
                    <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-5 space-y-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <InfraIcon name="calendar" size="md" />
                          <div className="min-w-0">
                            <div className="text-sm font-bold text-white flex items-center gap-2">
                              <span>Google Calendar</span>
                              <span
                                className={cn(
                                  'px-2 py-0.5 rounded-full text-[10px] font-semibold border',
                                  calInt?.connected
                                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                    : 'bg-zinc-800 text-zinc-400 border-[#26262a]'
                                )}
                              >
                                {calInt?.connected ? 'Connected' : 'Not Connected'}
                              </span>
                            </div>
                            <p className="text-xs text-zinc-400 truncate">
                              {calInt?.connected
                                ? `Synced with ${calInt.accountEmail || calInt.accountLabel || 'Google Calendar'}`
                                : 'Authorize Google Calendar to inspect upcoming events inside INFRA.'}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {calInt?.connected ? (
                            <button
                              type="button"
                              disabled={isCalendarBusy}
                              onClick={async () => {
                                setIsCalendarBusy(true);
                                const res = await disconnectIntegrationPlugin('google_calendar');
                                setIsCalendarBusy(false);
                                if (res.ok && res.integrations) {
                                  setIntegrationsList(res.integrations);
                                  setCalendarResults([]);
                                  setSaveToast('Google Calendar disconnected');
                                  setTimeout(() => setSaveToast(null), 2500);
                                } else {
                                  setActionError(res.error || 'Failed to disconnect Calendar.');
                                }
                              }}
                              className="min-h-[36px] px-3 py-1.5 rounded-xl bg-red-600/20 hover:bg-red-600 text-red-300 hover:text-white border border-red-500/30 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                            >
                              Disconnect
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={isCalendarBusy}
                              onClick={async () => {
                                setIsCalendarBusy(true);
                                const res = await connectGoogleWorkspacePlugin('google_calendar');
                                setIsCalendarBusy(false);
                                if (res.ok) {
                                  if (res.integrations) setIntegrationsList(res.integrations);
                                  else await loadIntegrationsState(true);
                                  setSaveToast(`Connected Calendar (${res.accountLabel || 'Google'})`);
                                  setTimeout(() => setSaveToast(null), 2500);
                                } else {
                                  setActionError(res.message || 'Google Calendar connection failed.');
                                }
                              }}
                              className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-[#4285f4] hover:bg-[#3b78e7] text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                            >
                              {isCalendarBusy ? 'Connecting...' : 'Connect Calendar'}
                            </button>
                          )}
                        </div>
                      </div>

                      {calInt?.connected && (
                        <>
                          <div className="pt-3 border-t border-[#26262a] space-y-3">
                            <div className="flex items-center justify-between">
                              <div>
                                <div className="text-xs font-semibold text-white">Enable Calendar Tool</div>
                                <div className="text-[11px] text-zinc-400">Allow assistant access to view connected events</div>
                              </div>
                              <input
                                type="checkbox"
                                checked={Boolean(calInt.enabled)}
                                onChange={async (e) => {
                                  const res = await updateIntegrationPluginSettings('google_calendar', { enabled: e.target.checked });
                                  if (res.ok && res.integrations) {
                                    setIntegrationsList(res.integrations);
                                    setSaveToast('Calendar status saved');
                                    setTimeout(() => setSaveToast(null), 2000);
                                  }
                                }}
                                className="w-4 h-4 accent-[#4285f4] rounded cursor-pointer"
                              />
                            </div>
                            <div className="flex items-center justify-between">
                              <div>
                                <div className="text-xs font-semibold text-white">Read-Only Mode</div>
                                <div className="text-[11px] text-zinc-400">Restrict calendar lookups to read-only schedule reading</div>
                              </div>
                              <input
                                type="checkbox"
                                checked={Boolean(calInt.settings?.readOnly)}
                                onChange={async (e) => {
                                  const res = await updateIntegrationPluginSettings('google_calendar', { settings: { readOnly: e.target.checked } });
                                  if (res.ok && res.integrations) {
                                    setIntegrationsList(res.integrations);
                                    setSaveToast('Calendar permission updated');
                                    setTimeout(() => setSaveToast(null), 2000);
                                  }
                                }}
                                className="w-4 h-4 accent-[#4285f4] rounded cursor-pointer"
                              />
                            </div>
                          </div>

                          <div className="pt-3 border-t border-[#26262a] space-y-2.5">
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Upcoming Events</div>
                            <div className="flex gap-2">
                              <input
                                type="text"
                                value={calendarQuery}
                                onChange={(e) => setCalendarQuery(e.target.value)}
                                placeholder="Search events (optional)..."
                                className="flex-1 px-3 py-2 rounded-xl bg-[#0c0c0e] border border-[#26262a] text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-[#4285f4]"
                              />
                              <button
                                type="button"
                                disabled={isCalendarBusy}
                                onClick={async () => {
                                  setIsCalendarBusy(true);
                                  const qRes = await queryIntegrationPlugin('google_calendar', calendarQuery.trim());
                                  setIsCalendarBusy(false);
                                  setCalendarResults(qRes.items || []);
                                  setCalendarStatusMsg(qRes.message || null);
                                  if (!qRes.ok && qRes.message) setActionError(qRes.message);
                                }}
                                className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-[#1c1c20] hover:bg-[#26262c] border border-[#32323a] text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                              >
                                {isCalendarBusy ? 'Loading...' : 'Refresh Events'}
                              </button>
                            </div>
                            {calendarStatusMsg && <div className="text-[11px] text-zinc-400">{calendarStatusMsg}</div>}
                            {calendarResults.length > 0 && (
                              <div className="bg-[#0c0c0e] border border-[#26262a] rounded-xl divide-y divide-[#26262a] max-h-56 overflow-y-auto custom-scrollbar">
                                {calendarResults.map((ev, idx) => (
                                  <div key={`cal-${idx}`} className="px-3 py-2.5 text-xs">
                                    <div className="font-semibold text-white truncate">{ev.title}</div>
                                    {ev.subtitle && <div className="text-[11px] text-zinc-400 truncate mt-0.5">{ev.subtitle}</div>}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* CONTACTS SUB-PAGE (GENUINELY UNIMPLEMENTED -> COMING SOON) */}
              {activePage === 'contacts' && (
                <div className="space-y-4">
                  <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-6 space-y-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3.5">
                        <InfraIcon name="contacts" size="md" />
                        <div>
                          <div className="text-sm font-bold text-white flex items-center gap-2">
                            <span>Contacts Directory Sync</span>
                            <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-[10px] font-bold text-amber-300">
                              Coming Soon
                            </span>
                          </div>
                          <p className="text-xs text-zinc-400 mt-1">
                            Read-only Google Contacts and device address book lookup are pending permission scope approval and are not yet active in INFRA.
                          </p>
                        </div>
                      </div>
                    </div>
                    <div className="p-3.5 rounded-xl bg-[#0c0c0e] border border-[#26262a] text-[11px] text-zinc-400 leading-relaxed">
                      INFRA does not fabricate contact records or store address books locally without verified OAuth scopes. You will be able to authorize Contacts here once the People API scope is enabled.
                    </div>
                  </div>
                </div>
              )}

              {/* WALLET (500-TOKEN ECONOMY & ITEMIZED LEDGER) SUB-PAGE */}
              {activePage === 'wallet' && (() => {
                const remainingTokens = usageSummary?.creditsRemaining ?? userCredits;
                const allocatedTokens = usageSummary?.refillAmount ?? usageSummary?.creditsAllocated ?? 500;
                const cooldownMinutes = Math.max(1, Math.round((usageSummary?.refillCooldownMs || 900000) / 60000));
                const fillPct = Math.min(100, Math.max(0, Math.round((remainingTokens / Math.max(1, allocatedTokens)) * 100)));
                return (
                  <div className="space-y-5">
                    <div className="p-5 bg-gradient-to-br from-[#1c1c20] via-[#141416] to-[#0c0c0e] border border-[#2e2e36] rounded-2xl space-y-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3.5">
                          <InfraIcon name="wallet" size="md" />
                          <div>
                            <div className="text-[11px] font-bold uppercase tracking-wider text-amber-300">
                              Server-Authoritative Token Wallet
                            </div>
                            <div className="text-2xl sm:text-3xl font-extrabold text-white mt-0.5 font-mono">
                              {remainingTokens}
                              <span className="text-sm font-normal text-zinc-400 ml-1.5">
                                / {allocatedTokens} tokens
                              </span>
                            </div>
                          </div>
                        </div>

                        {onOpenTopUp && (
                          <button
                            onClick={onOpenTopUp}
                            className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-black font-bold text-xs transition-all cursor-pointer shrink-0"
                          >
                            Top Up Tokens
                          </button>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        <div className="w-full bg-white/10 rounded-full h-2.5 overflow-hidden">
                          <div
                            className="bg-gradient-to-r from-amber-400 via-orange-400 to-emerald-400 h-full rounded-full transition-all duration-500"
                            style={{ width: `${Math.max(remainingTokens > 0 ? 4 : 0, fillPct)}%` }}
                          />
                        </div>
                        <div className="flex flex-wrap justify-between text-[11px] text-zinc-400 font-mono gap-2">
                          <span>Auto-Refill Interval: {cooldownMinutes} min</span>
                          <span>Total Spent: {usageSummary?.totalCreditsSpent ?? 0} tokens</span>
                        </div>
                      </div>

                      <div className="pt-2.5 border-t border-white/10 flex items-center justify-between text-xs">
                        <div className="flex items-center gap-2 text-zinc-300">
                          <Clock size={14} className="text-blue-400" />
                          <span>
                            {remainingTokens < allocatedTokens
                              ? `Automatic refill to ${allocatedTokens} tokens in:`
                              : `Wallet at full ${allocatedTokens}-token capacity`}
                          </span>
                        </div>
                        <span className="font-mono font-bold text-blue-300 text-xs sm:text-sm px-2.5 py-1 rounded-lg bg-blue-500/10 border border-blue-500/20">
                          {refillCountdown}
                        </span>
                      </div>
                    </div>

                    {/* Tool & Inference Deduction Schedule */}
                    <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-4 space-y-2.5">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                        Transparent Usage &amp; Tool Cost Schedule
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                        {[
                          { label: 'Deep Research (@research)', cost: '+4 tokens' },
                          { label: 'Web Search Grounding', cost: '+2 tokens' },
                          { label: 'GitHub (@github)', cost: '+2 tokens' },
                          { label: 'YouTube Research', cost: '+2 tokens' },
                          { label: 'Vision Analysis', cost: '+2 tokens' },
                          { label: 'URL Reader / Library', cost: '+1 token' },
                        ].map((item) => (
                          <div key={item.label} className="p-2.5 rounded-xl bg-[#0c0c0e] border border-[#26262a]">
                            <div className="text-[11px] text-zinc-400 truncate">{item.label}</div>
                            <div className="font-mono font-bold text-white mt-0.5">{item.cost}</div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Itemized Deduction Ledger */}
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between px-1">
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                          Recent Itemized Deductions ({ledgerEntries.length})
                        </span>
                      </div>
                      {ledgerEntries.length === 0 ? (
                        <div className="p-6 text-center text-xs text-zinc-500 bg-[#141416] border border-[#26262a] rounded-2xl">
                          No token deductions recorded yet in this session.
                        </div>
                      ) : (
                        <div className="bg-[#141416] border border-[#26262a] rounded-2xl divide-y divide-[#26262a] overflow-hidden max-h-72 overflow-y-auto custom-scrollbar">
                          {ledgerEntries.slice(0, 20).map((entry) => (
                            <div key={entry.id} className="px-4 py-3 flex items-center justify-between gap-3 text-xs">
                              <div className="min-w-0">
                                <div className="font-semibold text-white truncate">
                                  INFRA {entry.modelTier?.toUpperCase?.() || 'ATOM'} · {entry.modelId}
                                </div>
                                <div className="text-[11px] text-zinc-400 font-mono truncate mt-0.5">
                                  In: {entry.inputTokenCost ?? 0} · Out: {entry.outputTokenCost ?? 0} · Tools: {entry.toolCost ?? 0}
                                  {Array.isArray(entry.toolsUsed) && entry.toolsUsed.length > 0 ? ` (${entry.toolsUsed.join(', ')})` : ''}
                                </div>
                              </div>
                              <div className="text-right shrink-0">
                                <div className="font-mono font-bold text-amber-300">
                                  -{entry.creditsCharged ?? 0} tokens
                                </div>
                                <div className="text-[10px] text-zinc-500 font-mono">
                                  {new Date(entry.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* PASSWORDS SUB-PAGE (GENUINELY UNIMPLEMENTED -> COMING SOON) */}
              {activePage === 'passwords' && (
                <div className="space-y-4">
                  <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-6 space-y-4">
                    <div className="flex items-start gap-3.5">
                      <InfraIcon name="passwords" size="md" />
                      <div>
                        <div className="text-sm font-bold text-white flex items-center gap-2">
                          <span>Passwords &amp; Secrets Vault</span>
                          <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-[10px] font-bold text-amber-300">
                            Coming Soon
                          </span>
                        </div>
                        <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                          End-to-end encrypted cross-device credential management is coming soon. Your INFRA account login and email reset controls live in Security &amp; Login.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActivePage('security')}
                      className="min-h-[38px] px-4 py-2 rounded-xl bg-[#1c1c20] hover:bg-[#26262c] border border-[#32323a] text-xs font-semibold text-white transition-colors cursor-pointer"
                    >
                      Open Security &amp; Login
                    </button>
                  </div>
                </div>
              )}

              {/* LOCATION SUB-PAGE (REAL GEOLOCATION + PERSISTENT SETTINGS) */}
              {activePage === 'location' && (
                <div className="space-y-4">
                  <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-5 space-y-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3.5">
                        <InfraIcon name="location" size="md" />
                        <div>
                          <div className="text-sm font-bold text-white flex items-center gap-2">
                            <span>Location &amp; Local Context</span>
                            <span
                              className={cn(
                                'px-2 py-0.5 rounded-full text-[10px] font-semibold border capitalize',
                                settings.location?.permissionStatus === 'granted'
                                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                  : settings.location?.permissionStatus === 'denied'
                                    ? 'bg-red-500/15 text-red-300 border-red-500/30'
                                    : 'bg-zinc-800 text-zinc-300 border-[#26262a]'
                              )}
                            >
                              {settings.location?.permissionStatus || 'prompt'}
                            </span>
                          </div>
                          <p className="text-xs text-zinc-400 mt-0.5">
                            Allow INFRA to use your city and timezone when answering local weather, places, or time queries.
                          </p>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={isDetectingLocation}
                        onClick={() => {
                          if (typeof navigator === 'undefined' || !navigator.geolocation) {
                            setLocationError('Browser geolocation is unavailable on this device.');
                            void handleUpdate('location', { permissionStatus: 'unsupported' });
                            return;
                          }
                          setLocationError(null);
                          setIsDetectingLocation(true);
                          navigator.geolocation.getCurrentPosition(
                            async (pos) => {
                              const lat = Number(pos.coords.latitude.toFixed(4));
                              const lon = Number(pos.coords.longitude.toFixed(4));
                              const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
                              let city = locationCityDraft;
                              let region = locationRegionDraft;
                              let country = locationCountryDraft;
                              try {
                                const geoRes = await fetch(
                                  `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}`
                                );
                                if (geoRes.ok) {
                                  const geo = await geoRes.json();
                                  const addr = geo?.address || {};
                                  city = addr.city || addr.town || addr.village || addr.county || city;
                                  region = addr.state || region;
                                  country = addr.country || country;
                                }
                              } catch {
                                // Keep coordinates + timezone cleanly even if reverse geocode network fails
                              }
                              setLocationCityDraft(city || '');
                              setLocationRegionDraft(region || '');
                              setLocationCountryDraft(country || '');
                              setIsDetectingLocation(false);
                              await handleUpdate(
                                'location',
                                {
                                  enabled: true,
                                  shareWithAssistant: true,
                                  city: city || '',
                                  region: region || '',
                                  country: country || '',
                                  latitude: lat,
                                  longitude: lon,
                                  timezone: tz,
                                  permissionStatus: 'granted',
                                  updatedAt: new Date().toISOString(),
                                },
                                'Current location detected & saved'
                              );
                            },
                            (err) => {
                              setIsDetectingLocation(false);
                              const denied = err.code === 1;
                              setLocationError(err.message || 'Could not retrieve current device location.');
                              void handleUpdate('location', {
                                permissionStatus: denied ? 'denied' : 'prompt',
                              });
                            },
                            { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 }
                          );
                        }}
                        className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-[#4285f4] hover:bg-[#3b78e7] text-white text-xs font-bold transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                      >
                        {isDetectingLocation ? 'Detecting...' : 'Use Current Location'}
                      </button>
                    </div>

                    {locationError && (
                      <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-300">
                        {locationError}
                      </div>
                    )}

                    <div className="flex items-center justify-between pt-3 border-t border-[#26262a]">
                      <div>
                        <div className="text-xs font-semibold text-white">Share Location with INFRA</div>
                        <div className="text-[11px] text-zinc-400">Include your saved city/region in assistant context</div>
                      </div>
                      <input
                        type="checkbox"
                        checked={Boolean(settings.location?.shareWithAssistant)}
                        onChange={(e) =>
                          handleUpdate(
                            'location',
                            { shareWithAssistant: e.target.checked, enabled: e.target.checked || Boolean(settings.location?.enabled) },
                            'Location sharing updated'
                          )
                        }
                        className="w-4 h-4 accent-[#4285f4] rounded cursor-pointer"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-[#26262a]">
                      <input
                        type="text"
                        value={locationCityDraft}
                        onChange={(e) => setLocationCityDraft(e.target.value)}
                        placeholder="City"
                        className="px-3 py-2 rounded-xl bg-[#0c0c0e] border border-[#26262a] text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-[#4285f4]"
                      />
                      <input
                        type="text"
                        value={locationRegionDraft}
                        onChange={(e) => setLocationRegionDraft(e.target.value)}
                        placeholder="Region / State"
                        className="px-3 py-2 rounded-xl bg-[#0c0c0e] border border-[#26262a] text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-[#4285f4]"
                      />
                      <input
                        type="text"
                        value={locationCountryDraft}
                        onChange={(e) => setLocationCountryDraft(e.target.value)}
                        placeholder="Country"
                        className="px-3 py-2 rounded-xl bg-[#0c0c0e] border border-[#26262a] text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-[#4285f4]"
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-[11px] font-mono text-zinc-400">
                        {typeof settings.location?.latitude === 'number' && typeof settings.location?.longitude === 'number'
                          ? `Coords: ${settings.location.latitude}, ${settings.location.longitude}${settings.location.timezone ? ` · ${settings.location.timezone}` : ''}`
                          : settings.location?.timezone
                            ? `Timezone: ${settings.location.timezone}`
                            : 'No coordinates saved'}
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setLocationCityDraft('');
                            setLocationRegionDraft('');
                            setLocationCountryDraft('');
                            void handleUpdate(
                              'location',
                              {
                                enabled: false,
                                shareWithAssistant: false,
                                city: '',
                                region: '',
                                country: '',
                                latitude: undefined,
                                longitude: undefined,
                                updatedAt: new Date().toISOString(),
                              },
                              'Saved location cleared'
                            );
                          }}
                          className="min-h-[36px] px-3 py-1.5 rounded-xl bg-[#0c0c0e] hover:bg-[#1c1c20] border border-[#26262a] text-xs font-semibold text-zinc-300 cursor-pointer"
                        >
                          Clear
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdate(
                              'location',
                              {
                                enabled: true,
                                city: locationCityDraft.trim(),
                                region: locationRegionDraft.trim(),
                                country: locationCountryDraft.trim(),
                                timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || settings.location?.timezone || '',
                                updatedAt: new Date().toISOString(),
                              },
                              'Location details saved'
                            )
                          }
                          className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-[#4285f4] hover:bg-[#3b78e7] text-xs font-bold text-white cursor-pointer"
                        >
                          Save Location
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* USAGE AND LIMITS SUB-PAGE */}
              {activePage === 'usage' && (
                <div className="space-y-5">
                  {/* Account Quota & Refill Countdown Card */}
                  <div className="p-5 bg-gradient-to-br from-[#1c1c20] via-[#151518] to-[#111113] border border-[#3e3e44] rounded-2xl space-y-4 shadow-xl">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="text-[11px] font-bold uppercase tracking-wider text-amber-400 flex items-center gap-1.5">
                          <Zap size={13} className="fill-amber-400" />
                          <span>User Token &amp; Daily Quota</span>
                        </div>
                        <div className="text-2xl sm:text-3xl font-extrabold text-white mt-1 font-mono">
                          {usageSummary ? usageSummary.creditsRemaining : userCredits}
                          <span className="text-sm font-normal text-white/50 ml-1.5">
                            / {usageSummary ? usageSummary.creditsAllocated : Math.max(500, userCredits)} tokens
                          </span>
                        </div>
                      </div>

                      {/* Top Up / Credit Balance CTA */}
                      {onOpenTopUp && (
                        <button
                          onClick={onOpenTopUp}
                          className="px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-black font-bold text-xs transition-all shadow-md flex items-center gap-1.5 cursor-pointer"
                        >
                          <Zap size={13} className="fill-black" />
                          <span>Top Up Tokens</span>
                        </button>
                      )}
                    </div>

                    {/* Visual Progress Bar */}
                    <div className="space-y-1.5">
                      <div className="w-full bg-white/10 rounded-full h-2.5 overflow-hidden">
                        <div 
                          className="bg-gradient-to-r from-blue-500 via-purple-500 to-amber-400 h-full rounded-full transition-all duration-500"
                          style={{
                            width: `${Math.min(100, Math.max(5, ((usageSummary?.dailyQuotaRemaining ?? 100) / Math.max(1, usageSummary?.dailyQuotaLimit ?? 100)) * 100))}%`
                          }}
                        />
                      </div>
                      <div className="flex justify-between text-[11px] text-white/50 font-mono">
                        <span>Daily Used: {usageSummary ? usageSummary.dailyQuotaUsed : 0}</span>
                        <span>Daily Allowance: {usageSummary ? usageSummary.dailyQuotaLimit : 250}</span>
                      </div>
                    </div>

                    {/* User Quota / AI Token Refill Countdown Clock */}
                    <div className="pt-2 border-t border-white/10 flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2 text-white/70">
                        <Clock size={14} className="text-blue-400" />
                        <span>
                          AI Token Auto-Refill ({Math.max(1, Math.round((usageSummary?.refillCooldownMs || 900000) / 60000))} min interval):
                        </span>
                      </div>
                      <span className="font-mono font-bold text-blue-300 text-xs sm:text-sm px-2.5 py-1 rounded-lg bg-blue-500/10 border border-blue-500/20">
                        {refillCountdown}
                      </span>
                    </div>
                  </div>

                  {/* Per-Conversation Activity Breakdown Table */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between text-xs font-bold text-white uppercase tracking-wider">
                      <span>Conversation Activity</span>
                      <span className="text-[11px] font-normal text-white/50">Unrestricted context</span>
                    </div>

                    <div className="bg-[#1c1c20] border border-[#3e3e44] rounded-2xl overflow-hidden divide-y divide-white/5">
                      {sessions.length === 0 ? (
                        <div className="p-4 text-xs text-white/40 text-center">No active conversations recorded yet.</div>
                      ) : (
                        sessions.slice(0, 10).map((sess) => {
                          const turns = usageSummary?.conversationUsage?.[sess.id] || 0;
                          return (
                            <div key={sess.id} className="p-3.5 flex items-center justify-between gap-3 text-xs">
                              <div className="min-w-0">
                                <div className="font-semibold text-white truncate max-w-[200px] sm:max-w-xs">
                                  {sess.title || 'Conversation'}
                                </div>
                                <div className="text-[11px] text-white/40 font-mono">
                                  {turns} turns recorded
                                </div>
                              </div>

                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold font-mono shrink-0 bg-green-500/20 border border-green-500/30 text-green-300">
                                Active
                              </span>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>

                  {/* General Stats Grid (Live Server-Recorded Ledger Metrics) */}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="p-3.5 bg-[#1c1c20] border border-[#3e3e44] rounded-2xl">
                      <div className="text-[10px] font-bold text-[#A0A0A0] uppercase">Total AI Requests</div>
                      <div className="text-xl font-bold text-white mt-1 font-mono">
                        {usageSummary?.totalRequests ?? 0}
                      </div>
                      <div className="text-[10px] text-white/40 mt-1 font-mono">
                        Today: {usageSummary?.dailyRequestsUsed ?? 0} / {usageSummary?.dailyRequestLimit ?? 250}
                      </div>
                    </div>
                    <div className="p-3.5 bg-[#1c1c20] border border-[#3e3e44] rounded-2xl">
                      <div className="text-[10px] font-bold text-[#A0A0A0] uppercase">Daily Token Usage</div>
                      <div className="text-xl font-bold text-[#4285f4] mt-1 font-mono">
                        {(usageSummary?.dailyTokensUsed ?? 0).toLocaleString()}
                      </div>
                      <div className="text-[10px] text-white/40 mt-1 font-mono">
                        Limit: {(usageSummary?.dailyTokenLimit ?? 250000).toLocaleString()}
                      </div>
                    </div>
                    <div className="p-3.5 bg-[#1c1c20] border border-[#3e3e44] rounded-2xl">
                      <div className="text-[10px] font-bold text-[#A0A0A0] uppercase">Monthly Token Usage</div>
                      <div className="text-xl font-bold text-white mt-1 font-mono">
                        {(usageSummary?.monthlyTokensUsed ?? 0).toLocaleString()}
                      </div>
                      <div className="text-[10px] text-white/40 mt-1 font-mono">
                        In: {(usageSummary?.totalInputTokens ?? 0).toLocaleString()} · Out: {(usageSummary?.totalOutputTokens ?? 0).toLocaleString()}
                      </div>
                    </div>
                    <div className="p-3.5 bg-[#1c1c20] border border-[#3e3e44] rounded-2xl">
                      <div className="text-[10px] font-bold text-[#A0A0A0] uppercase">Vision & Tool Calls</div>
                      <div className="text-xl font-bold text-white mt-1 font-mono">
                        {usageSummary?.visionRequestsUsed ?? 0} / {usageSummary?.toolCallsUsed ?? 0}
                      </div>
                      <div className="text-[10px] text-white/40 mt-1 font-mono">
                        Vision limit: {usageSummary?.visionDailyLimit ?? 40} · Docs: {libraryDocs.length}
                      </div>
                    </div>
                  </div>

                  {usageSummary?.lastModel && (
                    <div className="p-3.5 bg-[#1c1c20] border border-[#3e3e44] rounded-2xl flex items-center justify-between text-[11px] font-mono text-white/70">
                      <span>Last Run: INFRA · {usageSummary.lastModel}</span>
                      <span>{usageSummary.lastLatencyMs ? `${usageSummary.lastLatencyMs}ms` : '--'}</span>
                    </div>
                  )}

                  <div className="p-3.5 bg-black/40 border border-[#3e3e44] rounded-2xl text-[11px] text-[#A0A0A0] leading-relaxed">
                    Usage counters above reflect real server-verified tokens returned by INFRA AI inference along with enforced daily allowances and automatic credit refills.
                  </div>
                </div>
              )}

              {/* NOTIFICATIONS SUB-PAGE */}
              {activePage === 'notifications' && (
                <div className="space-y-4">
                  <div className="bg-[#2C2C2C] border border-[#414141] rounded-2xl p-5 space-y-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="text-xs font-bold text-white">Browser Notifications</div>
                        <div className="text-[11px] text-[#A0A0A0]">Request permission for background completion alerts</div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button 
                          onClick={handleRequestNotification}
                          className="px-3 py-1.5 bg-[#4285f4] hover:bg-[#3b78e7] text-white text-xs font-bold rounded-xl transition-colors cursor-pointer min-h-[36px]"
                        >
                          Request Permission
                        </button>
                        <button 
                          onClick={handleSendTestNotification}
                          className="px-3 py-1.5 bg-[#1F1F24] hover:bg-[#282830] text-gray-300 hover:text-white border border-[#444444] text-xs font-bold rounded-xl transition-colors cursor-pointer min-h-[36px]"
                        >
                          Send Test
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-[#414141]">
                      <div>
                        <div className="text-xs font-bold text-white">Chat Completed Alerts</div>
                        <div className="text-[11px] text-[#A0A0A0]">Notify when a long response finishes streaming</div>
                      </div>
                      <input 
                        type="checkbox" 
                        checked={settings.notifications.chatDone} 
                        onChange={(e) => handleUpdate('notifications', { chatDone: e.target.checked }, "Notification updated")}
                        className="w-4 h-4 accent-[#4285f4] rounded cursor-pointer"
                      />
                    </div>

                    <div className="flex items-center justify-between pt-2">
                      <div>
                        <div className="text-xs font-bold text-white">Security Alerts</div>
                        <div className="text-[11px] text-[#A0A0A0]">Receive critical alerts regarding your account</div>
                      </div>
                      <input 
                        type="checkbox" 
                        checked={settings.notifications.securityAlerts} 
                        onChange={(e) => handleUpdate('notifications', { securityAlerts: e.target.checked }, "Notification updated")}
                        className="w-4 h-4 accent-[#4285f4] rounded cursor-pointer"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* VOICE SUB-PAGE */}
              {activePage === 'voice' && (
                <div className="space-y-4">
                  <div className="bg-[#2C2C2C] border border-[#414141] rounded-2xl p-5 space-y-4">
                    <div className="space-y-1.5">
                      <label className="text-[11px] font-bold text-[#A0A0A0] uppercase">Speech Synthesis Voice</label>
                      <select 
                        value={settings.voice.voiceName}
                        onChange={(e) => handleUpdate('voice', { voiceName: e.target.value }, "Voice updated")}
                        className="w-full px-3 py-2 bg-[#1A1A1A] border border-[#414141] rounded-xl text-xs text-white focus:outline-none"
                      >
                        <option value="Nova">Nova (Energetic & Natural)</option>
                        <option value="Alloy">Alloy (Warm & Balanced)</option>
                        <option value="Echo">Echo (Deep & Grounded)</option>
                        <option value="Fable">Fable (Expressive & Engaging)</option>
                        <option value="Onyx">Onyx (Authoritative & Crisp)</option>
                        <option value="Shimmer">Shimmer (Clear & Friendly)</option>
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex justify-between text-xs">
                        <label className="text-[11px] font-bold text-[#A0A0A0] uppercase">Speech Rate</label>
                        <span className="font-mono text-white font-bold">{settings.voice.speechRate}x</span>
                      </div>
                      <input 
                        type="range" 
                        min="0.8" 
                        max="1.5" 
                        step="0.1" 
                        value={settings.voice.speechRate}
                        onChange={(e) => handleUpdate('voice', { speechRate: parseFloat(e.target.value) })}
                        className="w-full accent-[#4285f4] cursor-pointer"
                      />
                    </div>

                    <div className="pt-2 flex gap-3">
                      <button 
                        onClick={() => handleTestVoice(settings.voice.voiceName, settings.voice.speechRate)}
                        className="flex-1 py-2.5 bg-[#1A1A1A] hover:bg-[#383838] border border-[#414141] text-xs font-bold text-white rounded-xl transition-colors flex items-center justify-center gap-2"
                      >
                        <Volume2 size={16} />
                        <span>Preview Voice Audio</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* SAFETY GUARDRAILS SUB-PAGE */}
              {activePage === 'safety' && (
                <div className="space-y-4">
                  {/* Guardrail Toggles */}
                  <div className="bg-[#2C2C2C] border border-[#414141] rounded-2xl p-5 space-y-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="text-xs font-bold text-white">Safe Search Grounding</div>
                        <div className="text-[11px] text-[#A0A0A0]">Filter explicit and unverified external web domains</div>
                      </div>
                      <input 
                        type="checkbox" 
                        checked={settings.safety.safeSearch} 
                        onChange={(e) => handleUpdate('safety', { safeSearch: e.target.checked }, "Safety settings saved")}
                        className="w-4 h-4 accent-[#4285f4] rounded cursor-pointer"
                      />
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-[#414141]">
                      <div>
                        <div className="text-xs font-bold text-white">Prompt Injection Shield</div>
                        <div className="text-[11px] text-[#A0A0A0]">Block jailbreak attempts and untrusted script tags</div>
                      </div>
                      <input 
                        type="checkbox" 
                        checked={settings.safety.promptInjectionShield} 
                        onChange={(e) => handleUpdate('safety', { promptInjectionShield: e.target.checked }, "Safety settings saved")}
                        className="w-4 h-4 accent-[#4285f4] rounded cursor-pointer"
                      />
                    </div>
                  </div>

                  {/* Minimized Safety Audit Events */}
                  <div className="bg-[#2C2C2C] border border-[#414141] rounded-2xl p-5 space-y-3">
                    <div className="text-xs font-bold text-white">Recent Safety Audit Events ({safetyEvents.length})</div>
                    {safetyEvents.length === 0 ? (
                      <div className="text-[11px] text-[#A0A0A0]">No safety escalations or blocks recorded.</div>
                    ) : (
                      <div className="space-y-1.5 max-h-40 overflow-y-auto custom-scrollbar">
                        {safetyEvents.slice(0, 10).map((ev) => (
                          <div key={ev.id} className="p-2.5 rounded-xl bg-[#1A1A1A] border border-[#414141] text-[11px] flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <span className="font-mono text-amber-300 uppercase mr-2">{ev.category}</span>
                              <span className="text-[#d4d4d8]">{ev.summary}</span>
                            </div>
                            <span className="text-[10px] text-[#A0A0A0] font-mono shrink-0">
                              {new Date(ev.timestamp).toLocaleDateString()}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* SECURITY & LOGIN SUB-PAGE */}
              {activePage === 'security' && (
                <div className="space-y-4">
                  <div className="bg-[#2C2C2C] border border-[#414141] rounded-2xl p-5 space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div>
                        <div className="text-xs font-bold text-white flex items-center gap-2">
                          <span>Email Address</span>
                          <span className={cn(
                            'px-2 py-0.5 rounded-full text-[10px] font-semibold',
                            auth.currentUser?.emailVerified
                              ? 'bg-emerald-500/15 text-emerald-400'
                              : 'bg-amber-500/15 text-amber-300'
                          )}>
                            {auth.currentUser?.emailVerified ? 'Verified' : 'Verification Pending'}
                          </span>
                        </div>
                        <div className="text-[11px] text-[#A0A0A0] mt-0.5">{user?.email || profileData.email || 'Not set'}</div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {!auth.currentUser?.emailVerified && (
                          <button 
                            type="button"
                            onClick={handleSendVerification}
                            className="min-h-[36px] px-3 py-1.5 bg-[#1A1A1A] hover:bg-[#383838] border border-[#414141] text-xs font-bold text-white rounded-xl transition-colors cursor-pointer"
                          >
                            Verify Email
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await auth.currentUser?.reload();
                              setSaveToast(
                                auth.currentUser?.emailVerified
                                  ? 'Email verification confirmed.'
                                  : 'Verification still pending.'
                              );
                              setTimeout(() => setSaveToast(null), 2500);
                            } catch (err: any) {
                              setActionError(err?.message || 'Failed to refresh verification status.');
                            }
                          }}
                          className="min-h-[36px] px-3 py-1.5 bg-[#1A1A1A] hover:bg-[#383838] border border-[#414141] text-xs font-semibold text-zinc-200 rounded-xl transition-colors cursor-pointer"
                        >
                          Refresh Status
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-[#414141]">
                      <div>
                        <div className="text-xs font-bold text-white">Account Password</div>
                        <div className="text-[11px] text-[#A0A0A0]">Send a secure password reset link to your email</div>
                      </div>
                      <button 
                        onClick={handleSendPasswordReset}
                        className="min-h-[36px] px-3 py-1.5 bg-[#4285f4] hover:bg-[#3b78e7] text-white text-xs font-bold rounded-xl transition-colors cursor-pointer"
                      >
                        Reset Password
                      </button>
                    </div>

                    <div className="pt-2 border-t border-[#414141]">
                      <div className="text-[10px] font-bold text-[#A0A0A0] uppercase mb-1">Session Information</div>
                      <div className="text-xs text-[#A0A0A0] font-mono">
                        Provider: {user?.providerData?.[0]?.providerId || 'firebase'}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* STORAGE SUB-PAGE */}
              {activePage === 'storage' && (
                <div className="space-y-4">
                  <div className="bg-[#2C2C2C] border border-[#414141] rounded-2xl p-5 space-y-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="text-xs font-bold text-white">Total Storage Consumed</div>
                        <div className="text-lg font-bold text-white mt-0.5">
                          {(realStorageBytes / (1024 * 1024)).toFixed(2)} MB / {(MALIK_CLOUD_QUOTA_BYTES / 1_000_000).toFixed(0)} MB
                        </div>
                      </div>
                      <button 
                        onClick={async () => {
                          await infCloudService.clearLocalCache();
                          await refreshCloudStorageView();
                          handleUpdate('usage', { storageUsedBytes: realStorageBytes }, "Storage usage refreshed");
                        }}
                        className="p-2 rounded-xl bg-[#1A1A1A] hover:bg-[#383838] border border-[#414141] text-[#A0A0A0] hover:text-white transition-colors"
                        title="Refresh Storage & Clear Temporary Cache"
                      >
                        <RefreshCw size={16} />
                      </button>
                    </div>

                    <div className="w-full h-2 bg-[#1A1A1A] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-[#4285f4]"
                        style={{ width: `${Math.min(100, Math.max(0.5, (realStorageBytes / MALIK_CLOUD_QUOTA_BYTES) * 100)).toFixed(1)}%` }}
                      />
                    </div>

                    <p className="text-[11px] text-[#A0A0A0] leading-relaxed">
                      Files and attachments uploaded in conversations are stored privately under your 350 MB Private Cloud quota. Deleting a file frees its cloud storage space immediately.
                    </p>

                    {cloudFilesList.length > 0 && (
                      <div className="pt-3 border-t border-[#414141] space-y-2 max-h-60 overflow-y-auto">
                        {cloudFilesList.map((cf) => (
                          <div key={cf.id} className="flex items-center justify-between gap-3 px-3 py-2 bg-[#1A1A1A] border border-[#414141] rounded-xl">
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-white truncate">{cf.name}</div>
                              <div className="text-[10px] text-[#A0A0A0] font-mono">
                                {(cf.size / (1024 * 1024) >= 1
                                  ? `${(cf.size / (1024 * 1024)).toFixed(2)} MB`
                                  : `${Math.max(1, Math.round(cf.size / 1024))} KB`)}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={deletingCloudFileId === cf.id}
                              onClick={async () => {
                                setDeletingCloudFileId(cf.id);
                                try {
                                  await infCloudService.deleteCloudFile(cf);
                                  await refreshCloudStorageView();
                                  setSaveToast(`Deleted "${cf.name}"`);
                                  setTimeout(() => setSaveToast(null), 2000);
                                } catch (err: any) {
                                  setActionError(err?.message || `Failed to delete "${cf.name}"`);
                                } finally {
                                  setDeletingCloudFileId(null);
                                }
                              }}
                              className="p-1.5 rounded-lg hover:bg-red-500/20 text-[#A0A0A0] hover:text-red-400 transition-colors disabled:opacity-40 shrink-0"
                              title={`Delete ${cf.name}`}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* PRIVACY CENTER SUB-PAGE */}
              {activePage === 'privacy' && (
                <div className="space-y-4">
                  <div className="bg-[#2C2C2C] border border-[#414141] rounded-2xl p-5 space-y-4">
                    <div>
                      <h3 className="text-xs font-bold text-white">Data Export</h3>
                      <p className="text-[11px] text-[#A0A0A0] mt-0.5">Download a complete JSON export of your profile, library records, safety audit summary, preferences, memories, and chat sessions.</p>
                      <button 
                        onClick={handleExportAllData}
                        className="mt-3 px-4 py-2 bg-[#1A1A1A] hover:bg-[#383838] border border-[#414141] text-xs font-bold text-white rounded-xl transition-colors flex items-center gap-2 cursor-pointer"
                      >
                        <Download size={15} />
                        <span>Export All Data (JSON)</span>
                      </button>
                    </div>

                    {onOpenLegal && (
                      <div className="pt-3 border-t border-[#414141] flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenLegal('privacy')}
                          className="min-h-[38px] px-3.5 py-2 rounded-xl bg-[#1A1A1A] hover:bg-[#383838] border border-[#414141] text-xs font-semibold text-white transition-colors cursor-pointer"
                        >
                          Read Privacy Policy
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenLegal('terms')}
                          className="min-h-[38px] px-3.5 py-2 rounded-xl bg-[#1A1A1A] hover:bg-[#383838] border border-[#414141] text-xs font-semibold text-white transition-colors cursor-pointer"
                        >
                          Read Terms &amp; Conditions
                        </button>
                      </div>
                    )}

                    <div className="pt-3 border-t border-[#414141]">
                      <h3 className="text-xs font-bold text-red-400">Account Deletion</h3>
                      <p className="text-[11px] text-[#A0A0A0] mt-0.5">Permanently erase your memories, library documents, exports, conversations, profile record, and authentication account.</p>
                      <button 
                        onClick={() => {
                          setConfirmModal({
                            title: 'Delete Account & All Data?',
                            description: 'This permanently erases your server-side records, library files, memories, conversations, and authentication account. This cannot be undone.',
                            confirmLabel: 'Delete Permanently',
                            onConfirm: async () => {
                              const currentUid = auth.currentUser?.uid || user?.uid;
                              try {
                                const idToken = await auth.currentUser?.getIdToken().catch(() => null);
                                const headers: Record<string, string> = {};
                                if (idToken) headers['Authorization'] = `Bearer ${idToken}`;
                                await fetch(getApiUrl('/api/privacy/account'), { method: 'DELETE', headers });
                              } catch {}
                              await onClearAllMemories?.();
                              await onClearAllSessions?.();
                              if (currentUid) {
                                await deleteDoc(doc(db, 'users', currentUid)).catch(() => {});
                              }
                              localStorage.clear();
                              if (auth.currentUser) {
                                try {
                                  await deleteUser(auth.currentUser);
                                } catch (delErr: any) {
                                  if (delErr?.code === 'auth/requires-recent-login') {
                                    setActionError('Your account data has been cleared. For security, please sign in once more and retry to finish removing your authentication login.');
                                  }
                                }
                              }
                              onClose();
                              onSignOut();
                            }
                          });
                        }}
                        className="mt-3 px-4 py-2 bg-red-600/20 hover:bg-red-600 border border-red-500/40 text-xs font-bold text-red-300 hover:text-white rounded-xl transition-colors cursor-pointer"
                      >
                        Delete Account Permanently
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* HISTORY SUB-PAGE */}
              {activePage === 'history' && (
                <div className="space-y-4">
                  <div className="bg-[#2C2C2C] border border-[#414141] rounded-2xl p-5 space-y-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="text-xs font-bold text-white">Stored Conversations</div>
                        <div className="text-[11px] text-[#A0A0A0]">{sessions.length} chats in your account</div>
                      </div>
                      {sessions.length > 0 && onClearAllSessions && (
                        <button 
                          onClick={() => {
                            setConfirmModal({
                              title: 'Clear All Chat History?',
                              description: 'All conversations and message threads in this workspace will be removed.',
                              confirmLabel: 'Clear History',
                              onConfirm: async () => {
                                await onClearAllSessions();
                                setSaveToast("Chat history cleared");
                                setTimeout(() => setSaveToast(null), 2500);
                              }
                            });
                          }}
                          className="px-3 py-1.5 bg-red-600/20 hover:bg-red-600 text-red-400 hover:text-white border border-red-500/30 text-xs font-bold rounded-xl transition-colors cursor-pointer"
                        >
                          Clear All History
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* ADS SUB-PAGE */}
              {activePage === 'ads' && (
                <div className="space-y-4">
                  <div className="bg-[#2C2C2C] border border-[#414141] rounded-2xl p-5 space-y-4">
                    <div className="flex items-center gap-3 text-[#34a853]">
                      <ShieldCheck size={24} />
                      <h3 className="text-xs font-bold text-white">100% Ad-Free Guarantee</h3>
                    </div>
                    <p className="text-xs text-[#A0A0A0] leading-relaxed">
                      INFRA does not contain advertisements, third-party advertising cookies, or behavioral trackers. Your prompts and conversations are never sold to advertisers.
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}
          </div>
        </div>
      </motion.div>

      {/* Non-Blocking Confirmation Modal */}
      <AnimatePresence>
        {confirmModal && (
          <div className="fixed inset-0 z-[165] flex items-center justify-center p-4 bg-black/80">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="w-full max-w-sm bg-[#141416] border border-[#26262a] rounded-2xl p-6 space-y-4 shadow-2xl"
            >
              <div className="w-12 h-12 rounded-full bg-red-500/20 text-red-400 flex items-center justify-center mx-auto">
                <AlertTriangle size={22} />
              </div>
              <div className="text-center">
                <h3 className="text-base font-bold text-white">{confirmModal.title}</h3>
                <p className="text-xs text-[#A0A0A0] mt-1 leading-relaxed">{confirmModal.description}</p>
              </div>
              <div className="flex items-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setConfirmModal(null)}
                  className="flex-1 min-h-[40px] py-2.5 rounded-xl border border-[#26262a] bg-[#0c0c0e] hover:bg-[#1c1c20] text-xs font-semibold text-white transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const action = confirmModal.onConfirm;
                    setConfirmModal(null);
                    await action();
                  }}
                  className="flex-1 min-h-[40px] py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-xs font-bold text-white transition-colors"
                >
                  {confirmModal.confirmLabel}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Info Modal */}
      <AnimatePresence>
        {infoModalOpen && (
          <div className="fixed inset-0 z-[150] flex items-center justify-center p-4 bg-black/80">
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="w-full max-w-sm bg-[#141416] border border-[#26262a] rounded-2xl p-6 space-y-4 shadow-2xl text-center"
            >
              <div className="w-12 h-12 rounded-full bg-[#4285f4]/15 border border-[#4285f4]/30 text-[#4285f4] flex items-center justify-center mx-auto">
                <Sparkles size={24} />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">INFRA AI</h3>
                <p className="text-xs text-[#A0A0A0] mt-1 font-mono">Pure Black Workspace Edition</p>
              </div>
              <p className="text-xs text-[#A0A0A0] leading-relaxed">
                INFRA AI Workspace — Powered by specialized INFRA Atom, Volt, Core, Code, Vision, and Research intelligence modes with private memory, plugins, and live voice.
              </p>
              <button 
                onClick={() => setInfoModalOpen(false)}
                className="w-full min-h-[40px] py-2.5 bg-[#0c0c0e] hover:bg-[#1c1c20] border border-[#26262a] rounded-xl text-xs font-bold text-white transition-colors"
              >
                Close
              </button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default SettingsView;

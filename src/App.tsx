import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { 
  X, 
  Zap, 
  AlertTriangle,
  RotateCw,
  ArrowDown
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { cn } from './lib/utils';
import { getApiUrl } from './lib/apiBase';
import { 
  getChatResponseStream, 
  InfraModelId,
  ModelType, 
  normalizeClientModelType,
  summarizeContent, 
  generateChatTitle,
  fetchAccountSessionPolicy
} from './services/infBrainService';
import {
  DEFAULT_INFRA_BOT_ID,
  deleteCustomBot,
  fetchServerBotsCatalog,
  INFRA_BOT_CATALOG,
  InfraBotMeta,
  loadActiveBotId,
  loadCustomBots,
  persistActiveBotId,
  saveCustomBot,
} from './services/infraBots';
import { 
  collection, 
  doc, 
  setDoc, 
  getDocs, 
  query, 
  where, 
  orderBy, 
  deleteDoc, 
  onSnapshot, 
  serverTimestamp, 
  addDoc 
} from 'firebase/firestore';
import { auth, db } from './firebase';
import { 
  onAuthStateChanged, 
  signOut 
} from 'firebase/auth';
import { clearWorkspaceTokens } from './services/authService';
import {
  Message,
  Attachment,
  NotebookSnippet,
  SnippetColor,
  GroundingSource,
  Memory,
  UserProfileData,
  AgentState,
  UserPreferenceProfile,
  ComposerMode,
  UserSettings
} from './types';
import { 
  getMemoriesForUser,
  deleteMemory, 
  handleCorrectionIfPresent, 
  runBackgroundMemoryExtraction,
  confirmAndSaveExplicitMemory
} from './services/memoryService';
import { detectExplicitMemoryTrigger } from './services/memoryEngine';
import Header from './components/Header';
import Sidebar from './components/Sidebar';
import InputBar from './components/InputBar';
import AuthScreen from './components/AuthScreen';
import EmailVerificationScreen from './components/EmailVerificationScreen';
import SplashScreen from './components/SplashScreen';
import LegalPages, { LegalDocType } from './components/LegalPages';
import { CameraCaptureModal } from './components/CameraCaptureModal';
import { ChatPluginsModal } from './components/chat/ChatPluginsModal';
import InfraLogo from './components/InfraLogo';
import LiquidBackground from './components/LiquidBackground';
import { 
  HelpModal, 
  BackgroundSettingsModal 
} from './components/Modals';
import { NotebookModal } from './components/NotebookModal';
import { HighlightFloatingMenu } from './components/HighlightFloatingMenu';
import { CodePreviewModal } from './components/CodePreviewModal';
import CloudConsole from './components/CloudConsole';
import { SettingsView, SettingsPageId } from './components/settings/SettingsView';
import { ChatMessageItem } from './components/chat/ChatMessageItem';
import { BotLauncherView, BotsDirectoryModal } from './components/chat/BotLauncherView';
import { UploadQueueBar } from './components/chat/UploadQueueBar';
import { UploadItem } from './types';
import { infCloudService } from './services/infCloudService';
import { processUploadedFile } from './utils/fileProcessor';
import { PersonalAssistant } from './types';
import { initializePersonalAssistant } from './services/paipService';
import { getUserKnowledgeGraph, queryKnowledgeGraph, formatKnowledgeForContext } from './services/personalBrainService';
import { PrivateWorkspaceDrawer } from './components/workspace/PrivateWorkspaceDrawer';
import { OwnerDashboardModal } from './components/owner/OwnerDashboardModal';
import { InfraLiveVoiceModal } from './components/voice/InfraLiveVoiceModal';
import { NotificationService } from './services/notificationService';
import { multiAgentService } from './services/multiAgentService';
import { userPreferenceService } from './services/userPreferenceService';
import { isCrossChatRetrievalIntent, extractCrossChatQuery, searchCrossChatHistory, formatCrossChatContext } from './services/crossChatMemoryService';
import { getLocalSettings, syncSettingsWithFirestore, updateRemoteSettingsCategory } from './services/settingsService';
import { CreditTopUpModal } from './components/CreditTopUpModal';
import { determineTaskStatusSteps, isSimpleGreetingOrCasual } from './utils/statusIndicators';
import { classifySearchIntent } from './utils/searchIntent';
import {
  FIRST_CHUNK_MIN_DELAY_MS,
  formatCountdownHHMMSS,
  createStreamRevealController,
} from './utils/streamBuffer';

// Helper function to extract reliable numeric millisecond timestamp from message
export const getMessageTimestamp = (m: Message): number => {
  if (typeof m.timestamp === 'number') return m.timestamp;
  if ((m.timestamp as any)?.toMillis) return (m.timestamp as any).toMillis();
  if ((m.timestamp as any)?.seconds) return (m.timestamp as any).seconds * 1000;
  return 0;
};

/**
 * Strict chronological message sorter that guarantees user messages ALWAYS precede
 * the corresponding AI assistant response (ensuring AI message is placed down/below the user message)
 */
export const sortMessagesChronologically = (msgs: Message[]): Message[] => {
  return [...msgs].sort((a, b) => {
    const tA = getMessageTimestamp(a);
    const tB = getMessageTimestamp(b);

    // If timestamps differ by more than 50ms, order by time strictly
    if (Math.abs(tA - tB) > 50) {
      return tA - tB;
    }

    // Tie-breaker: If timestamps are within same interaction turn (<= 50ms),
    // user message MUST ALWAYS appear BEFORE the assistant message!
    if (a.role === 'user' && b.role === 'assistant') {
      return -1;
    }
    if (a.role === 'assistant' && b.role === 'user') {
      return 1;
    }

    if (tA !== tB) {
      return tA - tB;
    }
    return (a.id || '').localeCompare(b.id || '');
  });
};

export function sanitizeAttachmentsForFirestore(attachments?: Attachment[]): Attachment[] | undefined {
  if (!Array.isArray(attachments) || attachments.length === 0) return undefined;
  return attachments.map((att) => {
    const rawData = typeof att?.data === 'string' ? att.data : '';
    const isLargeOrBinaryDataUrl = rawData.startsWith('data:') || rawData.length > 8000;
    const sanitized: Attachment = {
      type: att.type,
      name: att.name,
      data: isLargeOrBinaryDataUrl ? '' : rawData,
    };
    if (att.mimeType) sanitized.mimeType = att.mimeType;
    if (att.cloudFileId) sanitized.cloudFileId = att.cloudFileId;
    if (att.storagePath) sanitized.storagePath = att.storagePath;
    if (att.downloadUrl && !att.downloadUrl.startsWith('data:') && att.downloadUrl.length <= 2048) {
      sanitized.downloadUrl = att.downloadUrl;
    }
    if (typeof att.sizeBytes === 'number') sanitized.sizeBytes = att.sizeBytes;
    return sanitized;
  });
}

function isRegisteredFirebaseUser(u: any): boolean {
  return Boolean(u?.uid && !u?.isGuest && !u?.isAnonymous && auth.currentUser?.uid === u.uid);
}

interface PendingFirestoreSyncOp {
  id: string;
  kind: 'session' | 'message';
  path: string;
  docId: string;
  payload: Record<string, any>;
  merge?: boolean;
  createdAt: number;
}

const FIRESTORE_SYNC_QUEUE_PREFIX = 'infra_firestore_sync_queue_';

function readPendingFirestoreOps(uid: string): PendingFirestoreSyncOp[] {
  try {
    const raw = localStorage.getItem(`${FIRESTORE_SYNC_QUEUE_PREFIX}${uid}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writePendingFirestoreOps(uid: string, ops: PendingFirestoreSyncOp[]): void {
  try {
    if (ops.length === 0) {
      localStorage.removeItem(`${FIRESTORE_SYNC_QUEUE_PREFIX}${uid}`);
    } else {
      localStorage.setItem(`${FIRESTORE_SYNC_QUEUE_PREFIX}${uid}`, JSON.stringify(ops.slice(-60)));
    }
  } catch {}
}

function enqueuePendingFirestoreOp(uid: string, op: Omit<PendingFirestoreSyncOp, 'createdAt'>): void {
  const existing = readPendingFirestoreOps(uid).filter((o) => o.id !== op.id);
  existing.push({ ...op, createdAt: Date.now() });
  writePendingFirestoreOps(uid, existing);
}

// Helper function to handle downloading Minecraft schematic/NBT data
const handleDownloadMinecraftExport = (content: string, type: string) => {
  let blob: Blob;
  try {
    // If the model provides base64 data, we should decode it into binary
    if (content.match(/^[a-zA-Z0-9+/=]+$/) && content.length > 50) {
      const byteCharacters = atob(content.trim());
      const byteNumbers = new Array(byteCharacters.length);
      for (let i = 0; i < byteCharacters.length; i++) {
        byteNumbers[i] = byteCharacters.charCodeAt(i);
      }
      const byteArray = new Uint8Array(byteNumbers);
      blob = new Blob([byteArray], { type: 'application/octet-stream' });
    } else {
      // Otherwise, it might be SNBT or JSON text format
      blob = new Blob([content], { type: 'text/plain' });
    }
  } catch (err) {
    // Fallback to raw text if base64 decoding fails
    blob = new Blob([content], { type: 'text/plain' });
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `exported_minecraft_data.${type}`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};

export function App() {
  const [user, setUser] = useState<any>(null);
  const [isAuthChecking, setIsAuthChecking] = useState(true);
  const [userData, setUserData] = useState<any>(null);

  // Settings & Composer Preferences
  const [settings, setSettings] = useState<UserSettings>(() => getLocalSettings());
  const [composerMode, setComposerMode] = useState<ComposerMode>('standard');

  // Chat State
  const [sessions, setSessions] = useState<any[]>([]);
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [modelType, setModelType] = useState<ModelType>(() =>
    normalizeClientModelType(getLocalSettings().personalization.defaultModel || 'astra')
  );
  const [thinkHarder, setThinkHarder] = useState<boolean>(false);
  const [isSearchEnabled, setIsSearchEnabled] = useState<boolean>(() => getLocalSettings().plugins.webGrounding);

  // Legal pages route state (/privacy, /terms)
  const [legalPage, setLegalPage] = useState<LegalDocType | null>(() => {
    if (typeof window === 'undefined') return null;
    const p = window.location.pathname.toLowerCase();
    if (p === '/privacy' || p === '/privacy-policy') return 'privacy';
    if (p === '/terms' || p === '/terms-of-service') return 'terms';
    return null;
  });

  const navigateLegal = useCallback((page: LegalDocType | null) => {
    setLegalPage(page);
    if (typeof window !== 'undefined') {
      const target = page === 'privacy' ? '/privacy' : page === 'terms' ? '/terms' : '/';
      if (window.location.pathname !== target) {
        window.history.pushState({}, '', target);
      }
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      const p = window.location.pathname.toLowerCase();
      if (p === '/privacy' || p === '/privacy-policy') setLegalPage('privacy');
      else if (p === '/terms' || p === '/terms-of-service') setLegalPage('terms');
      else setLegalPage(null);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Real Specialist Bots State
  const [serverBots, setServerBots] = useState<InfraBotMeta[]>(INFRA_BOT_CATALOG);
  const [customBots, setCustomBots] = useState<InfraBotMeta[]>(() => loadCustomBots());
  const [activeBotId, setActiveBotId] = useState<string>(() => loadActiveBotId());
  const [isBotsModalOpen, setIsBotsModalOpen] = useState(false);

  const allBots = useMemo(() => [...customBots, ...serverBots], [customBots, serverBots]);
  const activeBot = useMemo(
    () => allBots.find((b) => b.id === activeBotId) || allBots[0] || INFRA_BOT_CATALOG[0],
    [allBots, activeBotId]
  );

  useEffect(() => {
    void fetchServerBotsCatalog().then((bots) => {
      if (bots.length > 0) setServerBots(bots);
    });
  }, []);

  const handleSelectBot = useCallback((bot: InfraBotMeta) => {
    setActiveBotId(bot.id);
    persistActiveBotId(bot.id);
    setModelType(bot.defaultModel);
    setThinkHarder(Boolean(bot.thinkHarder));
    if (bot.webSearchRecommended) {
      setIsSearchEnabled(true);
    }
  }, []);

  const handleCreateCustomBot = useCallback(
    (draft: {
      name: string;
      tagline: string;
      defaultModel: InfraModelId;
      systemDirective: string;
      thinkHarder?: boolean;
    }) => {
      const updated = saveCustomBot({
        name: draft.name,
        shortName: draft.name.slice(0, 14),
        tagline: draft.tagline,
        description: draft.systemDirective.slice(0, 140),
        category: 'general',
        defaultModel: draft.defaultModel,
        thinkHarder: draft.thinkHarder,
        accentHex: '#4285F4',
        icon: 'sparkles',
        starterPrompts: [],
        systemDirective: draft.systemDirective,
      });
      setCustomBots(updated);
      if (updated[0]) {
        handleSelectBot(updated[0]);
      }
      showToast(`Created bot "${draft.name}".`, 'success');
    },
    [handleSelectBot]
  );

  const handleDeleteCustomBot = useCallback(
    (botId: string) => {
      const updated = deleteCustomBot(botId);
      setCustomBots(updated);
      if (activeBotId === botId) {
        const fallback = INFRA_BOT_CATALOG[0];
        setActiveBotId(DEFAULT_INFRA_BOT_ID);
        persistActiveBotId(DEFAULT_INFRA_BOT_ID);
        setModelType(fallback.defaultModel);
      }
    },
    [activeBotId]
  );

  // UI state
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [isModelMenuOpen, setIsModelMenuOpen] = useState(false);
  const [isToolsMenuOpen, setIsToolsMenuOpen] = useState(false);
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [isPluginsModalOpen, setIsPluginsModalOpen] = useState(false);
  const [, setAuthRefreshTick] = useState(0);
  const [isVoiceEnabled] = useState(false);
  const [isSummarizing, setIsSummarizing] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const isSendingRef = useRef<boolean>(false);
  const activeStreamingMsgIdRef = useRef<string | null>(null);
  const [appBackground, setAppBackground] = useState<string | null>(null);
  const [toastBanner, setToastBanner] = useState<{ type: 'info' | 'error' | 'success'; message: string } | null>(null);

  const showToast = (message: string, type: 'info' | 'error' | 'success' = 'info') => {
    setToastBanner({ message, type });
    setTimeout(() => setToastBanner(null), 4000);
  };

  // Modals
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [settingsInitialPage, setSettingsInitialPage] = useState<SettingsPageId>('menu');
  const activeVoiceAudioRef = useRef<HTMLAudioElement | null>(null);
  const openSettingsAt = useCallback((page: SettingsPageId) => {
    setSettingsInitialPage(page);
    setIsProfileModalOpen(true);
  }, []);
  const [isBackgroundModalOpen, setIsBackgroundModalOpen] = useState(false);
  const [isHelpModalOpen, setIsHelpModalOpen] = useState(false);
  const [isCloudConsoleOpen, setIsCloudConsoleOpen] = useState(false);
  const [userCredits, setUserCredits] = useState<number>(500);
  const [creditRefillAt, setCreditRefillAt] = useState<number>(0);
  const [refillCountdownText, setRefillCountdownText] = useState<string>('');
  const [isTopUpModalOpen, setIsTopUpModalOpen] = useState(false);
  const [isLowCreditDismissed, setIsLowCreditDismissed] = useState(false);

  // Server-enforced Session Policy Mode & Auth Block Error (backend-authoritative, no extra UI)
  const [sessionPolicyMode, setSessionPolicyMode] = useState<'standard' | 'teen'>('standard');
  const [authBlockedError, setAuthBlockedError] = useState<string | null>(null);

  // INFRA Personal AI Network State
  const [personalAssistant, setPersonalAssistant] = useState<PersonalAssistant | null>(null);
  const [isWorkspaceOpen, setIsWorkspaceOpen] = useState(false);
  const [isMasterControlOpen, setIsMasterControlOpen] = useState(false);
  const [userKnowledge, setUserKnowledge] = useState<any[]>([]);
  const [isLiveVoiceOpen, setIsLiveVoiceOpen] = useState(false);
  const [maxVisibleMessages, setMaxVisibleMessages] = useState<number>(30);
  const [activeAgent, setActiveAgent] = useState<AgentState | null>(null);
  const [userPreferences, setUserPreferences] = useState<UserPreferenceProfile>(() => userPreferenceService.getPreferences());

  // Smart scroll state
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [isUserScrolledUp, setIsUserScrolledUp] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);

  // Server-authoritative ownership & strictly non-guest auth
  const [isSystemOwner, setIsSystemOwner] = useState(false);
  const isRegisteredUser = isRegisteredFirebaseUser(user);

  const persistSessionDoc = useCallback(async (sessionId: string, payload: Record<string, any>, merge: boolean = false) => {
    if (!isRegisteredFirebaseUser(user)) return;
    const uid = user.uid;
    try {
      await setDoc(doc(db, 'sessions', sessionId), {
        ...payload,
        ...(merge ? {} : { createdAt: serverTimestamp() }),
        updatedAt: serverTimestamp(),
      }, merge ? { merge: true } : {});
    } catch {
      enqueuePendingFirestoreOp(uid, {
        id: `sess:${sessionId}`,
        kind: 'session',
        path: 'sessions',
        docId: sessionId,
        payload,
        merge,
      });
    }
  }, [user]);

  const persistMessageDoc = useCallback(async (sessionId: string, messageId: string, msgPayload: Record<string, any>, merge: boolean = false) => {
    if (!isRegisteredFirebaseUser(user)) return;
    const uid = user.uid;
    const safePayload: Record<string, any> = {
      ...msgPayload,
      sessionId,
      userId: uid,
      attachments: sanitizeAttachmentsForFirestore(msgPayload.attachments),
    };
    Object.keys(safePayload).forEach((k) => {
      if (safePayload[k] === undefined) delete safePayload[k];
    });
    try {
      await setDoc(doc(db, `sessions/${sessionId}/messages`, messageId), safePayload, merge ? { merge: true } : {});
    } catch {
      enqueuePendingFirestoreOp(uid, {
        id: `msg:${sessionId}:${messageId}`,
        kind: 'message',
        path: `sessions/${sessionId}/messages`,
        docId: messageId,
        payload: safePayload,
        merge,
      });
    }
  }, [user]);

  useEffect(() => {
    if (!isRegisteredUser || !user?.uid) return;
    const uid = user.uid;
    const flushPending = async () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      const ops = readPendingFirestoreOps(uid);
      if (ops.length === 0) return;
      const remaining: PendingFirestoreSyncOp[] = [];
      for (const op of ops) {
        try {
          if (op.kind === 'session') {
            await setDoc(doc(db, op.path, op.docId), {
              ...op.payload,
              ...(op.merge ? {} : { createdAt: serverTimestamp() }),
              updatedAt: serverTimestamp(),
            }, op.merge ? { merge: true } : {});
          } else {
            await setDoc(doc(db, op.path, op.docId), op.payload, op.merge ? { merge: true } : {});
          }
        } catch {
          remaining.push(op);
        }
      }
      writePendingFirestoreOps(uid, remaining);
    };
    void flushPending();
    window.addEventListener('online', flushPending);
    return () => window.removeEventListener('online', flushPending);
  }, [isRegisteredUser, user?.uid]);

  // Automatically re-enable low credit alerts if balance is topped up/refilled and later drops below 20
  useEffect(() => {
    if (userCredits >= 20) {
      setIsLowCreditDismissed(false);
    }
    if (userCredits >= 500) {
      setCreditRefillAt(0);
      setRefillCountdownText('');
    }
  }, [userCredits]);

  const syncCreditsFromServer = useCallback(async () => {
    if (!user) {
      setUserCredits(500);
      setCreditRefillAt(0);
      return;
    }
    try {
      const { authFetch } = await import('./lib/authFetch');
      const res = await authFetch('/api/credits', {
        fallbackUser: user,
        skipIfUnauthenticated: true,
      });
      if (res.ok) {
        const data = await res.json();
        if (typeof data.credits === 'number') {
          setUserCredits(data.credits);
        }
        if (typeof data.refillAt === 'number') {
          setCreditRefillAt(data.refillAt);
        }
      }
    } catch (e) {
      console.warn("Failed to fetch credits:", e);
    }
  }, [user]);

  useEffect(() => {
    void syncCreditsFromServer();
  }, [syncCreditsFromServer]);

  // Live refill countdown ticker + automatic wallet refresh on cooldown completion
  useEffect(() => {
    if (userCredits >= 500 || !creditRefillAt) {
      setRefillCountdownText('');
      return;
    }
    let refreshed = false;
    const tick = () => {
      const remaining = creditRefillAt - Date.now();
      if (remaining <= 0) {
        setRefillCountdownText('00:00:00');
        if (!refreshed) {
          refreshed = true;
          void syncCreditsFromServer();
        }
        return;
      }
      setRefillCountdownText(formatCountdownHHMMSS(remaining));
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [userCredits, creditRefillAt, syncCreditsFromServer]);

  // Synchronize settings updates
  useEffect(() => {
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<UserSettings>).detail;
      if (detail) {
        setSettings(detail);
        if (typeof detail.plugins?.webGrounding === 'boolean') {
          setIsSearchEnabled(detail.plugins.webGrounding);
        }
      }
    };
    window.addEventListener('infra-settings-changed', handler);
    return () => window.removeEventListener('infra-settings-changed', handler);
  }, []);

  const [uploadItems, setUploadItems] = useState<UploadItem[]>([]);
  useEffect(() => {
    return infCloudService.subscribe(() => {
      setUploadItems(infCloudService.getUploadItemsForBar());
    });
  }, []);

  // Top-level displayMessages memoization strictly compliant with React Rules of Hooks
  const displayMessages = useMemo(() => sortMessagesChronologically(messages), [messages]);

  // Virtualized windowing for large conversation histories (guarantees 60 FPS on Android)
  const isVirtualized = displayMessages.length > maxVisibleMessages;
  const virtualStartIndex = isVirtualized ? Math.max(0, displayMessages.length - maxVisibleMessages) : 0;
  const renderedMessages = useMemo(() => {
    return isVirtualized ? displayMessages.slice(virtualStartIndex) : displayMessages;
  }, [displayMessages, isVirtualized, virtualStartIndex]);

  // Firestore-backed Reaction Handlers (Like, Heart, Dislike)
  const handleReaction = async (messageId: string, reactionType: 'thumbs_up' | 'thumbs_down' | 'heart') => {
    let nextReaction: 'thumbs_up' | 'thumbs_down' | 'heart' | null = null;
    setMessages(prev => prev.map(m => {
      if (m.id === messageId) {
        nextReaction = m.reaction === reactionType ? null : reactionType;
        return { ...m, reaction: nextReaction };
      }
      return m;
    }));

    if (isRegisteredFirebaseUser(user) && currentSessionId) {
      try {
        const msgRef = doc(db, `sessions/${currentSessionId}/messages`, messageId);
        await setDoc(msgRef, { reaction: nextReaction }, { merge: true });

        // Record in the central feedback collection for tracking & continuous improvement
        const targetMsg = messages.find(m => m.id === messageId);
        await addDoc(collection(db, 'feedback'), {
          userId: user.uid,
          sessionId: currentSessionId,
          messageId: messageId,
          reaction: nextReaction,
          contentPreview: (targetMsg?.content || '').slice(0, 300),
          createdAt: serverTimestamp()
        });
      } catch (err) {
        console.warn("Failed to persist reaction to Firestore:", err);
      }
    }
  };

  // Code & Game Runner Preview Sandbox
  const [codeSandboxData, setCodeSandboxData] = useState<{
    isOpen: boolean;
    code: string;
    language: string;
    title?: string;
  }>({
    isOpen: false,
    code: '',
    language: 'html',
    title: 'Code & Game Runner'
  });

  // Personal Notebook
  const [notebookSnippets, setNotebookSnippets] = useState<NotebookSnippet[]>([]);
  const [isNotebookOpen, setIsNotebookOpen] = useState(false);
  const [selectedSnippetText, setSelectedSnippetText] = useState('');
  const [floatingMenuPos, setFloatingMenuPos] = useState<{ x: number; y: number } | null>(null);

  // Profile data
  const [profileData, setProfileData] = useState<UserProfileData>({
    fullName: 'Explorer',
    email: '',
    avatar: 'I',
    avatarUrl: '',
    customSystemInstructions: localStorage.getItem('infra_custom_system_instructions') || localStorage.getItem('infbott_custom_system_instructions') || ''
  });

  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const curatedBackgrounds = [
    { name: 'Deep Space', url: 'https://images.unsplash.com/photo-1506703719100-a0f3a48c0f86?auto=format&fit=crop&w=1920&q=80' },
    { name: 'Dark Aurora', url: 'https://images.unsplash.com/photo-1531366936337-7c912a4589a7?auto=format&fit=crop&w=1920&q=80' },
    { name: 'Minimalist Wave', url: 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?auto=format&fit=crop&w=1920&q=80' }
  ];

  // Initialize Push Notification Service
  useEffect(() => {
    NotificationService.init().catch(() => {});
  }, []);

  // Auth listener & PAIP Automatic Initialization (with fail-safe timeout & diagnostics)
  useEffect(() => {
    console.info('[Auth] Initializing Firebase auth listener...');
    let mounted = true;
    let authResolved = false;
    try { localStorage.removeItem('infra_guest_user'); } catch {}

    // Fail-safe timeout ensures isAuthChecking never permanently blocks the UI
    const safetyTimer = setTimeout(() => {
      if (mounted && !authResolved) {
        console.warn('[Auth] Auth listener timed out after 5s; releasing loading gate.');
        setIsAuthChecking(false);
      }
    }, 5000);

    let unsubscribe: () => void = () => {};
    try {
      unsubscribe = onAuthStateChanged(
        auth,
        async (currentUser) => {
          if (!mounted) return;
          authResolved = true;
          clearTimeout(safetyTimer);
          if (currentUser?.isAnonymous) {
            console.warn('[Auth] Rejecting anonymous/guest Firebase session.');
            await signOut(auth).catch(() => {});
            if (mounted) {
              setUser(null);
              setIsSystemOwner(false);
              setPersonalAssistant(null);
              setUserKnowledge([]);
              setSessionPolicyMode('standard');
              setAuthBlockedError('Guest access is disabled. Please sign in with Google or Email & Password.');
              setIsAuthChecking(false);
            }
            return;
          }

          const effectiveUser = currentUser;
          console.info('[Auth] Auth state resolved:', effectiveUser ? `user:${effectiveUser.uid}` : 'signed-out');

          if (currentUser) {
            try {
              const idToken = await currentUser.getIdToken().catch(() => null);
              if (idToken) {
                let policyData = await fetchAccountSessionPolicy(idToken);
                if (policyData.status === 'blocked') {
                  console.warn('[Auth] Session blocked by server age eligibility policy.');
                  await signOut(auth).catch(() => {});
                  if (mounted) {
                    setUser(null);
                    setIsSystemOwner(false);
                    setAuthBlockedError(policyData.error || 'Account activation is unavailable due to age eligibility requirements.');
                    setIsAuthChecking(false);
                  }
                  return;
                }
                if (mounted) {
                  setSessionPolicyMode(policyData.mode === 'teen' ? 'teen' : 'standard');
                  setIsSystemOwner(Boolean(policyData.isOwner));
                }
              } else if (mounted) {
                setIsSystemOwner(false);
              }
            } catch (policyErr) {
              console.warn('[Auth] Session policy check non-blocking warning:', policyErr);
              if (mounted) {
                setIsSystemOwner(false);
              }
            }
          } else if (mounted) {
            setIsSystemOwner(false);
          }

          if (!mounted) return;
          setAuthBlockedError(null);
          setUser(effectiveUser);
          setIsAuthChecking(false);

          if (effectiveUser) {
            const usesPasswordProvider = Boolean(effectiveUser.providerData?.some((p: any) => p.providerId === 'password'));
            if (!usesPasswordProvider || effectiveUser.emailVerified) {
              try {
                const notifSessionKey = `infra_signin_notified_${effectiveUser.uid}`;
                if (!sessionStorage.getItem(notifSessionKey)) {
                  sessionStorage.setItem(notifSessionKey, '1');
                  void NotificationService.emitServerNotification('new_signin', 'Signed in to INFRA.', `signin_${effectiveUser.uid}`);
                }
              } catch {}
              void NotificationService.fetchServerNotifications();
            }

            initializePersonalAssistant(effectiveUser)
              .then((asst) => { if (mounted) setPersonalAssistant(asst); })
              .catch((err) => console.warn('[PAIP] Auto-initialization warning:', err));

            getUserKnowledgeGraph(effectiveUser.uid)
              .then((nodes) => { if (mounted) setUserKnowledge(nodes); })
              .catch((err) => console.warn('[PersonalBrain] Knowledge load warning:', err));

            syncSettingsWithFirestore(effectiveUser.uid, getLocalSettings())
              .then((synced) => {
                if (mounted) {
                  setSettings(synced);
                  if (synced.personalization?.defaultModel) {
                    setModelType((prev) =>
                      prev === normalizeClientModelType(getLocalSettings().personalization.defaultModel)
                        ? normalizeClientModelType(synced.personalization.defaultModel)
                        : prev
                    );
                  }
                }
              })
              .catch((err) => console.warn('[Settings] Firestore sync warning:', err));
          } else {
            NotificationService.resetLocalFeed();
            setPersonalAssistant(null);
            setUserKnowledge([]);
            setSessionPolicyMode('standard');
          }
        },
        (authErr) => {
          console.error('[Auth] onAuthStateChanged error:', authErr);
          authResolved = true;
          clearTimeout(safetyTimer);
          if (mounted) {
            setUser(null);
            setIsAuthChecking(false);
          }
        }
      );
    } catch (initErr) {
      console.error('[Auth] Failed subscribing to onAuthStateChanged:', initErr);
      clearTimeout(safetyTimer);
      if (mounted) {
        setUser(null);
        setIsAuthChecking(false);
      }
    }

    return () => {
      mounted = false;
      clearTimeout(safetyTimer);
      try {
        unsubscribe();
      } catch {}
    };
  }, []);

  // Sync profile data
  useEffect(() => {
    if (user) {
      const activeName = userData?.fullName || user.displayName || user.email?.split('@')[0] || 'User';
      const activeEmail = userData?.email || user.email || '';
      const activeAvatarUrl = userData?.avatarUrl || (user.photoURL && user.photoURL.startsWith('http') ? user.photoURL : '');
      const activeInitial = (activeName || activeEmail || 'I')[0]?.toUpperCase() || 'I';
      const activeCustomInstructions = userData?.customSystemInstructions || localStorage.getItem('infra_custom_system_instructions') || localStorage.getItem('infbott_custom_system_instructions') || '';

      setProfileData({
        fullName: activeName,
        email: activeEmail,
        avatar: activeInitial,
        avatarUrl: activeAvatarUrl,
        customSystemInstructions: activeCustomInstructions
      });
    }
  }, [user, userData]);

  // Firestore Sessions listener
  useEffect(() => {
    if (!isRegisteredFirebaseUser(user)) {
      const localSessions = localStorage.getItem('infra_sessions') || localStorage.getItem('infbott_sessions') || localStorage.getItem('wildstar_sessions');
      if (localSessions) {
        try {
          setSessions(JSON.parse(localSessions));
        } catch (e) {
          console.error("Failed to parse local sessions:", e);
        }
      }
      return;
    }

    const q = query(
      collection(db, 'sessions'),
      where('userId', '==', user.uid),
      orderBy('updatedAt', 'desc')
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const sessionsData = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      setSessions(sessionsData);
      try {
        localStorage.setItem('infra_sessions', JSON.stringify(sessionsData));
      } catch (e) {}
    }, (error) => {
      console.warn("Firestore sessions error, using local state:", error);
    });

    return () => unsubscribe();
  }, [user]);

  // Firestore Messages listener for active session
  useEffect(() => {
    if (!currentSessionId) {
      setMessages([]);
      return;
    }

    if (!isRegisteredFirebaseUser(user)) {
      const localMsgKey = `infra_messages_${currentSessionId}`;
      const fallbackKey = `infbott_messages_${currentSessionId}`;
      const wildstarKey = `wildstar_messages_${currentSessionId}`;
      const localMsgs = localStorage.getItem(localMsgKey) || localStorage.getItem(fallbackKey) || localStorage.getItem(wildstarKey);
      if (localMsgs) {
        try {
          setMessages(sortMessagesChronologically(JSON.parse(localMsgs)));
        } catch (e) {
          setMessages([]);
        }
      } else {
        setMessages([]);
      }
      return;
    }

    const q = query(
      collection(db, `sessions/${currentSessionId}/messages`),
      orderBy('timestamp', 'asc')
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const remoteMsgs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })) as Message[];
      setMessages(prev => {
        const streamingId = activeStreamingMsgIdRef.current;
        const activeStreamingLocal = streamingId ? prev.find(m => m.id === streamingId) : undefined;
        const filteredRemote = activeStreamingLocal
          ? remoteMsgs.filter(m => m.id !== streamingId)
          : remoteMsgs;
        const remoteIds = new Set(filteredRemote.map(m => m.id));
        // Keep in-flight local messages: active streaming assistant message (even during regenerate), or recent unsynced messages
        const pendingLocalMsgs = prev.filter(m =>
          m.id === streamingId ||
          (!remoteIds.has(m.id) && (
            m.id.startsWith('assistant-') ||
            (m.timestamp && (Date.now() - (typeof m.timestamp === 'number' ? m.timestamp : Date.now()) < 60000))
          ))
        );

        if (pendingLocalMsgs.length === 0) {
          return sortMessagesChronologically(filteredRemote);
        }

        const merged = [...filteredRemote, ...pendingLocalMsgs];
        return sortMessagesChronologically(merged);
      });
      try {
        localStorage.setItem(`infra_messages_${currentSessionId}`, JSON.stringify(remoteMsgs));
      } catch (e) {}
    }, (error) => {
      console.warn("Firestore messages error, using local state:", error);
    });

    return () => unsubscribe();
  }, [currentSessionId, user]);

  // Persist guest session history and session metadata cleanly per chatId
  useEffect(() => {
    if (isRegisteredFirebaseUser(user) || !currentSessionId || messages.length === 0) return;
    try {
      const serializable = messages.filter(m => !m.isError || m.content);
      localStorage.setItem(`infra_messages_${currentSessionId}`, JSON.stringify(serializable));
      localStorage.setItem('infra_sessions', JSON.stringify(sessions));
    } catch {}
  }, [messages, sessions, currentSessionId, user]);

  // Synchronize independent per-chat AI agent state & user preferences
  useEffect(() => {
    let mounted = true;
    const targetChatId = currentSessionId || 'default';
    const matchingTitle = sessions.find(s => s.id === targetChatId)?.title;
    multiAgentService.getAgentState(targetChatId, matchingTitle).then(agent => {
      if (mounted) setActiveAgent(agent);
    });
    return () => { mounted = false; };
  }, [currentSessionId, user]);

  useEffect(() => {
    userPreferenceService.loadPreferences().then(setUserPreferences).catch(() => {});
    return userPreferenceService.subscribe(setUserPreferences);
  }, [user]);

  // Sync Notebook Snippets
  useEffect(() => {
    if (!isRegisteredFirebaseUser(user)) {
      const localSnippets = localStorage.getItem('infra_notebook_snippets') || localStorage.getItem('infbott_notebook_snippets') || localStorage.getItem('wildstar_notebook_snippets');
      if (localSnippets) {
        try {
          setNotebookSnippets(JSON.parse(localSnippets));
        } catch (e) {}
      }
      return;
    }

    const q = query(
      collection(db, 'notebook'),
      where('userId', '==', user.uid),
      orderBy('createdAt', 'desc')
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const snippetsData = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })) as NotebookSnippet[];
      setNotebookSnippets(snippetsData);
      try {
        localStorage.setItem('infra_notebook_snippets', JSON.stringify(snippetsData));
      } catch (e) {}
    }, (error) => {
      console.warn("Firestore notebook error, using local state:", error);
    });

    return () => unsubscribe();
  }, [user]);

  // Account-Based Long-Term Memory Listener (Requirement 1, 6, 8)
  const [memories, setMemories] = useState<Memory[]>([]);

  useEffect(() => {
    if (!isRegisteredFirebaseUser(user)) {
      setMemories([]);
      return;
    }

    const q = query(
      collection(db, 'memories'),
      where('user_id', '==', user.uid)
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const memoriesData = snapshot.docs.map(docSnap => ({
        id: docSnap.id,
        ...docSnap.data()
      })) as Memory[];
      setMemories(memoriesData);
    }, (error) => {
      console.warn("Firestore memories error, using local state:", error);
    });

    return () => unsubscribe();
  }, [user]);

  const handleDeleteMemory = async (id: string) => {
    try {
      await deleteMemory(id);
    } catch (e) {
      console.warn("Notice: Error removing memory doc remotely:", e);
    }
    setMemories(prev => prev.filter(m => m.id !== id));
  };

  const handleClearAllMemories = async () => {
    for (const mem of memories) {
      if (mem.id) {
        try {
          await deleteMemory(mem.id);
        } catch (e) {
          console.warn("Notice: Error clearing memory remotely:", e);
        }
      }
    }
    setMemories([]);
  };

  // Smart scroll handling — never hijack if user scrolled up to read earlier messages
  const handleChatScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const scrolledUp = distanceFromBottom > 90;
    setIsUserScrolledUp(scrolledUp);
    if (!scrolledUp) {
      setUnreadCount(0);
    }
  };

  const scrollToLatest = (behavior: ScrollBehavior = 'smooth') => {
    setIsUserScrolledUp(false);
    setUnreadCount(0);
    messagesEndRef.current?.scrollIntoView({ behavior });
  };

  const lastMsgContentLen = displayMessages[displayMessages.length - 1]?.content?.length || 0;
  useEffect(() => {
    if (!isUserScrolledUp) {
      messagesEndRef.current?.scrollIntoView({ behavior: isLoading ? 'auto' : 'smooth' });
    }
  }, [displayMessages.length, lastMsgContentLen, isUserScrolledUp, isLoading]);

  // Speech synthesis (uses active server Gemini/OpenAI voice provider with clean browser fallback)
  const playVoiceResponse = async (text: string) => {
    const cleanText = text.replace(/[*#`_\[\]]/g, '').trim().slice(0, 1200);
    if (!cleanText) return;

    if (activeVoiceAudioRef.current) {
      try {
        activeVoiceAudioRef.current.pause();
      } catch {}
      activeVoiceAudioRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }

    try {
      const { authFetch } = await import('./lib/authFetch');
      const res = await authFetch('/api/voice/synthesize', {
        method: 'POST',
        json: true,
        skipIfUnauthenticated: true,
        body: JSON.stringify({
          voiceId: settings.voice?.voiceName,
          text: cleanText,
          speed: settings.voice?.speechRate ?? 1.0,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.audioBase64 && data?.mimeType) {
          const audio = new Audio(`data:${data.mimeType};base64,${data.audioBase64}`);
          activeVoiceAudioRef.current = audio;
          await audio.play();
          return;
        }
      }
    } catch {}

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const utterance = new SpeechSynthesisUtterance(cleanText.slice(0, 400));
      utterance.rate = settings.voice?.speechRate ?? 1.0;
      utterance.pitch = 1.0;
      window.speechSynthesis.speak(utterance);
    }
  };

  // Switch session
  const handleSwitchSession = (id: string) => {
    abortControllerRef.current?.abort();
    activeStreamingMsgIdRef.current = null;
    isSendingRef.current = false;
    setIsLoading(false);
    setCurrentSessionId(id);
    if (window.innerWidth < 1024) {
      setIsSidebarOpen(false);
    }
  };

  // New Chat
  const handleNewChat = () => {
    abortControllerRef.current?.abort();
    activeStreamingMsgIdRef.current = null;
    isSendingRef.current = false;
    setIsLoading(false);
    setCurrentSessionId(null);
    setMessages([]);
    setInput('');
    setAttachments([]);
    if (window.innerWidth < 1024) {
      setIsSidebarOpen(false);
    }
  };

  // Delete session
  const handleDeleteSession = async (id: string) => {
    // 1. Immediately update local UI state
    setSessions(prev => {
      const updated = prev.filter(s => s.id !== id);
      try {
        localStorage.setItem('infra_sessions', JSON.stringify(updated));
        localStorage.removeItem(`infra_messages_${id}`);
        localStorage.removeItem(`infbott_messages_${id}`);
        localStorage.removeItem(`wildstar_messages_${id}`);
      } catch (e) {}
      return updated;
    });

    if (currentSessionId === id) {
      handleNewChat();
    }

    // 2. Delete from Firestore if user is registered & signed in
    if (isRegisteredFirebaseUser(user)) {
      try {
        // Delete subcollection messages first so Firestore tree remains clean
        const msgsRef = collection(db, `sessions/${id}/messages`);
        const msgsSnap = await getDocs(msgsRef).catch(() => null);
        if (msgsSnap && !msgsSnap.empty) {
          const deleteOps = msgsSnap.docs.map(d => deleteDoc(d.ref).catch(() => null));
          await Promise.all(deleteOps);
        }

        await deleteDoc(doc(db, 'sessions', id));
      } catch (err: any) {
        console.warn("Firestore session delete handled:", err?.message || err);
      }
    }
  };

  // Send Message
  const handleSend = async (text: string | any = input) => {
    if (typeof text !== 'string') {
      text = input;
    }
    const trimmedText = text.trim();
    if ((!trimmedText && attachments.length === 0) || isLoading || isSendingRef.current) return;

    // 1. Check for local chat commands
    const renameMatch = trimmedText.match(/^rename\s+this\s+chat\s+to\s+(.+)$/i);
    if (renameMatch) {
      const newName = renameMatch[1].trim();
      const userMsg: Message = {
        id: `user-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
        role: 'user',
        content: trimmedText,
        timestamp: Date.now()
      };
      const assistantMsg: Message = {
        id: `assistant-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
        role: 'assistant',
        content: `Chat successfully renamed to "${newName}".`,
        timestamp: Date.now()
      };
      setMessages(prev => [...prev, userMsg, assistantMsg]);
      setInput('');
      if (currentSessionId) {
        setSessions(prev => prev.map(s => s.id === currentSessionId ? { ...s, title: newName } : s));
        if (isRegisteredFirebaseUser(user)) {
          void persistSessionDoc(currentSessionId, { title: newName, userId: user.uid }, true);
        }
      }
      return;
    }

    if (/^delete\s+this\s+chat$/i.test(trimmedText)) {
      const userMsg: Message = {
        id: `user-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
        role: 'user',
        content: trimmedText,
        timestamp: Date.now()
      };
      setMessages(prev => [...prev, userMsg]);
      setInput('');
      if (currentSessionId) {
        await handleDeleteSession(currentSessionId);
      }
      return;
    }

    if (/^(new\s+chat|start\s+a\s+new\s+chat)$/i.test(trimmedText)) {
      setInput('');
      handleNewChat();
      return;
    }

    if (/^(clear\s+chat|clear\s+history)$/i.test(trimmedText)) {
      abortControllerRef.current?.abort();
      activeStreamingMsgIdRef.current = null;
      setInput('');
      setMessages([]);
      if (currentSessionId) {
        try {
          localStorage.removeItem(`infra_messages_${currentSessionId}`);
          localStorage.removeItem(`infbott_messages_${currentSessionId}`);
          localStorage.removeItem(`wildstar_messages_${currentSessionId}`);
        } catch {}
        if (isRegisteredFirebaseUser(user)) {
          try {
            const msgsRef = collection(db, `sessions/${currentSessionId}/messages`);
            const msgsSnap = await getDocs(msgsRef).catch(() => null);
            if (msgsSnap && !msgsSnap.empty) {
              await Promise.all(msgsSnap.docs.map(d => deleteDoc(d.ref).catch(() => null)));
            }
          } catch {}
        }
      }
      return;
    }

    if (!user?.uid) {
      showToast('Please sign in to send messages to INFRA.', 'error');
      return;
    }

    isSendingRef.current = true;
    let sessionId = currentSessionId;

    if (!sessionId) {
      sessionId = `session-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
      const newSessionData = {
        id: sessionId,
        userId: user.uid,
        title: trimmedText.slice(0, 30) || 'New Conversation',
        createdAt: Date.now(),
        updatedAt: Date.now()
      };

      // Non-blocking Firestore session creation with offline retry queue
      if (isRegisteredFirebaseUser(user)) {
        void persistSessionDoc(sessionId, newSessionData, false);
      }

      setSessions(prev => [newSessionData, ...prev]);
      setCurrentSessionId(sessionId);

      // Asynchronously generate a concise title
      generateChatTitle(trimmedText).then((smartTitle) => {
        if (smartTitle && smartTitle !== 'New Conversation') {
          setSessions(prev => prev.map(s => s.id === sessionId ? { ...s, title: smartTitle } : s));
          if (isRegisteredFirebaseUser(user) && sessionId) {
            void persistSessionDoc(sessionId, { title: smartTitle, userId: user.uid }, true);
          }
        }
      });
    }

    // Explicit memory persistence triggers ("save this", "remember this", etc.)
    const explicitMemTrigger = detectExplicitMemoryTrigger(trimmedText);
    if (explicitMemTrigger.kind !== 'none' && attachments.length === 0) {
      const userTs = Date.now();
      const memUserMsg: Message = {
        id: `user-${userTs}-${Math.random().toString(36).substr(2, 6)}`,
        role: 'user',
        content: trimmedText,
        timestamp: userTs,
      };
      setInput('');
      setMessages(prev => sortMessagesChronologically([...prev, memUserMsg]));
      if (isRegisteredFirebaseUser(user) && sessionId) {
        void persistMessageDoc(sessionId, memUserMsg.id, memUserMsg);
        void persistSessionDoc(sessionId, { userId: user.uid }, true);
      }

      let memReplyText = '';
      try {
        if (explicitMemTrigger.kind === 'sensitive') {
          memReplyText = 'For your security, passwords, API keys, and payment secrets are never saved to memory.';
        } else if (explicitMemTrigger.kind === 'ambiguous') {
          memReplyText = 'What specific detail or preference would you like me to save to your memory?';
        } else {
          const { getFreshIdToken } = await import('./lib/authFetch');
          const idToken = await getFreshIdToken({ fallbackUser: user });
          const saveRes = await confirmAndSaveExplicitMemory(explicitMemTrigger.fact, memories, idToken || undefined);
          memReplyText = saveRes.message;
          if (saveRes.saved && isRegisteredFirebaseUser(user)) {
            void getMemoriesForUser(user.uid).then((m) => setMemories(m));
          }
        }
      } finally {
        isSendingRef.current = false;
      }

      const memAssistantMsg: Message = {
        id: `assistant-${userTs + 50}-${Math.random().toString(36).substr(2, 6)}`,
        role: 'assistant',
        content: memReplyText,
        timestamp: userTs + 50,
      };
      setMessages(prev => sortMessagesChronologically([...prev, memAssistantMsg]));
      if (isRegisteredFirebaseUser(user) && sessionId) {
        void persistMessageDoc(sessionId, memAssistantMsg.id, memAssistantMsg);
      }
      return;
    }

    const userTimestamp = Date.now();
    const userMessage: Message = {
      id: `user-${userTimestamp}-${Math.random().toString(36).substr(2, 6)}`,
      role: 'user',
      content: trimmedText,
      attachments: [...attachments],
      timestamp: userTimestamp,
    };

    const searchDecision = classifySearchIntent({
      message: trimmedText,
      hasAttachments: attachments.length > 0,
      composerMode,
      webSearchAllowed: isSearchEnabled,
      history: messages.map(m => ({ role: m.role, content: m.content })),
    });
    const hasImageAtt = attachments.some(a => a.type === 'image');
    const hasDataAtt = attachments.some(a => /\.(csv|json|xlsx|tsv|sql)$/i.test(a.name || '') || /csv|json/i.test(a.mimeType || ''));
    const hasDocAtt = attachments.length > 0 && !hasImageAtt && !hasDataAtt;
    const hasUrlInText = searchDecision.reason === 'url_provided';
    const isCasualTurn = isSimpleGreetingOrCasual(trimmedText, attachments.length > 0) && !searchDecision.shouldSearch;
    const initialSteps = isCasualTurn
      ? []
      : determineTaskStatusSteps({
          message: trimmedText,
          hasImageAttachment: hasImageAtt,
          hasDocumentAttachment: hasDocAtt,
          hasDataAttachment: hasDataAtt,
          hasUrl: hasUrlInText,
          shouldSearch: searchDecision.shouldSearch && !hasUrlInText,
        });
    const initialStatus = initialSteps[0] || { icon: 'brain' as const, text: 'INFRA is thinking...' };

    // Guarantee assistant timestamp is strictly greater so AI message is always placed below user message
    const assistantTimestamp = userTimestamp + 50;
    const assistantMessageId = `assistant-${assistantTimestamp}-${Math.random().toString(36).substr(2, 6)}`;
    const perfStart = performance.now();
    const activeTier = normalizeClientModelType(modelType);
    const assistantMessage: Message = {
      id: assistantMessageId,
      role: 'assistant',
      content: '',
      timestamp: assistantTimestamp,
      perfStartTime: perfStart,
      sources: [],
      modelTier: activeTier,
      botId: activeBot.id,
      botName: activeBot.name,
      thinkHarder,
      status: initialStatus,
      statusLabel: initialStatus.text
    };

    setIsUserScrolledUp(false);
    setUnreadCount(0);
    const historySnapshot = messages
      .filter(m => !m.isError && m.content && m.content.trim().length > 0)
      .map(m => ({ role: m.role, content: m.content }));
    const turnAttachments = [...attachments];
    setMessages(prev => sortMessagesChronologically([...prev, userMessage, assistantMessage]));
    setInput('');
    setAttachments([]);

    // Non-blocking Firestore persistence for user turn (attachments sanitized to stay < 1MB)
    if (isRegisteredFirebaseUser(user) && sessionId) {
      void persistMessageDoc(sessionId, userMessage.id, userMessage);
      void persistSessionDoc(sessionId, { userId: user.uid }, true);
    }

    await streamAssistantTurn({
      promptText: trimmedText,
      assistantMessageId,
      assistantMessageTemplate: assistantMessage,
      historyMessages: historySnapshot,
      turnAttachments,
      sessionId,
      perfStart,
    });
  };

  // Shared fast streaming helper for Send, Regenerate, Edit, and Retry
  const streamAssistantTurn = async ({
    promptText,
    assistantMessageId,
    assistantMessageTemplate,
    historyMessages,
    turnAttachments,
    sessionId,
    perfStart,
  }: {
    promptText: string;
    assistantMessageId: string;
    assistantMessageTemplate: Message;
    historyMessages: { role: 'user' | 'assistant'; content: string }[];
    turnAttachments: Attachment[];
    sessionId: string | null;
    perfStart: number;
  }) => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    activeStreamingMsgIdRef.current = assistantMessageId;
    setIsLoading(true);

    // Non-blocking memory correction & parallel token lookup
    if (isRegisteredFirebaseUser(user) && settings.memory.enabled) {
      handleCorrectionIfPresent(promptText, memories).catch(err => {
        console.warn("User correction processing:", err);
      });
    }
    const { getFreshIdToken } = await import('./lib/authFetch');
    const idToken = (await getFreshIdToken({ fallbackUser: user })) || undefined;

    try {
      let fullContent = '';
      const sourcesList: GroundingSource[] = [];
      let effectiveInstructions = profileData.customSystemInstructions || '';
      if (personalAssistant?.customInstructions) {
        effectiveInstructions += `\n[PERSONAL ASSISTANT DIRECTIVES]:\n${personalAssistant.customInstructions}\n`;
      }
      if (userKnowledge.length > 0) {
        const relevantKnowledge = queryKnowledgeGraph(userKnowledge, promptText, 3);
        if (relevantKnowledge.length > 0) {
          effectiveInstructions += formatKnowledgeForContext(relevantKnowledge);
        }
      }

      // On-Demand Cross-Chat Historical Memory Retrieval (ONLY when explicitly requested)
      if (isCrossChatRetrievalIntent(promptText)) {
        try {
          const crossQuery = extractCrossChatQuery(promptText);
          const remoteRes = await searchCrossChatHistory(crossQuery, sessionId || undefined, 5);
          if (remoteRes.success && remoteRes.results.length > 0) {
            effectiveInstructions += formatCrossChatContext(remoteRes.results);
          } else {
            const qTerms = crossQuery.toLowerCase().split(/\s+/).filter(w => w.length > 2);
            const localResults: any[] = [];

            // Search remote Firestore user sessions if signed in and local cache lacks hits
            if (isRegisteredFirebaseUser(user)) {
              for (const s of sessions.slice(0, 12)) {
                if (s.id === sessionId) continue;
                try {
                  const snap = await getDocs(query(collection(db, `sessions/${s.id}/messages`), orderBy('timestamp', 'desc')));
                  snap.docs.forEach((d) => {
                    const m = d.data() as Message;
                    const text = (m.content || '').toLowerCase();
                    if (qTerms.length === 0 || qTerms.some(t => text.includes(t))) {
                      localResults.push({
                        chatId: s.id,
                        chatTitle: s.title || 'Previous Chat',
                        messageId: d.id,
                        role: m.role,
                        content: (m.content || '').slice(0, 400),
                        timestamp: typeof m.timestamp === 'number' ? m.timestamp : Date.now(),
                        relevanceScore: 1,
                        matchedQuery: crossQuery
                      });
                    }
                  });
                } catch {}
              }
            }

            if (localResults.length === 0) {
              for (const s of sessions) {
                if (s.id === sessionId) continue;
                try {
                  const rawMsgs = localStorage.getItem(`infra_messages_${s.id}`);
                  if (!rawMsgs) continue;
                  const parsed: Message[] = JSON.parse(rawMsgs);
                  for (const m of parsed) {
                    const text = (m.content || '').toLowerCase();
                    if (qTerms.length === 0 || qTerms.some(t => text.includes(t))) {
                      localResults.push({
                        chatId: s.id,
                        chatTitle: s.title || 'Previous Chat',
                        messageId: m.id,
                        role: m.role,
                        content: m.content.slice(0, 400),
                        timestamp: typeof m.timestamp === 'number' ? m.timestamp : Date.now(),
                        relevanceScore: 1,
                        matchedQuery: crossQuery
                      });
                    }
                  }
                } catch {}
              }
            }
            if (localResults.length > 0) {
              effectiveInstructions += formatCrossChatContext(localResults.slice(0, 5));
            } else {
              effectiveInstructions += `\n\n[ON-DEMAND CROSS-CHAT HISTORICAL RETRIEVAL]: No matching messages were found across your previous conversations.\n`;
            }
          }
        } catch (crossErr) {
          console.warn("Cross-chat memory lookup note:", crossErr);
        }
      }

      const activeChatId = sessionId || 'default';
      const activeAgentId = multiAgentService.getAgentIdForChat(activeChatId);
      setActiveAgent(prev => prev ? { ...prev, status: 'executing' } : prev);

      const userDataPayload = {
        name: profileData.fullName || user?.displayName || (user?.email ? user.email.split('@')[0] : 'Friend'),
        location: settings.location?.shareWithAssistant ? settings.location : undefined,
        memories: settings.memory.enabled ? memories.map(m => ({ id: m.id, fact: m.memory, category: m.category })) : [],
        knowledge: userKnowledge,
        customInstructions: effectiveInstructions,
        assistantPersona: personalAssistant?.personality || 'intelligent',
        userPreferences
      };

      const stream = getChatResponseStream(
        promptText,
        historyMessages,
        modelType,
        turnAttachments,
        0.7,
        isSearchEnabled,
        idToken,
        settings.memory.enabled ? memories : [],
        effectiveInstructions,
        userDataPayload,
        activeChatId,
        activeAgentId,
        userPreferences,
        {
          composerMode,
          botId: activeBot.id,
          customBot: activeBot.isCustom
            ? {
                id: activeBot.id,
                name: activeBot.name,
                defaultModel: activeBot.defaultModel,
                systemDirective: activeBot.systemDirective || '',
                thinkHarder: activeBot.thinkHarder,
              }
            : undefined,
          thinkHarder: Boolean(assistantMessageTemplate.thinkHarder ?? thinkHarder),
          fastAnswers: Boolean(settings.general.fastAnswers),
          webSearchEnabled: isSearchEnabled,
          librarySearchEnabled: settings.plugins.librarySearch,
          providerPreference: settings.personalization.provider || 'auto',
          allowFallback: settings.personalization.allowFallback !== false,
          personalization: {
            ...settings.personalization,
            emojiFrequency:
              settings.personalization.emojiFrequency ||
              (settings.personalization.enableEmoji === false ? 'none' : 'medium'),
          },
          pluginPermissions: {
            ...settings.plugins,
            memoryEnabled: settings.memory.enabled,
          },
          signal: controller.signal
        }
      );

      let activeProvider: string | undefined;
      let activeModel: string | undefined;
      let activeModelTier: ModelType = normalizeClientModelType(assistantMessageTemplate.modelTier || modelType);
      const activeThinkHarder = Boolean(assistantMessageTemplate.thinkHarder ?? thinkHarder);
      let activeFallbackUsed = false;
      let activeFallbackFrom: string | undefined;
      let lastUpdateTime = Date.now();
      let wasAborted = false;
      let receivedError = false;

      const flushAccumulatedText = () => {
        if (!fullContent) return;
        setMessages(prev =>
          prev.map(m => m.id === assistantMessageId ? { ...m, content: fullContent, status: null, statusLabel: undefined } : m)
        );
        lastUpdateTime = Date.now();
      };

      const revealController = createStreamRevealController(flushAccumulatedText, FIRST_CHUNK_MIN_DELAY_MS);
      controller.signal.addEventListener('abort', () => revealController.cancel(), { once: true });

      for await (const chunk of stream) {
        if (chunk.type === 'aborted') {
          wasAborted = true;
          revealController.cancel();
          break;
        }
        if (chunk.type === 'error') {
          receivedError = true;
          revealController.cancel();
          const rawChunkMsg = typeof chunk.message === 'string' ? chunk.message : '';
          const errorMessageText =
            rawChunkMsg && !/gemini|openai|gpt-|google|\b(500|502|503|504|429)\b/i.test(rawChunkMsg)
              ? rawChunkMsg
              : "INFRA is temporarily busy. Your message is safe, and you can try again shortly.";
          const allowRetryFlag = chunk.canRetry !== false;
          const genTime = performance.now() - perfStart;
          setMessages(prev =>
            prev.map(m => m.id === assistantMessageId ? {
              ...m,
              content: errorMessageText,
              status: null,
              statusLabel: undefined,
              isError: true,
              canRetry: allowRetryFlag,
              generationTimeMs: genTime
            } : m)
          );
          if (isRegisteredFirebaseUser(user) && sessionId) {
            void persistMessageDoc(sessionId, assistantMessageId, {
              ...assistantMessageTemplate,
              content: errorMessageText,
              status: null,
              statusLabel: null,
              isError: true,
              canRetry: allowRetryFlag,
              generationTimeMs: genTime
            });
          }
          return;
        }

        if (chunk.type === 'status') {
          const nextStatus = chunk.status ?? null;
          const nextLabel = nextStatus?.text || chunk.label || undefined;
          setMessages(prev =>
            prev.map(m => m.id === assistantMessageId ? { ...m, status: nextStatus, statusLabel: nextLabel } : m)
          );
        } else if (chunk.type === 'provider' || chunk.type === 'meta') {
          activeProvider = chunk.provider || activeProvider;
          activeModel = chunk.model || activeModel;
          if (chunk.modelTier) activeModelTier = normalizeClientModelType(chunk.modelTier);
          if (chunk.fallbackUsed) activeFallbackUsed = true;
          if (typeof chunk.fallbackFrom === 'string' && chunk.fallbackFrom) activeFallbackFrom = chunk.fallbackFrom;
          setMessages(prev =>
            prev.map(m => m.id === assistantMessageId ? {
              ...m,
              provider: activeProvider,
              model: activeModel,
              modelTier: activeModelTier,
              thinkHarder: activeThinkHarder,
              fallbackUsed: activeFallbackUsed || m.fallbackUsed,
              fallbackFrom: activeFallbackFrom || m.fallbackFrom,
            } : m)
          );
        } else if (chunk.type === 'text' && chunk.content) {
          fullContent += chunk.content;
          if (isUserScrolledUp) {
            setUnreadCount(c => Math.max(1, c));
          }
          if (!revealController.isRevealed()) {
            revealController.notifyFirstContent();
          } else {
            const now = Date.now();
            if (now - lastUpdateTime > 16) {
              flushAccumulatedText();
            }
          }
        } else if (chunk.type === 'sources' && chunk.sources) {
          sourcesList.push(...chunk.sources);
          setMessages(prev =>
            prev.map(m => m.id === assistantMessageId ? { ...m, sources: [...sourcesList] } : m)
          );
        } else if (chunk.type === 'credits' && typeof chunk.credits === 'number') {
          setUserCredits(chunk.credits);
          if (typeof chunk.refillAt === 'number') {
            setCreditRefillAt(chunk.refillAt);
          }
        } else if (chunk.type === 'agent_state' && chunk.agent) {
          setActiveAgent(chunk.agent);
          multiAgentService.updateAgentTokens(chunk.agent.chatId, chunk.agent.tokensRemaining, chunk.agent.refillAt);
        }
      }

      if (fullContent.trim() && !wasAborted && !receivedError) {
        await revealController.waitUntilRevealed(controller.signal);
      } else {
        revealController.cancel();
      }

      const genTime = performance.now() - perfStart;
      const isEmptyStreamError = !wasAborted && !fullContent.trim();
      const finalDisplayContent = isEmptyStreamError
        ? 'INFRA is temporarily busy. Your message is safe, and you can try again shortly.'
        : fullContent || (wasAborted ? '_Generation stopped._' : '');
      setMessages(prev =>
        prev.map(m => m.id === assistantMessageId ? {
          ...m,
          content: finalDisplayContent,
          sources: [...sourcesList],
          status: null,
          statusLabel: undefined,
          isError: isEmptyStreamError,
          canRetry: isEmptyStreamError,
          provider: activeProvider || m.provider,
          model: activeModel || m.model,
          modelTier: activeModelTier,
          thinkHarder: activeThinkHarder,
          fallbackUsed: activeFallbackUsed || m.fallbackUsed,
          fallbackFrom: activeFallbackFrom || m.fallbackFrom,
          generationTimeMs: genTime
        } : m)
      );

      if (isRegisteredFirebaseUser(user) && sessionId && finalDisplayContent) {
        void persistMessageDoc(sessionId, assistantMessageId, {
          ...assistantMessageTemplate,
          content: finalDisplayContent,
          sources: sourcesList,
          statusLabel: null,
          isError: isEmptyStreamError,
          canRetry: isEmptyStreamError,
          provider: activeProvider || null,
          model: activeModel || null,
          modelTier: activeModelTier,
          thinkHarder: activeThinkHarder,
          generationTimeMs: genTime
        });
      }

      if (!wasAborted && !isEmptyStreamError && isRegisteredFirebaseUser(user) && fullContent && settings.memory.enabled && settings.memory.autoExtract) {
        runBackgroundMemoryExtraction(
          promptText,
          fullContent,
          user.uid,
          memories,
          idToken
        ).catch(e => console.warn("Background memory extraction error:", e));
      }

      if (!wasAborted && !isEmptyStreamError && isVoiceEnabled && fullContent) {
        void playVoiceResponse(fullContent);
      }
      if (!wasAborted && !isEmptyStreamError) {
        void NotificationService.fetchServerNotifications();
      }
    } catch (error: any) {
      if (error?.name === 'AbortError' || controller.signal.aborted) {
        setMessages(prev =>
          prev.map(m => m.id === assistantMessageId ? { ...m, status: null, statusLabel: undefined } : m)
        );
        return;
      }
      console.warn('Chat stream error:', error?.message || error);
      const genTime = performance.now() - perfStart;
      const rawErr = error?.message || "";
      const errorMessageText =
        rawErr && !/gemini|openai|gpt-|google|\b(500|502|503|504|429)\b/i.test(rawErr)
          ? rawErr
          : "INFRA is temporarily busy. Your message is safe, and you can try again shortly.";

      setMessages(prev =>
        prev.map(m => m.id === assistantMessageId ? {
          ...m,
          content: errorMessageText,
          status: null,
          statusLabel: undefined,
          isError: true,
          canRetry: true,
          generationTimeMs: genTime
        } : m)
      );

      if (isRegisteredFirebaseUser(user) && sessionId) {
        void persistMessageDoc(sessionId, assistantMessageId, {
          ...assistantMessageTemplate,
          content: errorMessageText,
          isError: true,
          canRetry: true,
          generationTimeMs: genTime
        });
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (activeStreamingMsgIdRef.current === assistantMessageId) {
        activeStreamingMsgIdRef.current = null;
      }
      isSendingRef.current = false;
      setIsLoading(false);
    }
  };

  // Stop active generation cleanly
  const handleStopGeneration = useCallback(() => {
    abortControllerRef.current?.abort();
    setIsLoading(false);
  }, []);

  // In-place Regenerate response (re-runs preceding user message without duplicating it)
  const handleRegenerate = useCallback((assistantMsgId?: string) => {
    if (isLoading || isSendingRef.current) return;
    const ordered = sortMessagesChronologically(messages);
    const targetIdx = assistantMsgId
      ? ordered.findIndex(m => m.id === assistantMsgId)
      : [...ordered].reverse().findIndex(m => m.role === 'assistant') >= 0
      ? ordered.length - 1 - [...ordered].reverse().findIndex(m => m.role === 'assistant')
      : -1;

    if (targetIdx <= 0) return;
    const targetAssistant = ordered[targetIdx];
    const precedingUser = ordered.slice(0, targetIdx).reverse().find(m => m.role === 'user');
    if (!precedingUser) return;
    isSendingRef.current = true;

    const historyBefore = ordered
      .slice(0, ordered.indexOf(precedingUser))
      .filter(m => !m.isError && m.content && m.content.trim().length > 0)
      .map(m => ({
        role: m.role,
        content: m.content
      }));
    const thinkingStatus = { icon: 'brain' as const, text: 'INFRA is thinking...' };
    const perfStart = performance.now();
    const resetAssistant: Message = {
      ...targetAssistant,
      content: '',
      isError: false,
      canRetry: false,
      sources: [],
      modelTier: normalizeClientModelType(modelType),
      thinkHarder,
      status: thinkingStatus,
      statusLabel: thinkingStatus.text,
      perfStartTime: perfStart,
      generationTimeMs: undefined,
    };

    setMessages(prev => prev.map(m => m.id === targetAssistant.id ? resetAssistant : m));
    void streamAssistantTurn({
      promptText: precedingUser.content,
      assistantMessageId: targetAssistant.id,
      assistantMessageTemplate: resetAssistant,
      historyMessages: historyBefore,
      turnAttachments: precedingUser.attachments || [],
      sessionId: currentSessionId,
      perfStart,
    });
  }, [isLoading, messages, currentSessionId, modelType, thinkHarder]);

  // Inline Edit User Message & Re-send from that turn
  const handleEditUserMessage = useCallback((userMsgId: string, newContent: string) => {
    if (isLoading || isSendingRef.current) return;
    const ordered = sortMessagesChronologically(messages);
    const userIdx = ordered.findIndex(m => m.id === userMsgId);
    if (userIdx === -1) return;
    isSendingRef.current = true;

    const targetUser = ordered[userIdx];
    const updatedUser: Message = {
      ...targetUser,
      content: newContent,
    };
    const priorHistory = ordered
      .slice(0, userIdx)
      .filter(m => !m.isError && m.content && m.content.trim().length > 0)
      .map(m => ({
        role: m.role,
        content: m.content
      }));
    const thinkingStatus = { icon: 'brain' as const, text: 'INFRA is thinking...' };
    const perfStart = performance.now();
    const newAssistantId = `assistant-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
    const newAssistant: Message = {
      id: newAssistantId,
      role: 'assistant',
      content: '',
      timestamp: getMessageTimestamp(targetUser) + 50,
      perfStartTime: perfStart,
      sources: [],
      modelTier: normalizeClientModelType(modelType),
      thinkHarder,
      status: thinkingStatus,
      statusLabel: thinkingStatus.text,
    };

    const truncated = [...ordered.slice(0, userIdx), updatedUser, newAssistant];
    setMessages(truncated);

    if (isRegisteredFirebaseUser(user) && currentSessionId) {
      void persistMessageDoc(currentSessionId, updatedUser.id, updatedUser);
    }

    void streamAssistantTurn({
      promptText: newContent,
      assistantMessageId: newAssistantId,
      assistantMessageTemplate: newAssistant,
      historyMessages: priorHistory,
      turnAttachments: updatedUser.attachments || [],
      sessionId: currentSessionId,
      perfStart,
    });
  }, [isLoading, messages, currentSessionId, user, modelType, thinkHarder]);

  // Retry failed response in-place
  const handleRetry = useCallback((assistantMsgId: string) => {
    handleRegenerate(assistantMsgId);
  }, [handleRegenerate]);

  // Package code snippet or project into validated ZIP archive via backend
  const handlePackageCodeAsZip = async (code: string, language: string = 'html') => {
    try {
      showToast('Creating verified ZIP archive...', 'info');
      const extMap: Record<string, string> = {
        html: 'index.html',
        htm: 'index.html',
        javascript: 'index.js',
        js: 'index.js',
        typescript: 'index.ts',
        ts: 'index.ts',
        tsx: 'App.tsx',
        python: 'main.py',
        py: 'main.py',
        css: 'styles.css',
        json: 'data.json',
        markdown: 'README.md',
        md: 'README.md'
      };
      const entryFile = extMap[language.toLowerCase()] || 'snippet.txt';
      const projectName = currentSessionId ? `infra-export-${String(currentSessionId).slice(-6)}` : 'infra-project';

      const { authFetch, getFreshIdToken } = await import('./lib/authFetch');
      const idToken = await getFreshIdToken({ fallbackUser: user });
      if (!idToken) {
        showToast('Sign in required to export ZIP archives.', 'error');
        return;
      }

      const res = await authFetch('/api/export/zip', {
        method: 'POST',
        json: true,
        fallbackUser: user,
        skipIfUnauthenticated: true,
        body: JSON.stringify({
          projectName,
          files: [
            { path: entryFile, content: code },
            {
              path: 'README.md',
              content: `# ${projectName}\n\nExported from INFRA Workspace (${new Date().toISOString()}).\nPrimary file: \`${entryFile}\`\n`
            }
          ]
        })
      });
      const data = await res.json();
      if (!res.ok || !data.export) {
        showToast(data.error || 'Failed to package ZIP archive.', 'error');
        return;
      }

      const zipMsg: Message = {
        id: `assistant-zip-${Date.now()}`,
        role: 'assistant',
        content: `Verified ZIP archive packaged with SHA-256 checksum.`,
        timestamp: Date.now(),
        zipExport: {
          metadata: data.export,
          downloadUrl: data.downloadUrl
        }
      };
      setMessages(prev => sortMessagesChronologically([...prev, zipMsg]));
      showToast('ZIP verified and ready to download!', 'success');
    } catch (err: any) {
      showToast(err?.message || 'ZIP export error.', 'error');
    }
  };

  // Summarize whole chat
  const handleSummarizeChat = async () => {
    if (messages.length === 0 || isSummarizing) return;
    setIsSummarizing(true);
    try {
      const fullText = messages.map(m => `${m.role === 'user' ? 'User' : 'INFRA'}: ${m.content}`).join('\n\n');
      const summary = await summarizeContent(fullText);
      await handleSend(`Please provide the following conversation summary in the chat:\n\n${summary}`);
    } catch (err: any) {
      showToast(err.message || 'Failed to summarize conversation', 'error');
    } finally {
      setIsSummarizing(false);
    }
  };

  // Summarize single message
  const handleSummarizeMessage = async (content: string) => {
    await handleSend(`Please summarize this key point:\n\n"${content.slice(0, 800)}"`);
  };

  // Quick Action Buttons
  const handleAction = (action: string) => {
    if (action === 'Deep Research' || action === 'Web Research') {
      setComposerMode('deep_research');
      setInput('Search the live web and provide an in-depth research summary on: ');
    } else if (action === 'Code & Game Dev') {
      setComposerMode('building_workflow');
      setInput('Build a complete, playable 3D Three.js or 2D HTML5 Canvas game with score tracking and smooth controls.');
    } else if (action === 'Analyze Document') {
      setInput('Please analyze this uploaded file or image and summarize the key insights and actionable takeaways.');
    } else {
      setInput(action);
    }
  };

  // Save Notebook snippet
  const handleSaveSnippet = async (text: string, color: SnippetColor = 'amber', tag?: string, note?: string) => {
    if (!text.trim() || !user?.uid) return;
    const currentSession = sessions.find(s => s.id === currentSessionId);
    const newSnippetData = {
      userId: user.uid,
      text: text.trim(),
      color,
      tag: tag?.trim() || undefined,
      note: note?.trim() || undefined,
      sessionId: currentSessionId || undefined,
      sessionTitle: currentSession?.title || 'Quick Chat',
      createdAt: Date.now()
    };

    if (isRegisteredFirebaseUser(user)) {
      try {
        const docRef = await addDoc(collection(db, 'notebook'), newSnippetData);
        const createdSnippet: NotebookSnippet = { id: docRef.id, ...newSnippetData };
        setNotebookSnippets(prev => [createdSnippet, ...prev.filter(s => s.id !== docRef.id)]);
      } catch (err) {
        const fallbackSnippet: NotebookSnippet = { id: `snippet-${Date.now()}`, ...newSnippetData };
        setNotebookSnippets(prev => {
          const updated = [fallbackSnippet, ...prev];
          localStorage.setItem('infra_notebook_snippets', JSON.stringify(updated));
          return updated;
        });
      }
    } else {
      const fallbackSnippet: NotebookSnippet = { id: `snippet-${Date.now()}`, ...newSnippetData };
      setNotebookSnippets(prev => {
        const updated = [fallbackSnippet, ...prev];
        localStorage.setItem('infra_notebook_snippets', JSON.stringify(updated));
        return updated;
      });
    }
  };

  const handleDeleteSnippet = async (snippetId: string) => {
    if (isRegisteredFirebaseUser(user)) {
      try {
        await deleteDoc(doc(db, 'notebook', snippetId));
      } catch (err) {}
    }
    setNotebookSnippets(prev => {
      const updated = prev.filter(s => s.id !== snippetId);
      localStorage.setItem('infra_notebook_snippets', JSON.stringify(updated));
      return updated;
    });
  };

  const handleUpdateSnippet = async (snippetId: string, updates: Partial<NotebookSnippet>) => {
    if (isRegisteredFirebaseUser(user)) {
      try {
        await setDoc(doc(db, 'notebook', snippetId), updates, { merge: true });
      } catch (err) {}
    }
    setNotebookSnippets(prev => {
      const updated = prev.map(s => s.id === snippetId ? { ...s, ...updates } : s);
      localStorage.setItem('infra_notebook_snippets', JSON.stringify(updated));
      return updated;
    });
  };

  const handleTextSelection = () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return;
    const text = selection.toString().trim();
    if (text.length > 2) {
      try {
        const range = selection.getRangeAt(0);
        const rect = range.getBoundingClientRect();
        if (rect && rect.width > 0) {
          setSelectedSnippetText(text);
          setFloatingMenuPos({
            x: rect.left + rect.width / 2,
            y: rect.top
          });
        }
      } catch (e) {}
    }
  };

  // Helper to detect runnable code (HTML, JS Canvas games)
  const isCodeRunnable = (lang: string = '', code: string = '') => {
    const cleanLang = lang.toLowerCase();
    return cleanLang === 'html' || cleanLang === 'javascript' || cleanLang === 'js' || code.includes('<canvas') || code.includes('requestAnimationFrame');
  };

  const handleRunCode = useCallback((code: string, lang: string = 'html') => {
    setCodeSandboxData({
      isOpen: true,
      code,
      language: lang,
      title: 'Interactive Code & Game Runner'
    });
  }, []);

  const handleCameraCaptureFile = useCallback(async (file: File) => {
    try {
      const result = await processUploadedFile(file);
      if (result.error || !result.attachment) {
        const errMsg = result.error || 'Failed to process captured photo.';
        showToast(errMsg, 'error');
        throw new Error(errMsg);
      }
      const uploadRec = await infCloudService.enqueueUpload(file, {
        sessionId: currentSessionId || undefined,
      });
      const attachment: Attachment = {
        ...result.attachment,
        cloudFileId: uploadRec.id,
        storagePath: uploadRec.storagePath,
        downloadUrl: uploadRec.downloadUrl,
        sizeBytes: file.size,
      };
      setAttachments((prev) => [...prev, attachment]);
      showToast('Photo attached from camera.', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Failed to attach camera capture.', 'error');
      throw err;
    }
  }, [currentSessionId]);

  if (legalPage) {
    return (
      <LegalPages
        activePage={legalPage}
        onNavigate={(page) => navigateLegal(page)}
        onBack={() => navigateLegal(null)}
      />
    );
  }

  if (isAuthChecking) {
    return <SplashScreen />;
  }

  if (!user) {
    return (
      <AuthScreen
        externalError={authBlockedError}
        onOpenLegal={navigateLegal}
      />
    );
  }

  const usesPasswordAuth = Boolean(user?.providerData?.some((p: any) => p.providerId === 'password'));
  const isEmailVerified = Boolean(auth.currentUser?.emailVerified ?? user?.emailVerified);
  if (usesPasswordAuth && !isEmailVerified) {
    return (
      <EmailVerificationScreen
        user={user}
        onOpenLegal={navigateLegal}
        onVerified={() => {
          setAuthRefreshTick((t) => t + 1);
          showToast('Email verified! Welcome to INFRA.', 'success');
        }}
      />
    );
  }

  const currentSession = sessions.find(s => s.id === currentSessionId);
  const currentSessionTitle = currentSession?.title || 'New Conversation';

  return (
    <div className="flex h-screen bg-[#000000] text-white overflow-hidden font-sans select-text relative">
      {/* Dynamic Background */}
      <LiquidBackground imageUrl={appBackground} />

      {/* Non-blocking Toast Banner */}
      <AnimatePresence>
        {toastBanner && (
          <motion.div
            initial={{ opacity: 0, y: -16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -16 }}
            className={cn(
              "fixed top-4 left-1/2 -translate-x-1/2 z-[150] px-4 py-2 rounded-full border text-xs font-semibold shadow-2xl flex items-center gap-2",
              toastBanner.type === 'error'
                ? 'bg-red-950/90 border-red-500/40 text-red-200'
                : toastBanner.type === 'success'
                ? 'bg-emerald-950/90 border-emerald-500/40 text-emerald-200'
                : 'bg-[#141416] border-white/15 text-white'
            )}
          >
            <span>{toastBanner.message}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Sidebar */}
      <Sidebar 
        isOpen={isSidebarOpen}
        onClose={() => setIsSidebarOpen(false)}
        sessions={sessions}
        currentSessionId={currentSessionId}
        onSwitchSession={handleSwitchSession}
        onNewChat={handleNewChat}
        onDeleteSession={handleDeleteSession}
        onOpenProfile={() => openSettingsAt('account')}
        onOpenBackground={() => setIsBackgroundModalOpen(true)}
        onOpenHelp={() => setIsHelpModalOpen(true)}
        onOpenNotebook={() => setIsNotebookOpen(true)}
        notebookCount={notebookSnippets.length}
        onOpenBots={() => setIsBotsModalOpen(true)}
        activeBotName={activeBot.shortName}
        onAction={handleAction}
        user={user}
      />

      {/* Main Area */}
      <main className="flex-1 flex flex-col h-full relative z-10 min-w-0">
        <Header 
          setIsSidebarOpen={setIsSidebarOpen}
          isSidebarOpen={isSidebarOpen}
          modelType={modelType}
          setModelType={setModelType}
          isModelMenuOpen={isModelMenuOpen}
          setIsModelMenuOpen={setIsModelMenuOpen}
          handleSummarizeChat={handleSummarizeChat}
          isSummarizing={isSummarizing}
          messages={messages}
          currentSessionTitle={currentSessionTitle}
          setIsProfileModalOpen={(open) => open ? openSettingsAt('menu') : setIsProfileModalOpen(false)}
          onOpenNotifications={() => openSettingsAt('notifications')}
          profileData={profileData}
          onOpenNotebook={() => setIsNotebookOpen(true)}
          notebookCount={notebookSnippets.length}
          userCredits={userCredits}
          onOpenTopUp={() => setIsTopUpModalOpen(true)}
          onOpenWorkspace={() => setIsWorkspaceOpen(true)}
          onOpenMasterControl={() => setIsMasterControlOpen(true)}
          isOwner={isSystemOwner}
          activeAgent={activeAgent}
          onOpenBots={() => setIsBotsModalOpen(true)}
          activeBot={activeBot}
        />

        {/* Warning notification when user's credit balance drops below 20 credits, suggesting a top-up */}
        <AnimatePresence>
          {userCredits < 20 && !isLowCreditDismissed && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              className="overflow-hidden bg-gradient-to-r from-amber-500/15 via-orange-500/15 to-amber-500/10 border-b border-amber-500/30 backdrop-blur-md px-3 sm:px-6 py-2.5 z-20 shadow-md shrink-0"
            >
              <div className="max-w-4xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="p-1 rounded-lg bg-amber-500/20 text-amber-300 shrink-0">
                    <AlertTriangle size={15} />
                  </div>
                  <div className="text-white/90">
                    {userCredits <= 0 ? (
                      <>
                        <span className="font-bold text-amber-300 mr-1.5">Credits Exhausted:</span>
                        <span>
                          Your INFRA credits are exhausted.
                          {refillCountdownText ? (
                            <> Your next refill is in <strong className="text-amber-200 font-mono font-bold">{refillCountdownText}</strong>.</>
                          ) : null}
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="font-bold text-amber-300 mr-1.5">Low Balance Warning:</span>
                        <span>You have only <strong className="text-amber-200 font-mono font-bold">{userCredits} credit{userCredits === 1 ? '' : 's'}</strong> remaining. Top up your balance to continue uninterrupted.</span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                  <button
                    onClick={() => setIsTopUpModalOpen(true)}
                    className="px-3.5 py-1.5 rounded-full bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-black font-bold text-xs transition-all shadow-sm flex items-center gap-1.5 cursor-pointer"
                  >
                    <Zap size={13} className="fill-black" />
                    <span>Top Up Now</span>
                  </button>
                  <button
                    onClick={() => setIsLowCreditDismissed(true)}
                    className="p-1 hover:bg-white/10 rounded-full text-white/50 hover:text-white transition-colors cursor-pointer"
                    title="Dismiss warning for this session"
                  >
                    <X size={15} />
                  </button>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Messages Stream View */}
        <div 
          ref={scrollContainerRef}
          onScroll={handleChatScroll}
          onMouseUp={handleTextSelection}
          onTouchEnd={handleTextSelection}
          className="flex-1 overflow-y-auto px-3 sm:px-6 custom-scrollbar bg-[#000000] relative"
        >
          <div className="max-w-3xl mx-auto py-6">
            {displayMessages.length === 0 ? (
              <BotLauncherView
                userName={
                  (profileData?.fullName && profileData.fullName !== 'Explorer'
                    ? profileData.fullName
                    : '') ||
                  user?.displayName ||
                  user?.email?.split('@')[0] ||
                  profileData?.fullName ||
                  ''
                }
              />
            ) : (
              <div className="space-y-6">
                {isVirtualized && (
                  <div className="flex justify-center mb-6">
                    <button
                      onClick={() => setMaxVisibleMessages(prev => prev + 30)}
                      className="px-4 py-2.5 rounded-full bg-[#1A1A1E] hover:bg-[#25252A] border border-[#3E3E44] text-xs font-semibold text-[#c4c7c5] hover:text-white transition-all cursor-pointer shadow-md min-h-[44px] flex items-center gap-2"
                    >
                      <RotateCw size={14} className="text-[#4285f4]" />
                      <span>Load earlier messages ({virtualStartIndex} hidden)</span>
                    </button>
                  </div>
                )}
                {renderedMessages.map((msg, rIdx) => {
                  const mIdx = virtualStartIndex + rIdx;
                  const isLastAssistantStreaming =
                    isLoading && msg.role === 'assistant' && mIdx === displayMessages.length - 1;
                  return (
                    <ChatMessageItem
                      key={msg.id ? `msg-${msg.id}` : `msg-idx-${mIdx}`}
                      msg={msg}
                      isStreaming={isLastAssistantStreaming}
                      isBusy={isLoading}
                      currentSessionId={currentSessionId}
                      userAvatar={profileData.avatar}
                      onRetry={handleRetry}
                      onRegenerate={handleRegenerate}
                      onEditUserMessage={handleEditUserMessage}
                      onReaction={handleReaction}
                      onSaveSnippet={(text, color, tag) => handleSaveSnippet(text, color, tag)}
                      onOpenNotebook={() => setIsNotebookOpen(true)}
                      onPlayVoice={playVoiceResponse}
                      onSummarizeMessage={handleSummarizeMessage}
                      onSendAction={(act) => handleSend(act)}
                      onRunCode={handleRunCode}
                      onDownloadMinecraftExport={handleDownloadMinecraftExport}
                      onPackageCodeAsZip={handlePackageCodeAsZip}
                      isCodeRunnable={isCodeRunnable}
                    />
                  );
                })}

                <div ref={messagesEndRef} />
              </div>
            )}
          </div>
        </div>

        {/* Floating Scroll to Latest button when user scrolled up */}
        <AnimatePresence>
          {isUserScrolledUp && displayMessages.length > 0 && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 10 }}
              className="absolute bottom-24 left-1/2 -translate-x-1/2 z-30"
            >
              <button
                type="button"
                onClick={() => scrollToLatest('smooth')}
                className="px-3.5 py-1.5 rounded-full bg-[#141416] border border-white/15 hover:border-white/30 text-xs font-semibold text-white shadow-xl flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowDown size={13} className="text-[#4285f4]" />
                <span>{unreadCount > 0 ? 'New output · Scroll to latest' : 'Scroll to latest'}</span>
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Floating Highlight Menu for Notebook */}
        {floatingMenuPos && (
          <HighlightFloatingMenu 
            position={floatingMenuPos}
            selectedText={selectedSnippetText}
            onSave={(text, color, tag, note) => {
              handleSaveSnippet(text, color, tag, note);
              setFloatingMenuPos(null);
            }}
            onClose={() => setFloatingMenuPos(null)}
          />
        )}

        {/* Active INFCLOUD Resumable Upload Queue Bar (renders null when idle) */}
        <UploadQueueBar
          items={uploadItems}
          onCancel={(id) => void infCloudService.cancelUpload(id)}
          onRetry={(id) => infCloudService.retryUpload(id)}
          onTogglePause={(id) => infCloudService.togglePauseUpload(id)}
        />

        {/* Input Bar — Adaptive Multiline Composer */}
        <InputBar 
          input={input}
          setInput={setInput}
          handleSend={handleSend}
          isLoading={isLoading}
          attachments={attachments}
          setAttachments={setAttachments}
          isToolsMenuOpen={isToolsMenuOpen}
          setIsToolsMenuOpen={setIsToolsMenuOpen}
          isSearchEnabled={isSearchEnabled}
          setIsSearchEnabled={setIsSearchEnabled}
          thinkHarder={thinkHarder}
          setThinkHarder={setThinkHarder}
          composerMode={composerMode}
          setComposerMode={setComposerMode}
          onOpenCamera={() => setIsCameraOpen(true)}
          onOpenPlugins={() => setIsPluginsModalOpen(true)}
          enterSendsMessage={settings.general.enterSendsMessage}
          currentSessionId={currentSessionId}
          onOpenLiveVoice={() => setIsLiveVoiceOpen(true)}
          onStop={handleStopGeneration}
          onError={(msg) => showToast(msg, 'error')}
          activeBot={activeBot}
          onResetBot={() => handleSelectBot(INFRA_BOT_CATALOG[0])}
        />
      </main>

      {/* Modals */}
      <CodePreviewModal 
        isOpen={codeSandboxData.isOpen}
        onClose={() => setCodeSandboxData(prev => ({ ...prev, isOpen: false }))}
        code={codeSandboxData.code}
        language={codeSandboxData.language}
        title={codeSandboxData.title}
        onPackageZip={handlePackageCodeAsZip}
      />

      <NotebookModal 
        isOpen={isNotebookOpen}
        onClose={() => setIsNotebookOpen(false)}
        snippets={notebookSnippets}
        onDeleteSnippet={handleDeleteSnippet}
        onUpdateSnippet={handleUpdateSnippet}
        onSendToChat={(snippetText) => {
          setIsNotebookOpen(false);
          handleSend(`Regarding this note from my notebook:\n\n"${snippetText}"\n\n`);
        }}
      />

      <HelpModal 
        isOpen={isHelpModalOpen}
        onClose={() => setIsHelpModalOpen(false)}
      />

      <BackgroundSettingsModal 
        isOpen={isBackgroundModalOpen}
        onClose={() => setIsBackgroundModalOpen(false)}
        currentBackground={appBackground}
        onSelect={(url) => {
          setAppBackground(url);
          setIsBackgroundModalOpen(false);
        }}
        gallery={curatedBackgrounds}
      />

      <SettingsView 
        isOpen={isProfileModalOpen}
        onClose={() => setIsProfileModalOpen(false)}
        initialPage={settingsInitialPage}
        user={user}
        profileData={profileData}
        setProfileData={setProfileData}
        memories={memories}
        onDeleteMemory={handleDeleteMemory}
        onClearAllMemories={handleClearAllMemories}
        sessions={sessions}
        onClearAllSessions={async () => {
          for (const s of sessions) {
            await handleDeleteSession(s.id);
          }
          setSessions([]);
        }}
        userCredits={userCredits}
        onOpenTopUp={() => setIsTopUpModalOpen(true)}
        isGuest={false}
        onOpenWorkspace={() => {
          setIsProfileModalOpen(false);
          setIsWorkspaceOpen(true);
        }}
        onOpenLegal={(page) => {
          setIsProfileModalOpen(false);
          navigateLegal(page);
        }}
        onSignOut={async () => {
          NotificationService.resetLocalFeed();
          setUser(null);
          clearWorkspaceTokens();
          await signOut(auth).catch(() => {});
          setIsProfileModalOpen(false);
        }}
      />

      <CameraCaptureModal
        isOpen={isCameraOpen}
        onClose={() => setIsCameraOpen(false)}
        onCaptureFile={handleCameraCaptureFile}
      />

      <ChatPluginsModal
        isOpen={isPluginsModalOpen}
        onClose={() => setIsPluginsModalOpen(false)}
        settings={settings}
        onUpdatePluginSetting={(patch) => {
          void updateRemoteSettingsCategory(user.uid, 'plugins', patch).then((updated) => {
            setSettings(updated);
          });
        }}
      />

      <CloudConsole 
        isOpen={isCloudConsoleOpen}
        onClose={() => setIsCloudConsoleOpen(false)}
      />

      <CreditTopUpModal 
        isOpen={isTopUpModalOpen}
        onClose={() => setIsTopUpModalOpen(false)}
        userCredits={userCredits}
        onTopUpSuccess={(newCredits) => {
          setUserCredits(newCredits);
          setIsLowCreditDismissed(false);
        }}
        user={user}
      />

      {/* INFRA Workspace — File Explorer, DevTools, Git & Agent IDE */}
      {isWorkspaceOpen && user && (
        <PrivateWorkspaceDrawer
          assistant={personalAssistant}
          userId={user.uid}
          isGuest={false}
          onClose={() => setIsWorkspaceOpen(false)}
          onUpdateAssistant={(updated) => setPersonalAssistant(updated)}
        />
      )}

      {/* Owner Operations & Security Telemetry Dashboard (server-verified owner only) */}
      {isMasterControlOpen && isSystemOwner && (
        <OwnerDashboardModal
          onClose={() => setIsMasterControlOpen(false)}
        />
      )}

      {/* INFRA Real-Time Live AI Voice Modal */}
      <InfraLiveVoiceModal
        isOpen={isLiveVoiceOpen}
        onClose={() => setIsLiveVoiceOpen(false)}
        userDisplayName={profileData?.fullName}
        strictTeenMode={sessionPolicyMode === 'teen'}
      />

      {/* INFRA Specialist Bots Directory & Custom Bot Builder */}
      <BotsDirectoryModal
        isOpen={isBotsModalOpen}
        onClose={() => setIsBotsModalOpen(false)}
        bots={allBots}
        activeBotId={activeBot.id}
        onSelectBot={handleSelectBot}
        onCreateCustomBot={handleCreateCustomBot}
        onDeleteCustomBot={handleDeleteCustomBot}
      />
    </div>
  );
}

export default App;

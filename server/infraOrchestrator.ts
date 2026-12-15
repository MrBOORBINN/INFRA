import {
  compileInfraSystemInstruction,
  EmojiFrequency,
  enforceEmojiPolicy,
  InfraLanguage,
  InfraModelMode,
  normalizeEmojiFrequency,
  normalizeModelMode,
  normalizeProviderPreference,
  ProviderPreference,
  ResponseLength,
  AiStyle,
} from './infraConfig';
import {
  ComposerMode,
  executeInfraModel,
  hasAnyProviderKeyConfigured,
  InfraExecutionResult,
} from './aiProviders';
import { isCodingWorkflowPrompt } from './modelRegistry';
import { CustomBotPayload, resolveActiveInfraBot } from './infraBots';
import {
  analyzeAgentIntent,
  buildVerifiedToolContextBlock,
  cleanSearchQuery,
  processDocumentAttachments,
  runAgentSandboxCodeCheck,
} from './agentOrchestrator';
import { compareWebSources, fetchSafeWebPage } from './webResearch';
import { extractYouTubeIdentifiers, researchYouTube, lookupInstagram } from './socialIntegrations';
import { executeInfraPlugin, InfraPluginPermissions } from './infraPlugins';
import { executeIntegrationQuery } from './integrationsHub';
import { isSystemOwnerEmail } from './httpSecurity';
import {
  acquireRequestIdempotencySlot,
  completeRequestIdempotencySlot,
  releaseWalletCreditTransaction,
  reserveWalletCreditTransaction,
  settleWalletCreditTransaction,
} from './creditStore';
import { searchUserLibrary } from './libraryService';
import { detectAndApplyMemoryCommand } from './personalizationService';
import { evaluateInputSafety, evaluateOutputSafety, redactSecrets } from './safetyEngine';
import { compressToolOutput, optimizeConversationContext } from './engines/tokenOptimizer';
import { classifySearchIntent } from '../src/utils/searchIntent';
import { determineTaskStatusSteps, isSimpleGreetingOrCasual, SUPPORTED_STATUS_MAP, StatusIconKey } from '../src/utils/statusIndicators';
import { formatMemoriesForContext, Memory, rankMemories } from '../src/services/memoryEngine';

export interface InfraPipelineRequest {
  uid: string;
  email?: string | null;
  emailVerified?: boolean;
  isAnonymous?: boolean;
  idToken?: string;
  requestId?: string;
  creditsOverride?: number;
  isTeen: boolean;
  message: string;
  history: Array<{ role: 'user' | 'assistant' | 'model'; content: string }>;
  attachments?: any[];
  memories?: Memory[];
  customSystemInstructions?: string;
  userData?: Record<string, any>;
  chatId?: string;
  modelType?: string;
  botId?: string;
  customBot?: CustomBotPayload;
  thinkHarder?: boolean;
  providerPreference?: string;
  allowFallback?: boolean;
  composerMode?: string;
  fastAnswers?: boolean;
  webSearchEnabled?: boolean;
  librarySearchEnabled?: boolean;
  personalization?: {
    aiStyle?: AiStyle;
    language?: InfraLanguage;
    responseLength?: ResponseLength;
    emojiFrequency?: EmojiFrequency;
    enableEmoji?: boolean;
    codeFirst?: boolean;
  };
  pluginPermissions?: InfraPluginPermissions;
  crossChatSearchFn?: (query: string) => Array<{ chatId: string; chatTitle: string; role: string; content: string }>;
  abortSignal?: AbortSignal;
  emit: (event: Record<string, any>) => void;
}

export interface InfraPipelineResponse {
  handledEarly?: boolean;
  reply: string;
  executionResult?: InfraExecutionResult;
  creditsRemaining?: number;
  creditsCharged?: number;
  refillAt?: number;
}

function extractBase64Image(att: any): { mimeType: string; data: string } | null {
  const raw = typeof att?.data === 'string' ? att.data : typeof att?.url === 'string' ? att.url : '';
  if (!raw) return null;
  if (raw.startsWith('data:')) {
    const match = /^data:([^;]+);base64,(.+)$/i.exec(raw);
    if (match) return { mimeType: match[1], data: match[2] };
  }
  if (!raw.startsWith('http') && raw.length > 32) {
    return {
      mimeType: typeof att?.mimeType === 'string' && att.mimeType.startsWith('image/') ? att.mimeType : 'image/png',
      data: raw,
    };
  }
  return null;
}

function detectInstagramTarget(text: string): string | null {
  const urlM = /https?:\/\/(?:www\.)?instagram\.com\/([a-zA-Z0-9._]{2,35})/i.exec(text);
  if (urlM) return urlM[1];
  if (/\b(instagram|insta|ig)\b/i.test(text)) {
    const handleM = /@([a-zA-Z0-9._]{2,35})/.exec(text);
    if (handleM) return handleM[1];
  }
  return null;
}

export function parseAtCommandDirective(rawMessage: string): {
  detectedMode?: ComposerMode;
  strippedMessage: string;
} {
  const m = /^@(thinking|deep[-_]?research|research|study|github|infra)\b(?:\s+([\s\S]*))?$/i.exec(rawMessage.trim());
  if (!m) {
    return { strippedMessage: rawMessage };
  }
  const cmd = m[1].toLowerCase().replace(/-/g, '_');
  const rest = (m[2] || '').trim();
  let detectedMode: ComposerMode = 'standard';
  if (cmd === 'thinking') detectedMode = 'reasoning';
  else if (cmd === 'research' || cmd === 'deep_research') detectedMode = 'deep_research';
  else if (cmd === 'study') detectedMode = 'study';
  else if (cmd === 'github') detectedMode = 'github';
  else if (cmd === 'infra') detectedMode = 'standard';
  return {
    detectedMode,
    strippedMessage: rest || rawMessage.trim(),
  };
}

export function extractGitHubRepoTarget(text: string, allowShorthand: boolean = false): { owner: string; repo: string } | null {
  const urlMatch = /https?:\/\/github\.com\/([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+?)(?:\.git|\/[^\s]*)?(?=[\s),]|$)/i.exec(text);
  const shorthandMatch = !urlMatch && allowShorthand
    ? /\b([a-zA-Z0-9][a-zA-Z0-9_.-]{0,38})\/([a-zA-Z0-9_.-]{1,100})(?=[\s),]|$)/.exec(text)
    : null;
  const match = urlMatch || shorthandMatch;
  if (!match) return null;
  const owner = match[1];
  const repo = match[2].replace(/\.git$/i, '');
  if (!owner || !repo || ['features', 'topics', 'explore', 'settings', 'orgs', 'marketplace'].includes(owner.toLowerCase())) {
    return null;
  }
  return { owner, repo };
}

async function fetchPublicGitHubRepoSummary(
  owner: string,
  repo: string,
  abortSignal?: AbortSignal
): Promise<{
  ok: boolean;
  contextText?: string;
  source?: { title: string; url: string };
}> {
  try {
    const headers = {
      Accept: 'application/vnd.github.v3+json',
      'User-Agent': 'INFRA-Workspace/1.0',
    };
    const combinedSignal = abortSignal
      ? AbortSignal.any([abortSignal, AbortSignal.timeout(5000)])
      : AbortSignal.timeout(5000);
    const repoRes = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
      headers,
      signal: combinedSignal,
    });
    if (!repoRes.ok) {
      return { ok: false };
    }
    const info: any = await repoRes.json();
    const contentsRes = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents`, {
      headers,
      signal: AbortSignal.timeout(4000),
    }).catch(() => null);
    const contentsJson: any = contentsRes && contentsRes.ok ? await contentsRes.json().catch(() => []) : [];
    const topFiles = Array.isArray(contentsJson)
      ? contentsJson.slice(0, 25).map((item: any) => `${item.type === 'dir' ? '[dir] ' : ''}${item.name}`)
      : [];

    const readmeRes = await fetch(`https://api.github.com/repos/${owner}/${repo}/readme`, {
      headers: { ...headers, Accept: 'application/vnd.github.raw+json' },
      signal: AbortSignal.timeout(4000),
    }).catch(() => null);
    const readmeText =
      readmeRes && readmeRes.ok
        ? (await readmeRes.text().catch(() => '')).slice(0, 1800)
        : '';

    const lines = [
      `[GITHUB REPOSITORY CONTEXT: ${info.full_name}]`,
      `URL: ${info.html_url}`,
      `Description: ${info.description || 'None provided'}`,
      `Language: ${info.language || 'Unknown'} | Stars: ${info.stargazers_count ?? 0} | Forks: ${info.forks_count ?? 0} | Open Issues: ${info.open_issues_count ?? 0} | Default Branch: ${info.default_branch || 'main'}`,
      topFiles.length > 0 ? `Top-Level Files: ${topFiles.join(', ')}` : '',
      readmeText ? `README Excerpt:\n${readmeText}` : '',
    ].filter(Boolean);

    return {
      ok: true,
      contextText: lines.join('\n'),
      source: { title: `GitHub · ${info.full_name}`, url: info.html_url },
    };
  } catch {
    return { ok: false };
  }
}

export async function runInfraChatPipeline(req: InfraPipelineRequest): Promise<InfraPipelineResponse> {
  const {
    uid,
    email,
    emailVerified = false,
    isAnonymous = false,
    idToken,
    requestId,
    isTeen,
    message,
    history,
    attachments = [],
    memories = [],
    customSystemInstructions = '',
    userData = {},
    chatId,
    composerMode = 'standard',
    fastAnswers = false,
    webSearchEnabled = true,
    librarySearchEnabled = true,
    personalization = {},
    pluginPermissions = {},
    crossChatSearchFn,
    abortSignal,
    emit,
  } = req;

  const normalizedRequestId =
    (requestId && requestId.trim()) ||
    `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  const atParsed = parseAtCommandDirective(message);
  const effectivePrompt = atParsed.strippedMessage;

  const activeBot = resolveActiveInfraBot({ botId: req.botId, customBot: req.customBot });
  const rawModelRequested = (req.modelType || activeBot?.defaultModel || '').trim().toLowerCase();
  const modelMode: InfraModelMode = normalizeModelMode(req.modelType || activeBot?.defaultModel);
  const resolvedCommandMode =
    atParsed.detectedMode && atParsed.detectedMode !== 'standard'
      ? atParsed.detectedMode
      : (composerMode as ComposerMode);
  const thinkHarder =
    Boolean(req.thinkHarder) ||
    Boolean(activeBot?.thinkHarder) ||
    modelMode === 'forge' ||
    modelMode === 'voxel' ||
    rawModelRequested === 'core' ||
    rawModelRequested === 'apex' ||
    resolvedCommandMode === 'reasoning';
  const effectiveComposerMode: ComposerMode =
    resolvedCommandMode && resolvedCommandMode !== 'standard'
      ? resolvedCommandMode
      : rawModelRequested === 'research' && webSearchEnabled
      ? 'deep_research'
      : modelMode === 'forge' || modelMode === 'voxel' || rawModelRequested === 'code'
      ? 'building_workflow'
      : thinkHarder
      ? 'reasoning'
      : 'standard';
  const providerPreference: ProviderPreference = normalizeProviderPreference(req.providerPreference);
  const allowFallback = req.allowFallback !== false;
  const emojiFrequency: EmojiFrequency = normalizeEmojiFrequency(
    personalization.emojiFrequency,
    personalization.enableEmoji
  );

  // 0. Duplicate requestId protection
  if (requestId && requestId.trim()) {
    const idem = acquireRequestIdempotencySlot(uid, requestId);
    if (idem.status === 'duplicate_completed') {
      emit({
        type: 'meta',
        requestId: normalizedRequestId,
        provider: idem.record.provider || (providerPreference === 'auto' ? 'gemini' : providerPreference),
        model: idem.record.model || '',
        modelTier: modelMode,
        fallbackUsed: false,
      });
      emit({ type: 'text', content: idem.record.reply });
      emit({
        type: 'credits',
        credits: idem.record.creditsRemaining,
        refillAt: idem.record.refillAt,
      });
      return {
        handledEarly: true,
        reply: idem.record.reply,
        creditsRemaining: idem.record.creditsRemaining,
        creditsCharged: 0,
        refillAt: idem.record.refillAt,
      };
    }
    if (idem.status === 'duplicate_in_flight') {
      emit({
        type: 'error',
        code: 'DUPLICATE_REQUEST_IN_FLIGHT',
        canRetry: true,
        message: 'INFRA is already processing this request.',
      });
      return { handledEarly: true, reply: '', creditsCharged: 0 };
    }
  }

  // 1. Input Safety Guardrail
  const safetyResult = evaluateInputSafety(message, {
    isTeen,
    uid,
    source: 'input',
    provider: `${providerPreference}:${modelMode}`,
  });
  if (!safetyResult.allowed) {
    completeRequestIdempotencySlot(uid, requestId);
    const refusal = enforceEmojiPolicy(safetyResult.refusalMessage || "I can't help with that request.", emojiFrequency);
    emit({ type: 'text', content: refusal });
    return { handledEarly: true, reply: refusal, creditsCharged: 0 };
  }

  // 2. Explicit Memory Commands (skip persistence for guest users)
  if (!isAnonymous) {
    const memoryCmd = detectAndApplyMemoryCommand(uid, message);
    if (memoryCmd.handled && memoryCmd.replyMessage) {
      completeRequestIdempotencySlot(uid, requestId);
      emit({ type: 'status', status: null });
      emit({ type: 'text', content: memoryCmd.replyMessage });
      return { handledEarly: true, reply: memoryCmd.replyMessage, creditsCharged: 0 };
    }
  }

  // 3. Atomic Quota & Credit Reservation (server-authoritative, UID-locked)
  const imageParts: Array<{ inlineData: { mimeType: string; data: string }; name: string }> = [];
  for (const att of attachments) {
    const isImg = att?.type === 'image' || (typeof att?.mimeType === 'string' && att.mimeType.startsWith('image/'));
    if (isImg) {
      const parsedImg = extractBase64Image(att);
      if (parsedImg) {
        imageParts.push({
          inlineData: parsedImg,
          name: typeof att?.name === 'string' ? att.name : 'uploaded-image',
        });
      }
    }
  }
  const hasImageAttachment = imageParts.length > 0;
  const verifiedEmailForPrivileges = !isAnonymous && emailVerified === true ? email : undefined;
  const isVerifiedOwner = Boolean(verifiedEmailForPrivileges && isSystemOwnerEmail(verifiedEmailForPrivileges));

  const reserveRes = await reserveWalletCreditTransaction({
    uid,
    email: verifiedEmailForPrivileges,
    isAnonymous,
    idToken: isAnonymous ? undefined : idToken,
    creditsOverride: undefined,
    hasVision: hasImageAttachment,
    deductCredit: true,
  });

  if (reserveRes.allowed === false) {
    completeRequestIdempotencySlot(uid, requestId);
    emit({
      type: 'credits',
      credits: reserveRes.summary.creditsRemaining,
      creditsAllocated: reserveRes.summary.creditsAllocated,
      refillAt: reserveRes.refillAt || reserveRes.summary.refillAt || 0,
      refillInMs: reserveRes.refillInMs ?? reserveRes.summary.refillInMs,
    });
    emit({
      type: 'error',
      code: reserveRes.code,
      canRetry: false,
      refillAt: reserveRes.refillAt || reserveRes.summary.refillAt || 0,
      refillInMs: reserveRes.refillInMs ?? reserveRes.summary.refillInMs,
      message: reserveRes.reason,
    });
    return {
      handledEarly: true,
      reply: '',
      creditsRemaining: reserveRes.summary.creditsRemaining,
      creditsCharged: 0,
      refillAt: reserveRes.refillAt || reserveRes.summary.refillAt || 0,
    };
  }

  const reservationId = reserveRes.reservation.reservationId;
  let preToolCalls = 0;
  const toolsExecutedNames: string[] = [];

  try {
    const processedDocs = processDocumentAttachments(attachments, message);
    const docContexts = processedDocs.docContexts;
    const hasDataAttachment = processedDocs.hasDataAttachment;
    const hasDocumentAttachment =
      (processedDocs.hasDocumentAttachment || processedDocs.pdfAttachmentsRaw.length > 0) && !hasDataAttachment;
    const hasAnyAttachment =
      hasImageAttachment || hasDocumentAttachment || hasDataAttachment || docContexts.length > 0;

    // Guest users cannot execute sandbox/library/workspace plugins
    const mergedPermissions: InfraPluginPermissions = isAnonymous
      ? {
          webGrounding: webSearchEnabled && pluginPermissions.webGrounding !== false,
          librarySearch: false,
          codeSandbox: false,
          documentVision: pluginPermissions.documentVision !== false,
          minecraftEngine: false,
          memoryEnabled: false,
        }
      : {
          webGrounding: webSearchEnabled && pluginPermissions.webGrounding !== false,
          librarySearch: librarySearchEnabled && pluginPermissions.librarySearch !== false,
          codeSandbox: pluginPermissions.codeSandbox !== false,
          documentVision: pluginPermissions.documentVision !== false,
          minecraftEngine: pluginPermissions.minecraftEngine !== false,
          memoryEnabled: pluginPermissions.memoryEnabled !== false,
        };

    const clientAlreadyGrounded = customSystemInstructions.includes('[LIVE INTERNET GROUNDING SOURCES]');
    const searchIntent = classifySearchIntent({
      message: effectivePrompt,
      hasAttachments: hasAnyAttachment,
      composerMode: effectiveComposerMode,
      webSearchAllowed: mergedPermissions.webGrounding !== false,
      history,
    });

    const ytIds = extractYouTubeIdentifiers(effectivePrompt);
    const hasYouTubeIntent =
      Boolean(ytIds.videoId) ||
      Boolean(ytIds.channelHandle) ||
      Boolean(ytIds.channelId) ||
      /\b(youtube|yt\s+video|youtube\s+channel)\b/i.test(effectivePrompt);
    const igHandle = detectInstagramTarget(effectivePrompt);
    const ghRepoTarget = extractGitHubRepoTarget(effectivePrompt, effectiveComposerMode === 'github');
    const isGitHubMode = effectiveComposerMode === 'github' || Boolean(ghRepoTarget);
    const forceDeepResearch =
      effectiveComposerMode === 'deep_research' && mergedPermissions.webGrounding !== false;

    const agentIntent = analyzeAgentIntent(effectivePrompt, {
      composerMode: effectiveComposerMode,
      hasAttachments: hasAnyAttachment,
      needsWebSearch: !clientAlreadyGrounded && (searchIntent.shouldSearch || forceDeepResearch),
    });
    if (!isAnonymous && mergedPermissions.codeSandbox) {
      agentIntent.sandboxCodeCheck = await runAgentSandboxCodeCheck(effectivePrompt);
    }

    if (isCodingWorkflowPrompt(effectivePrompt, effectiveComposerMode) && providerPreference !== 'codex') {
      emit({
        type: 'suggestion',
        suggestedProvider: 'codex',
        reason: 'Coding or technical task detected — Codex workflow recommended.',
      });
    }

    const isSimpleCasual =
      isSimpleGreetingOrCasual(effectivePrompt, hasAnyAttachment) &&
      effectiveComposerMode === 'standard' &&
      !searchIntent.shouldSearch &&
      !hasYouTubeIntent &&
      !igHandle &&
      !isGitHubMode &&
      agentIntent.mathExpressions.length === 0;

    const plannedSteps = isSimpleCasual
      ? []
      : determineTaskStatusSteps({
          message: effectivePrompt,
          hasImageAttachment,
          hasDocumentAttachment,
          hasDataAttachment,
          hasUrl: searchIntent.reason === 'url_provided' || clientAlreadyGrounded,
          shouldSearch:
            (!clientAlreadyGrounded && (searchIntent.shouldSearch || forceDeepResearch) && searchIntent.reason !== 'url_provided') ||
            clientAlreadyGrounded,
        });

    if (agentIntent.mathExpressions.length > 0) {
      toolsExecutedNames.push('calculator');
      emit({ type: 'status', status: { icon: 'calculator', text: SUPPORTED_STATUS_MAP['calculator'] } });
    }

    const extraSections: string[] = [];
    const collectedSources: Array<{ title: string; url: string }> = [];

    if (mergedPermissions.librarySearch && !isSimpleCasual && effectivePrompt.trim().length > 4) {
      const libHits = searchUserLibrary(uid, effectivePrompt, 3);
      if (libHits.length > 0) {
        toolsExecutedNames.push('user_library_search');
        emit({ type: 'status', status: { icon: 'file-text', text: SUPPORTED_STATUS_MAP['file-text'] } });
        extraSections.push(
          `[USER PRIVATE LIBRARY CONTEXT]\n${libHits.map((h, i) => `${i + 1}. **${h.name}**\n   ${h.excerpt}`).join('\n\n')}`
        );
      }
    }

    const parallelContextTasks: Promise<void>[] = [];

    if (isGitHubMode && mergedPermissions.webGrounding) {
      preToolCalls += 1;
      toolsExecutedNames.push('github_inspect');
      emit({ type: 'status', status: { icon: 'code', text: 'Inspecting GitHub repository context...' } });
      if (ghRepoTarget) {
        parallelContextTasks.push(
          fetchPublicGitHubRepoSummary(ghRepoTarget.owner, ghRepoTarget.repo, abortSignal).then((gh) => {
            if (gh.ok && gh.contextText) {
              extraSections.push(gh.contextText);
              if (gh.source) collectedSources.push(gh.source);
            } else {
              extraSections.push(
                `[GITHUB REPOSITORY STATUS]: Could not read https://github.com/${ghRepoTarget.owner}/${ghRepoTarget.repo} (private or unreachable). State clearly what was accessible without fabricating files.`
              );
            }
          })
        );
      } else if (!isAnonymous) {
        parallelContextTasks.push(
          executeIntegrationQuery(uid, 'github', cleanSearchQuery(effectivePrompt)).then((ghConn) => {
            if (ghConn.ok && ghConn.items.length > 0) {
              extraSections.push(
                `[CONNECTED GITHUB REPOSITORIES]\n${ghConn.items
                  .map((it, idx) => `${idx + 1}. ${it.title}${it.subtitle ? ` (${it.subtitle})` : ''}${it.url ? ` — ${it.url}` : ''}`)
                  .join('\n')}`
              );
              collectedSources.push(
                ...ghConn.items.filter((i) => Boolean(i.url)).map((i) => ({ title: i.title, url: i.url! }))
              );
            }
          })
        );
      }
    }

    if (hasYouTubeIntent && mergedPermissions.webGrounding) {
      preToolCalls += 1;
      toolsExecutedNames.push('youtube_research');
      parallelContextTasks.push(
        researchYouTube({ query: effectivePrompt, urlOrHandle: ytIds.videoId ? `https://youtube.com/watch?v=${ytIds.videoId}` : ytIds.channelHandle || effectivePrompt })
          .then((yt) => {
            const lines = [
              `[YOUTUBE RESEARCH CONTEXT (${yt.source})]`,
              yt.title ? `Title: ${yt.title}` : '',
              yt.author ? `Channel: ${yt.author}` : '',
              yt.statistics ? `Statistics: ${JSON.stringify(yt.statistics)}` : '',
              yt.description ? `Description: ${yt.description}` : '',
              yt.transcriptExcerpt ? `Transcript Excerpt: ${yt.transcriptExcerpt}` : '',
              yt.items ? yt.items.map((it, i) => `${i + 1}. ${it.title} (${it.url})`).join('\n') : '',
              `Note: ${yt.watchedPixelsNotice}`,
              yt.error ? `Error: ${yt.error}` : '',
            ].filter(Boolean);
            extraSections.push(lines.join('\n'));
            if (yt.items) {
              collectedSources.push(...yt.items.map((i) => ({ title: i.title, url: i.url })));
            }
          })
      );
    }

    if (igHandle && mergedPermissions.webGrounding) {
      preToolCalls += 1;
      toolsExecutedNames.push('instagram_lookup');
      parallelContextTasks.push(
        lookupInstagram({ handleOrUrl: igHandle }).then((ig) => {
          extraSections.push(
            `[INSTAGRAM LOOKUP CONTEXT (${ig.source})]\nNotice: ${ig.notice}${ig.username ? `\nUsername: ${ig.username}` : ''}${ig.followersCount !== undefined ? `\nFollowers: ${ig.followersCount}` : ''}${ig.biography ? `\nBio: ${ig.biography}` : ''}${ig.publicSnippets ? `\n${ig.publicSnippets.map((s) => `- ${s.title} (${s.url}): ${s.snippet}`).join('\n')}` : ''}${ig.error ? `\nError: ${ig.error}` : ''}`
          );
          if (ig.publicSnippets) {
            collectedSources.push(...ig.publicSnippets.map((s) => ({ title: s.title, url: s.url })));
          }
        })
      );
    }

    const nonGitHubUrls = agentIntent.urls.filter((u) => !/github\.com\/[^/]+\/[^/]+/i.test(u));

    if (!clientAlreadyGrounded && (searchIntent.shouldSearch || forceDeepResearch) && !hasYouTubeIntent && !igHandle) {
      preToolCalls += 1;
      if (nonGitHubUrls.length > 0) {
        toolsExecutedNames.push('url_reader');
        emit({ type: 'status', status: { icon: 'book-open', text: SUPPORTED_STATUS_MAP['book-open'] } });
        parallelContextTasks.push(
          Promise.all(nonGitHubUrls.map((u) => fetchSafeWebPage(u, 4500, abortSignal))).then((pages) => {
            const ok = pages.filter((p) => p.ok && p.content);
            if (ok.length > 0) {
              extraSections.push(
                `[LIVE WEB SEARCH CONTEXT]\n${ok.map((p, i) => `${i + 1}. **${p.title}** (${p.finalUrl || p.url})\n${p.description ? `Summary: ${p.description}\n` : ''}${p.content}`).join('\n\n')}`
              );
              collectedSources.push(...ok.map((p) => ({ title: p.title, url: p.finalUrl || p.url })));
            } else {
              extraSections.push(`[LIVE WEB SEARCH STATUS]: URL could not be fetched (${pages[0]?.error || 'unreachable'}). State plainly what happened without fabricating content.`);
            }
          })
        );
      } else if (!ghRepoTarget) {
        const isDeep = agentIntent.needsDeepResearch || forceDeepResearch;
        toolsExecutedNames.push(isDeep ? 'deep_research' : 'web_research');
        emit({ type: 'status', status: { icon: 'globe', text: SUPPORTED_STATUS_MAP['globe'] } });
        parallelContextTasks.push(
          compareWebSources(cleanSearchQuery(effectivePrompt), {
            maxResults: isDeep ? 6 : 5,
            fetchPages: isDeep ? 2 : 0,
            abortSignal,
          }).then((cmp) => {
            if (cmp.results.length > 0) {
              const snippetBlock = cmp.results.map((r, i) => `${i + 1}. **${r.title}** (${r.url})\n   ${r.snippet}`).join('\n\n');
              const deepBlock = cmp.pages.length > 0
                ? `\n\n[DETAILED SOURCE EXCERPTS]\n${cmp.pages.map((p) => `**${p.title}** (${p.finalUrl || p.url}): ${p.content.slice(0, 1400)}`).join('\n\n')}`
                : '';
              extraSections.push(`[LIVE WEB SEARCH CONTEXT]\n${snippetBlock}${deepBlock}`);
              collectedSources.push(...cmp.results.map((r) => ({ title: r.title, url: r.url })));
            } else {
              extraSections.push(`[LIVE WEB SEARCH STATUS]: Live web search could not be reached for this query. Answer using only what you reliably know, and clearly state if current figures cannot be verified.`);
            }
          })
        );
      }
    } else if (parallelContextTasks.length === 0 && plannedSteps.length > 0) {
      emit({ type: 'status', status: plannedSteps[0] });
    }

    if (parallelContextTasks.length > 0) {
      await Promise.all(parallelContextTasks);
    }

    if (collectedSources.length > 0) {
      emit({ type: 'sources', sources: collectedSources });
    }

    if (docContexts.length > 0) {
      extraSections.push(`[ATTACHED DOCUMENTS]\n${docContexts.join('\n\n---\n\n')}`);
    }
    const verifiedToolBlock = buildVerifiedToolContextBlock(agentIntent, processedDocs.warnings);
    if (verifiedToolBlock) {
      extraSections.push(verifiedToolBlock);
    }

    let formattedMemories = '';
    if (memories.length > 0 && mergedPermissions.memoryEnabled !== false) {
      try {
        formattedMemories = formatMemoriesForContext(rankMemories(memories, message));
      } catch {
        formattedMemories = '';
      }
    }

    const needsClock = /\b(time|date|today|day is it|clock|samay|tarikh|waqt|din)\b/i.test(message);
    const currentIstTime = needsClock ? new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true }) : undefined;
    const userName = userData?.name || (email ? email.split('@')[0] : 'Friend');

    const fullSystemInstruction = compileInfraSystemInstruction({
      modelMode,
      thinkHarder,
      aiStyle: personalization.aiStyle || (fastAnswers ? 'concise' : 'balanced'),
      responseLength: personalization.responseLength || (fastAnswers ? 'compact' : 'normal'),
      emojiFrequency,
      language: personalization.language || 'english',
      detectedPromptLanguage: agentIntent.language,
      codeFirst: personalization.codeFirst,
      userName,
      userEmail: verifiedEmailForPrivileges || undefined,
      userLocation: userData?.location,
      composerMode: effectiveComposerMode,
      formattedMemories,
      customSystemInstructions,
      botName: activeBot?.name,
      botDirective: activeBot?.systemDirective,
      currentIstTime,
      isTeen,
      languageGloss: agentIntent.hinglishGloss,
    });

    const optimizedCtx = optimizeConversationContext({
      message,
      history,
      memories: memories.map((m) => ({
        id: m.id,
        title: m.category || 'memory',
        content: m.memory,
        relevanceBoost: 1,
      })),
      extraSections,
      maxRecentTurns: fastAnswers ? 6 : 10,
      maxHistoryTokens: fastAnswers ? 3500 : 6500,
    });

    const compressedExtraSections = [
      ...(optimizedCtx.summaryPrefix ? [optimizedCtx.summaryPrefix] : []),
      ...optimizedCtx.compressedExtraSections,
    ];

    const sanitizedHistory = optimizedCtx.optimizedHistory;

    if (!hasAnyProviderKeyConfigured(uid)) {
      throw Object.assign(
        new Error('No AI provider API key is configured on the server (set GEMINI_API_KEY, OPENAI_API_KEY, or ANTHROPIC_API_KEY).'),
        { code: 'NO_AI_PROVIDER_CONFIGURED', canRetry: false, requestId: normalizedRequestId }
      );
    }

    let streamedFirstToken = false;
    const executionResult = await executeInfraModel({
      uid,
      requestId: normalizedRequestId,
      isTeen,
      isOwner: isVerifiedOwner,
      availableCredits: reserveRes.summary.creditsRemaining + reserveRes.reservation.reservedCredits,
      modelMode: rawModelRequested || modelMode,
      thinkHarder,
      providerPreference,
      allowFallback,
      systemInstruction: fullSystemInstruction,
      prompt: message,
      history: sanitizedHistory,
      attachments,
      pdfParts: processedDocs.pdfAttachmentsRaw,
      extraContextText: compressedExtraSections.join('\n\n'),
      composerMode: effectiveComposerMode,
      fastAnswers,
      pluginPermissions: mergedPermissions,
      enableNativeTools: !isSimpleCasual,
      abortSignal,
      onStatus: (statusText) => {
        if ((!isSimpleCasual || statusText.includes('Switching')) && !streamedFirstToken) {
          const iconKey: StatusIconKey = statusText.includes('search') ? 'globe' : 'brain';
          emit({ type: 'status', status: { icon: iconKey, text: statusText || SUPPORTED_STATUS_MAP['brain'] } });
        }
      },
      onChunk: (piece) => {
        const cleanPiece = emojiFrequency === 'none' ? enforceEmojiPolicy(piece, 'none') : piece;
        if (cleanPiece) {
          if (!streamedFirstToken) {
            streamedFirstToken = true;
            emit({ type: 'status', status: null });
          }
          emit({ type: 'text', content: cleanPiece });
        }
      },
      onToolCall: async (toolName, toolArgs) => {
        preToolCalls += 1;
        toolsExecutedNames.push(toolName);
        const pluginRes = await executeInfraPlugin(toolName, toolArgs, {
          uid,
          permissions: mergedPermissions,
          memories,
          attachments,
          crossChatSearchFn,
          abortSignal,
        });
        if (pluginRes && typeof pluginRes.summaryText === 'string' && pluginRes.summaryText.length > 3200) {
          return {
            ...pluginRes,
            summaryText: compressToolOutput(toolName, pluginRes.summaryText, 3200).compressed,
          };
        }
        return pluginRes;
      },
    });

    emit({ type: 'status', status: null });
    if (executionResult.sources.length > 0 && collectedSources.length === 0) {
      emit({ type: 'sources', sources: executionResult.sources.slice(0, 8) });
    }

    const outSafety = evaluateOutputSafety(executionResult.reply, {
      isTeen,
      uid,
      provider: executionResult.provider,
    });
    const safeReplyRaw = outSafety.allowed
      ? redactSecrets(executionResult.reply)
      : outSafety.refusalMessage || "I can't return that response safely.";
    const finalReply = enforceEmojiPolicy(safeReplyRaw, emojiFrequency);

    const settled = await settleWalletCreditTransaction({
      reservationId,
      uid,
      email: verifiedEmailForPrivileges,
      isAnonymous,
      idToken: isAnonymous ? undefined : idToken,
      requestId: normalizedRequestId,
      provider: executionResult.provider,
      modelId: executionResult.model,
      modelTier: executionResult.modelTier,
      inputTokens: executionResult.inputTokens,
      outputTokens: executionResult.outputTokens,
      totalTokens: executionResult.totalTokens,
      ttftMs: executionResult.ttftMs,
      latencyMs: executionResult.latencyMs,
      usedVision: hasImageAttachment,
      toolCallCount: preToolCalls + executionResult.toolCallsExecuted,
      toolsUsed: toolsExecutedNames,
      conversationId: chatId,
    });

    const remainingCredits = isVerifiedOwner
      ? reserveRes.summary.creditsRemaining
      : settled.summary.creditsRemaining;
    const refillAt = settled.summary.refillAt || 0;

    completeRequestIdempotencySlot(uid, requestId, {
      reply: finalReply,
      provider: executionResult.provider,
      model: executionResult.model,
      creditsRemaining: remainingCredits,
      creditsCharged: settled.creditsCharged,
      refillAt,
    });

    // Emit honest real provider, model, bot, and fallback metadata to the UI
    emit({
      type: 'meta',
      requestId: normalizedRequestId,
      provider: executionResult.provider,
      model: executionResult.model,
      modelTier: executionResult.modelTier,
      botId: activeBot?.id,
      botName: activeBot?.name,
      composerMode: effectiveComposerMode,
      fallbackUsed: executionResult.fallbackUsed,
      fallbackFrom: executionResult.fallbackFrom,
      suggestedProvider: executionResult.suggestedProvider,
      latencyMs: executionResult.latencyMs,
      ttftMs: executionResult.ttftMs,
      usage: {
        inputTokens: executionResult.inputTokens,
        outputTokens: executionResult.outputTokens,
        totalTokens: executionResult.totalTokens,
        creditsCharged: settled.creditsCharged,
        inputTokenCost: settled.record.inputTokenCost,
        outputTokenCost: settled.record.outputTokenCost,
        toolCost: settled.record.toolCost,
        toolsUsed: settled.record.toolsUsed,
        estimatedCostUsd: settled.record.estimatedCostUsd,
      },
    });
    emit({ type: 'usage', usage: settled.summary });
    emit({
      type: 'credits',
      credits: remainingCredits,
      creditsAllocated: settled.summary.creditsAllocated,
      refillAt,
      refillInMs: settled.summary.refillInMs,
    });

    return {
      reply: finalReply,
      executionResult,
      creditsRemaining: remainingCredits,
      creditsCharged: settled.creditsCharged,
      refillAt,
    };
  } catch (err) {
    completeRequestIdempotencySlot(uid, requestId);
    const released = await releaseWalletCreditTransaction({
      reservationId,
      uid,
      email: verifiedEmailForPrivileges,
      isAnonymous,
      idToken: isAnonymous ? undefined : idToken,
      hadVision: hasImageAttachment,
    });
    emit({
      type: 'credits',
      credits: released.credits,
      creditsAllocated: released.creditsAllocated,
      refillAt: released.creditsRefillAt,
      refillInMs: released.refillInMs,
    });
    emit({ type: 'status', status: null });
    throw err;
  }
}

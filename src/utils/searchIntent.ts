export type SearchIntentReason =
  | 'explicit_command'
  | 'realtime_query'
  | 'url_provided'
  | 'browsing_mode'
  | 'none';

export interface SearchIntentInput {
  message: string;
  hasAttachments?: boolean;
  composerMode?: string;
  webSearchAllowed?: boolean;
  history?: Array<{ role: string; content: string }>;
}

export interface SearchIntentResult {
  shouldSearch: boolean;
  reason: SearchIntentReason;
  extractedUrl?: string;
}

const GREETING_OR_CASUAL_REGEX =
  /^(hi+|hii+|hello+|hey+|heyy+|namaste|namaskar|hola|yo|sup|good\s+(morning|afternoon|evening|night)|thanks|thank\s+you|shukriya|dhanyavaad|ok|okay|hmm+|haan|nahi|theek\s+hai|cool|great|nice|awesome|bye|goodbye|how\s+are\s+you|what'?s\s+up|kaise\s+ho|kya\s+haal(\s+hai)?|ek\s+baat\s+bata(o)?|suno|kuch\s+puchna\s+hai|tell\s+me\s+a\s+joke|joke\s+sunao|kuch\s+funny\s+batao)[\s!?.😊👋😂🤣🙏]*$/i;

const EXPLICIT_SEARCH_COMMAND_REGEX =
  /\b(search\s+(the\s+)?(web|internet|google|online)|web\s+search|look\s+up\s+(online|on\s+google|on\s+the\s+web)|search\s+online|google\s+karo|internet\s+(pe|par)\s+(search|dekho|batao)|browse\s+(the\s+)?web|check\s+online)\b/i;

const REALTIME_INFO_REGEX =
  /\b(latest\s+(news|updates?|releases?|version|score|scores|match|headlines)|breaking\s+news|today'?s?\s+(news|weather|date\s+news|headlines|price|rate|match|score)|weather\s+(in|for|today|tomorrow|forecast|report)|mausam\s+(kaisa|batao|today)|live\s+(score|news|updates?|match|cricket|ipl|price)|stock\s+price|share\s+price|(bitcoin|btc|eth|ethereum|crypto|gold|silver|usd|inr|dollar)\s+(price|rate|value)|exchange\s+rate|current\s+(price|weather|score|temperature|news|rate|exchange\s+rate|president|prime\s+minister|pm|ceo\s+of)|who\s+(is|won)\s+(the\s+)?(current|latest|today'?s?)\s+|aaj\s+(ki\s+)?(news|khabar|taaza|match|score)|202[5-9]\s+(latest|release|election|winner|news))\b/i;

const NON_SEARCH_GENERAL_REGEX =
  /\b(joke|jokes|shayari|poem|story|kahani|riddle|math|calculate|solve|equation|minecraft|python|javascript|typescript|react|html|css|sql|useeffect|usestate|component|hook|algorithm|binary\s+search|function|debug|syntax|meaning\s+of|define|translate|anuvad)\b/i;

const URL_REGEX = /https?:\/\/[^\s<>"')]+/i;

/**
 * Intelligent Intent Classifier for Web Search Decisions.
 * Prevents spurious "Searching the web" triggers on casual chats, greetings,
 * jokes, general coding/Minecraft questions, math, and standard follow-ups.
 */
export function classifySearchIntent(input: SearchIntentInput): SearchIntentResult {
  const message = (input.message || '').trim();
  if (!message) {
    return { shouldSearch: false, reason: 'none' };
  }

  // 1. Check if a URL is explicitly provided in the message
  const urlMatch = message.match(URL_REGEX);
  if (urlMatch) {
    return {
      shouldSearch: true,
      reason: 'url_provided',
      extractedUrl: urlMatch[0],
    };
  }

  // 2. Never trigger web search on casual greetings, Hinglish openers, jokes, or pure math
  if (GREETING_OR_CASUAL_REGEX.test(message)) {
    return { shouldSearch: false, reason: 'none' };
  }

  const mathOnly = message
    .replace(/^(what\s+is|calculate|compute|solve|eval)\s+/i, '')
    .replace(/[=?]/g, '')
    .trim();
  if (/^[0-9+\-*/().%\s^×÷]+$/.test(mathOnly) && /\d/.test(mathOnly)) {
    return { shouldSearch: false, reason: 'none' };
  }

  // 3. Explicit browsing / deep research composer mode selected by user
  if (input.composerMode === 'browsing' || input.composerMode === 'deep_research') {
    return { shouldSearch: true, reason: 'browsing_mode' };
  }

  // 4. Explicit user command to search the internet
  if (EXPLICIT_SEARCH_COMMAND_REGEX.test(message)) {
    return { shouldSearch: true, reason: 'explicit_command' };
  }

  // 5. If user explicitly turned OFF the Web Search toggle, do not auto-search
  if (input.webSearchAllowed === false) {
    return { shouldSearch: false, reason: 'none' };
  }

  // 6. Genuine real-time / volatile / live information need
  if (REALTIME_INFO_REGEX.test(message)) {
    // Double-check against general non-search queries unless live/latest/price/weather is actually requested
    const asksLiveOrLatest = /\b(latest|live|news|weather|mausam|stock|share|price|rate|score|today'?s?|aaj\s+ki|current\s+(price|weather|score|temperature|ceo|pm|president|prime\s+minister))\b/i.test(message);
    if (asksLiveOrLatest) {
      return { shouldSearch: true, reason: 'realtime_query' };
    }
  }

  // 7. Short general/coding/creative queries or normal follow-ups do NOT need web search
  if (NON_SEARCH_GENERAL_REGEX.test(message)) {
    return { shouldSearch: false, reason: 'none' };
  }

  return { shouldSearch: false, reason: 'none' };
}

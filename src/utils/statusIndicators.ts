export type StatusIconKey =
  | 'globe'
  | 'brain'
  | 'file-text'
  | 'shield'
  | 'code'
  | 'play'
  | 'database'
  | 'book-open'
  | 'calculator'
  | 'check'
  | 'clock'
  | 'activity';

export interface MessageStatus {
  icon: StatusIconKey;
  text: string;
}

export const SUPPORTED_STATUS_MAP: Record<StatusIconKey, string> = {
  'globe': 'Searching the web',
  'brain': 'Thinking through this',
  'file-text': 'Looking for information',
  'shield': 'Checking accuracy',
  'code': 'Writing code',
  'play': 'Running commands',
  'database': 'Processing data',
  'book-open': 'Reading sources',
  'calculator': 'Calculating results',
  'check': 'Finalizing answer',
  'clock': 'Almost there',
  'activity': 'Working on it',
};

const SIMPLE_GREETING_REGEX =
  /^(hi+|hii+|hello+|hey+|heyy+|namaste|namaskar|hola|yo|sup|good\s+(morning|afternoon|evening|night)|thanks|thank\s+you|shukriya|dhanyavaad|ok|okay|cool|great|nice|awesome|bye|goodbye|how\s+are\s+you|what'?s\s+up|kaise\s+ho|kya\s+haal(\s+hai)?|ek\s+baat\s+bata(o)?|suno|kuch\s+puchna\s+hai|tell\s+me\s+a\s+joke|joke\s+sunao)[\s!?.😊👋😂🤣🙏]*$/i;

export function isSimpleGreetingOrCasual(message: string, hasAttachments = false): boolean {
  if (hasAttachments) return false;
  const trimmed = (message || '').trim();
  if (!trimmed) return true;
  if (SIMPLE_GREETING_REGEX.test(trimmed)) return true;
  // Short ordinary conversational messages under 4 words without technical/search/math keywords
  const wordCount = trimmed.split(/\s+/).length;
  if (
    wordCount <= 3 &&
    !/https?:\/\/|search|news|weather|price|code|script|bug|error|calc|math|solve|file|pdf|image|data|json|csv|sql|why|how|explain/i.test(
      trimmed
    )
  ) {
    return true;
  }
  return false;
}

export function determineTaskStatusSteps(params: {
  message: string;
  hasImageAttachment?: boolean;
  hasDocumentAttachment?: boolean;
  hasDataAttachment?: boolean;
  hasUrl?: boolean;
  shouldSearch?: boolean;
}): MessageStatus[] {
  const {
    message,
    hasImageAttachment = false,
    hasDocumentAttachment = false,
    hasDataAttachment = false,
    hasUrl = false,
    shouldSearch = false,
  } = params;

  const hasAttachments = hasImageAttachment || hasDocumentAttachment || hasDataAttachment;
  if (isSimpleGreetingOrCasual(message, hasAttachments) && !shouldSearch && !hasUrl) {
    return [];
  }

  const lower = (message || '').toLowerCase();
  const steps: MessageStatus[] = [];

  if (shouldSearch) {
    steps.push({ icon: 'globe', text: SUPPORTED_STATUS_MAP['globe'] });
  }
  if (hasUrl) {
    steps.push({ icon: 'book-open', text: SUPPORTED_STATUS_MAP['book-open'] });
  }
  if (hasDataAttachment || /\b(csv|json|sql|table|dataset|spreadsheet|parse\s+data|process\s+data)\b/i.test(lower)) {
    steps.push({ icon: 'database', text: SUPPORTED_STATUS_MAP['database'] });
  } else if (hasImageAttachment || hasDocumentAttachment || /\b(pdf|docx|document|screenshot|analyze\s+this|look\s+at)\b/i.test(lower)) {
    steps.push({ icon: 'file-text', text: SUPPORTED_STATUS_MAP['file-text'] });
  }

  if (/\b(calculate|compute|equation|formula|math|percentage|integral|derivative|multiply|divide|probability)\b|[0-9]+\s*[\+\-\*\/\%\^]\s*[0-9]+/i.test(lower)) {
    steps.push({ icon: 'calculator', text: SUPPORTED_STATUS_MAP['calculator'] });
  }

  if (/\b(write\s+code|code|typescript|javascript|python|react|html|css|function|component|api|bug|debug|fix\s+error|script|program|class|datapack|command\s+block)\b|```/i.test(lower)) {
    steps.push({ icon: 'code', text: SUPPORTED_STATUS_MAP['code'] });
  }

  if (/\b(verify|accurate|accuracy|fact\s*check|double\s*check|audit|security\s*check)\b/i.test(lower)) {
    steps.push({ icon: 'shield', text: SUPPORTED_STATUS_MAP['shield'] });
  }

  if (steps.length === 0 && (message.trim().length > 65 || /\b(analyze|compare|architecture|design|strategy)\b/i.test(lower))) {
    steps.push({ icon: 'brain', text: SUPPORTED_STATUS_MAP['brain'] });
  }

  return steps;
}

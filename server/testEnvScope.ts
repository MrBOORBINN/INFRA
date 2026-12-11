export interface ServerTestEnvOverrides {
  infraOpenAiBaseUrl?: string | null;
  openAiApiKey?: string | null;
  anthropicApiKey?: string | null;
  infraAnthropicBaseUrl?: string | null;
  geminiApiKey?: string | null;
  apiKey?: string | null;
  infraGeminiBaseUrl?: string | null;
  claudeModel?: string | null;
  chatgptModel?: string | null;
  geminiModel?: string | null;
  geminiVoltModel?: string | null;
  codexModel?: string | null;
  geminiVoiceModel?: string | null;
  geminiVoiceFallbackModel?: string | null;
  openaiVoiceModel?: string | null;
  openaiVoiceFallbackModel?: string | null;
  openaiVoiceTranscribeModel?: string | null;
  instagramAccessToken?: string | null;
  infraRetryBaseMs?: string | null;
  infraProviderMaxRetries?: string | null;
  infraAllowDevTopup?: string | null;
  infraVoltTimeoutMs?: string | null;
  accountAgePolicyOverrides?: string | null;
  ownerEmails?: string | null;
  adminToken?: string | null;
}

const ENV_KEY_MAP: Record<keyof ServerTestEnvOverrides, string> = {
  infraOpenAiBaseUrl: 'INFRA_OPENAI_BASE_URL',
  openAiApiKey: 'OPENAI_API_KEY',
  anthropicApiKey: 'ANTHROPIC_API_KEY',
  infraAnthropicBaseUrl: 'INFRA_ANTHROPIC_BASE_URL',
  geminiApiKey: 'GEMINI_API_KEY',
  apiKey: 'API_KEY',
  infraGeminiBaseUrl: 'INFRA_GEMINI_BASE_URL',
  claudeModel: 'CLAUDE_MODEL',
  chatgptModel: 'CHATGPT_MODEL',
  geminiModel: 'GEMINI_MODEL',
  geminiVoltModel: 'INFRA_VOLT_GEMINI_MODEL',
  codexModel: 'CODEX_MODEL',
  geminiVoiceModel: 'GEMINI_VOICE_MODEL',
  geminiVoiceFallbackModel: 'GEMINI_VOICE_FALLBACK_MODEL',
  openaiVoiceModel: 'OPENAI_VOICE_MODEL',
  openaiVoiceFallbackModel: 'OPENAI_VOICE_FALLBACK_MODEL',
  openaiVoiceTranscribeModel: 'OPENAI_VOICE_TRANSCRIBE_MODEL',
  instagramAccessToken: 'INSTAGRAM_ACCESS_TOKEN',
  infraRetryBaseMs: 'INFRA_RETRY_BASE_MS',
  infraProviderMaxRetries: 'INFRA_PROVIDER_MAX_RETRIES',
  infraAllowDevTopup: 'INFRA_ALLOW_DEV_TOPUP',
  infraVoltTimeoutMs: 'INFRA_VOLT_TIMEOUT_MS',
  accountAgePolicyOverrides: 'ACCOUNT_AGE_POLICY_OVERRIDES',
  ownerEmails: 'OWNER_EMAILS',
  adminToken: 'ADMIN_TOKEN',
};

export async function withServerTestEnv<T>(
  overrides: ServerTestEnvOverrides,
  fn: () => T | Promise<T>
): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [prop, envName] of Object.entries(ENV_KEY_MAP) as Array<
    [keyof ServerTestEnvOverrides, string]
  >) {
    if (!(prop in overrides)) continue;
    previous.set(envName, process.env[envName]);
    const val = overrides[prop];
    if (val === null || val === undefined) {
      delete process.env[envName];
    } else {
      process.env[envName] = val;
    }
  }
  try {
    return await fn();
  } finally {
    for (const [envName, origVal] of previous.entries()) {
      if (origVal === undefined) {
        delete process.env[envName];
      } else {
        process.env[envName] = origVal;
      }
    }
  }
}

export interface ServerTestEnvOverrides {
  infraOpenAiBaseUrl?: string | null;
  openAiApiKey?: string | null;
  geminiApiKey?: string | null;
  apiKey?: string | null;
  infraGeminiBaseUrl?: string | null;
  instagramAccessToken?: string | null;
  infraRetryBaseMs?: string | null;
  infraProviderMaxRetries?: string | null;
  infraAllowDevTopup?: string | null;
  infraVoltTimeoutMs?: string | null;
}

const ENV_KEY_MAP: Record<keyof ServerTestEnvOverrides, string> = {
  infraOpenAiBaseUrl: 'INFRA_OPENAI_BASE_URL',
  openAiApiKey: 'OPENAI_API_KEY',
  geminiApiKey: 'GEMINI_API_KEY',
  apiKey: 'API_KEY',
  infraGeminiBaseUrl: 'INFRA_GEMINI_BASE_URL',
  instagramAccessToken: 'INSTAGRAM_ACCESS_TOKEN',
  infraRetryBaseMs: 'INFRA_RETRY_BASE_MS',
  infraProviderMaxRetries: 'INFRA_PROVIDER_MAX_RETRIES',
  infraAllowDevTopup: 'INFRA_ALLOW_DEV_TOPUP',
  infraVoltTimeoutMs: 'INFRA_VOLT_TIMEOUT_MS',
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

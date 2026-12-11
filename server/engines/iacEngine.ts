import { infraEventBus } from '../core/eventBus';
import { detectWorkspaceProject } from '../executionEngine';

export interface GeneratedIacArtifacts {
  detectedStack: string[];
  dockerfile: string;
  dockerCompose: string;
  githubActionsCi: string;
  gitlabCi: string;
  envExample: string;
  securityChecklist: string[];
}

export async function generateLeastPrivilegeIacArtifacts(params: {
  uid: string;
  workspaceId?: string;
  appName?: string;
  port?: number;
}): Promise<GeneratedIacArtifacts> {
  const workspaceId = params.workspaceId || 'default';
  const proj = await detectWorkspaceProject(params.uid, workspaceId);
  const stack = proj.projectTypes.length ? proj.projectTypes : ['node'];
  const isPython = stack.includes('python') && !stack.includes('node');
  const port = Math.min(65535, Math.max(1024, Number(params.port) || 3000));
  const safeName = (params.appName || workspaceId || 'infra-app').replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();

  const dockerfile = isPython
    ? [
        'FROM python:3.12-slim AS builder',
        'WORKDIR /app',
        'COPY requirements.txt ./',
        'RUN pip install --no-cache-dir --prefix=/install -r requirements.txt',
        '',
        'FROM python:3.12-slim',
        'RUN groupadd --system appgroup && useradd --system --gid appgroup appuser',
        'WORKDIR /app',
        'COPY --from=builder /install /usr/local',
        'COPY --chown=appuser:appgroup . .',
        'USER appuser',
        `EXPOSE ${port}`,
        `HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:${port}/api/infra/health')" || exit 1`,
        'CMD ["python3", "main.py"]',
      ].join('\n')
    : [
        'FROM node:22-alpine AS deps',
        'WORKDIR /app',
        'COPY package*.json ./',
        'RUN npm ci --ignore-scripts',
        '',
        'FROM node:22-alpine AS runner',
        'RUN addgroup -S appgroup && adduser -S appuser -G appgroup',
        'WORKDIR /app',
        'ENV NODE_ENV=production',
        `ENV PORT=${port}`,
        'COPY --from=deps /app/node_modules ./node_modules',
        'COPY --chown=appuser:appgroup . .',
        'USER appuser',
        `EXPOSE ${port}`,
        `HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD wget -qO- http://127.0.0.1:${port}/api/infra/health || exit 1`,
        'CMD ["npm", "start"]',
      ].join('\n');

  const dockerCompose = [
    'services:',
    `  ${safeName}:`,
    '    build: .',
    '    ports:',
    `      - "${port}:${port}"`,
    '    env_file:',
    '      - .env',
    '    security_opt:',
    '      - no-new-privileges:true',
    '    read_only: false',
    '    restart: unless-stopped',
    '    healthcheck:',
    `      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1:${port}/api/infra/health || exit 1"]`,
    '      interval: 30s',
    '      timeout: 5s',
    '      retries: 3',
  ].join('\n');

  const githubActionsCi = [
    `name: ${safeName} CI`,
    'on:',
    '  push:',
    '    branches: [ main ]',
    '  pull_request:',
    '    branches: [ main ]',
    'permissions:',
    '  contents: read',
    'jobs:',
    '  verify:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - uses: actions/checkout@v4',
    ...(isPython
      ? [
          '      - uses: actions/setup-python@v5',
          '        with:',
          '          python-version: "3.12"',
          '          cache: "pip"',
          '      - run: pip install -r requirements.txt',
          '      - run: pytest',
        ]
      : [
          '      - uses: actions/setup-node@v4',
          '        with:',
          '          node-version: "22"',
          '          cache: "npm"',
          '      - run: npm ci --ignore-scripts',
          '      - run: npm run lint --if-present',
          '      - run: npm test --if-present',
          '      - run: npm run build --if-present',
        ]),
  ].join('\n');

  const gitlabCi = [
    'stages:',
    '  - test',
    '  - build',
    '',
    'verify_job:',
    '  stage: test',
    isPython ? '  image: python:3.12-slim' : '  image: node:22-alpine',
    '  script:',
    ...(isPython ? ['    - pip install -r requirements.txt', '    - pytest'] : ['    - npm ci --ignore-scripts', '    - npm test --if-present', '    - npm run build --if-present']),
  ].join('\n');

  const envExample = [
    '# Environment configuration template (never commit real secrets)',
    `PORT=${port}`,
    'NODE_ENV=production',
    'APP_URL=https://example.com',
    'DATABASE_URL=postgresql://user:changeme@localhost:5432/appdb',
  ].join('\n');

  await infraEventBus.publish({
    domain: 'iac.blueprint',
    eventType: 'iac.artifacts.generated',
    uid: params.uid,
    workspaceId,
    payload: { stack, appName: safeName, port },
  });

  return {
    detectedStack: stack,
    dockerfile,
    dockerCompose,
    githubActionsCi,
    gitlabCi,
    envExample,
    securityChecklist: [
      'Non-root container execution user enforced (appuser)',
      'no-new-privileges enabled in Compose spec',
      'npm ci --ignore-scripts / pip --no-cache-dir enabled',
      'Least-privilege GitHub Actions permissions (contents: read)',
      'Zero real credentials embedded in .env.example',
    ],
  };
}

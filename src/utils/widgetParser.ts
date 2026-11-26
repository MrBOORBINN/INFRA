import { DynamicWidgetData, DynamicWidgetType, WidgetControlField } from '../types';

const VALID_WIDGET_TYPES = new Set<string>([
  'options',
  'action_buttons',
  'progress',
  'table',
  'palette',
  'card',
  'chart',
  'stats',
  'controls',
  'form',
  'calculator',
  'timer',
  'converter',
  'planner',
  'color_picker',
  'terminal',
  'code_preview',
  'file_preview',
  'repo_info',
  'logs',
  'diagram',
  'timeline',
  'game_preview'
]);

/**
 * Sanitizes string values to prevent XSS or unsafe script injection inside widget metadata
 */
export function sanitizeWidgetString(val: unknown, maxLen = 500): string {
  if (typeof val !== 'string') {
    if (typeof val === 'number' || typeof val === 'boolean') return String(val);
    return '';
  }
  return val
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/javascript:/gi, '')
    .slice(0, maxLen);
}

/**
 * Validates and normalizes parsed JSON into a trusted DynamicWidgetData schema.
 * Returns null if the JSON is not a valid widget specification.
 */
export function validateWidgetSchema(
  raw: any,
  explicitType?: string
): DynamicWidgetData | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }

  const candidateType = (explicitType || raw.type || raw.widgetType || '')
    .toString()
    .toLowerCase()
    .trim();

  if (!VALID_WIDGET_TYPES.has(candidateType)) {
    return null;
  }

  const type = candidateType as DynamicWidgetType;

  const validated: DynamicWidgetData = {
    type,
    widgetId: typeof raw.widgetId === 'string' ? sanitizeWidgetString(raw.widgetId, 80) : undefined,
    title: typeof raw.title === 'string' ? sanitizeWidgetString(raw.title, 140) : undefined,
    description: typeof raw.description === 'string' ? sanitizeWidgetString(raw.description, 400) : undefined
  };

  // Options / action buttons (supports string[] or object[])
  if (Array.isArray(raw.options)) {
    validated.options = raw.options.slice(0, 20).map((opt: any, idx: number) => {
      if (typeof opt === 'string') {
        const s = sanitizeWidgetString(opt, 120);
        return { label: s, value: s, action: s };
      }
      return {
        label: sanitizeWidgetString(opt?.label || opt?.title || `Option ${idx + 1}`, 120),
        value: sanitizeWidgetString(opt?.value || opt?.label || `opt_${idx}`, 120),
        description: opt?.description ? sanitizeWidgetString(opt.description, 200) : undefined,
        action: opt?.action ? sanitizeWidgetString(opt.action, 200) : undefined
      };
    });
  }

  // Progress & installation steps
  if (typeof raw.progressPercent === 'number' && !Number.isNaN(raw.progressPercent)) {
    validated.progressPercent = Math.max(0, Math.min(100, raw.progressPercent));
  }
  if (typeof raw.progressStep === 'string') {
    validated.progressStep = sanitizeWidgetString(raw.progressStep, 160);
  }
  if (Array.isArray(raw.steps)) {
    validated.steps = raw.steps.slice(0, 20).map((st: any) => ({
      label: sanitizeWidgetString(st?.label || st, 160),
      status: ['completed', 'current', 'pending'].includes(st?.status) ? st.status : 'pending'
    }));
  }

  // Table
  if (Array.isArray(raw.headers)) {
    validated.headers = raw.headers.slice(0, 15).map((h: any) => sanitizeWidgetString(h, 80));
  }
  if (Array.isArray(raw.rows)) {
    validated.rows = raw.rows.slice(0, 100).map((row: any) =>
      Array.isArray(row) ? row.slice(0, 15).map((cell: any) => sanitizeWidgetString(cell, 200)) : []
    );
  }

  // Palette & Color Picker
  if (Array.isArray(raw.colors)) {
    validated.colors = raw.colors.slice(0, 24).map((c: any) => ({
      name: sanitizeWidgetString(c?.name || c?.hex || 'Color', 60),
      hex: /^#[0-9a-fA-F]{3,8}$/.test(String(c?.hex || '')) ? String(c.hex) : '#4285f4',
      role: c?.role ? sanitizeWidgetString(c.role, 60) : undefined
    }));
  }
  if (typeof raw.defaultColor === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(raw.defaultColor)) {
    validated.defaultColor = raw.defaultColor;
  }

  // Charts
  if (raw.chartType && ['bar', 'line', 'area', 'pie'].includes(raw.chartType)) {
    validated.chartType = raw.chartType;
  }
  if (Array.isArray(raw.chartData || raw.data)) {
    const sourceData = Array.isArray(raw.chartData) ? raw.chartData : raw.data;
    validated.chartData = sourceData.slice(0, 40).map((d: any, idx: number) => ({
      label: sanitizeWidgetString(d?.label || d?.name || `Item ${idx + 1}`, 60),
      value: Number(d?.value ?? d?.y ?? 0) || 0,
      color: typeof d?.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(d.color) ? d.color : undefined,
      category: d?.category ? sanitizeWidgetString(d.category, 40) : undefined
    }));
  }
  if (typeof raw.unit === 'string') {
    validated.unit = sanitizeWidgetString(raw.unit, 24);
  }

  // Stats & Cards
  if (Array.isArray(raw.stats)) {
    validated.stats = raw.stats.slice(0, 12).map((s: any) => ({
      label: sanitizeWidgetString(s?.label || 'Metric', 80),
      value: typeof s?.value === 'number' ? s.value : sanitizeWidgetString(s?.value ?? '0', 80),
      delta: s?.delta ? sanitizeWidgetString(s.delta, 30) : undefined,
      trend: ['up', 'down', 'neutral'].includes(s?.trend) ? s.trend : 'neutral'
    }));
  }
  if (Array.isArray(raw.badges)) {
    validated.badges = raw.badges.slice(0, 8).map((b: any) => sanitizeWidgetString(b, 40));
  }

  // Interactive Controls / Form
  if (Array.isArray(raw.fields)) {
    const validKinds = new Set(['button', 'slider', 'switch', 'checkbox', 'radio', 'select', 'text', 'date']);
    validated.fields = raw.fields.slice(0, 20).map((f: any, idx: number): WidgetControlField => ({
      id: sanitizeWidgetString(f?.id || `field_${idx}`, 60),
      label: sanitizeWidgetString(f?.label || `Control ${idx + 1}`, 100),
      kind: validKinds.has(f?.kind) ? f.kind : 'text',
      value: f?.value,
      min: typeof f?.min === 'number' ? f.min : undefined,
      max: typeof f?.max === 'number' ? f.max : undefined,
      step: typeof f?.step === 'number' ? f.step : undefined,
      placeholder: f?.placeholder ? sanitizeWidgetString(f.placeholder, 120) : undefined,
      options: Array.isArray(f?.options)
        ? f.options.slice(0, 20).map((o: any) =>
            typeof o === 'string'
              ? { label: sanitizeWidgetString(o, 80), value: sanitizeWidgetString(o, 80) }
              : { label: sanitizeWidgetString(o?.label, 80), value: sanitizeWidgetString(o?.value, 80) }
          )
        : undefined,
      required: Boolean(f?.required)
    }));
  }
  if (typeof raw.submitLabel === 'string') {
    validated.submitLabel = sanitizeWidgetString(raw.submitLabel, 60);
  }
  if (typeof raw.actionId === 'string') {
    validated.actionId = sanitizeWidgetString(raw.actionId, 80);
  }

  // Calculator
  if (raw.calculatorMode && ['standard', 'scientific'].includes(raw.calculatorMode)) {
    validated.calculatorMode = raw.calculatorMode;
  }
  if (typeof raw.initialExpression === 'string') {
    validated.initialExpression = sanitizeWidgetString(raw.initialExpression, 80);
  }

  // Timer
  if (raw.timerMode && ['countdown', 'stopwatch'].includes(raw.timerMode)) {
    validated.timerMode = raw.timerMode;
  }
  if (typeof raw.initialSeconds === 'number' && !Number.isNaN(raw.initialSeconds)) {
    validated.initialSeconds = Math.max(0, Math.min(86400, Math.round(raw.initialSeconds)));
  }

  // Converter
  if (raw.converterCategory && ['length', 'weight', 'temperature', 'data', 'speed'].includes(raw.converterCategory)) {
    validated.converterCategory = raw.converterCategory;
  }

  // Planner / Checklist
  if (Array.isArray(raw.tasks)) {
    validated.tasks = raw.tasks.slice(0, 30).map((t: any, idx: number) => ({
      id: sanitizeWidgetString(t?.id || `task_${idx}`, 60),
      text: sanitizeWidgetString(typeof t === 'string' ? t : t?.text || t?.label || `Task ${idx + 1}`, 200),
      done: Boolean(t?.done),
      priority: ['low', 'medium', 'high'].includes(t?.priority) ? t.priority : 'medium'
    }));
  }

  // Developer widgets
  if (typeof raw.language === 'string') {
    validated.language = sanitizeWidgetString(raw.language, 40);
  }
  if (typeof raw.code === 'string') {
    validated.code = raw.code.slice(0, 30000);
  }
  if (Array.isArray(raw.outputLines)) {
    validated.outputLines = raw.outputLines.slice(0, 100).map((l: any) => sanitizeWidgetString(l, 300));
  }
  if (raw.repoMeta && typeof raw.repoMeta === 'object') {
    validated.repoMeta = {
      name: sanitizeWidgetString(raw.repoMeta.name || 'Repository', 120),
      description: raw.repoMeta.description ? sanitizeWidgetString(raw.repoMeta.description, 300) : undefined,
      stars: typeof raw.repoMeta.stars === 'number' ? raw.repoMeta.stars : undefined,
      forks: typeof raw.repoMeta.forks === 'number' ? raw.repoMeta.forks : undefined,
      language: raw.repoMeta.language ? sanitizeWidgetString(raw.repoMeta.language, 40) : undefined,
      url: typeof raw.repoMeta.url === 'string' && /^https?:\/\//i.test(raw.repoMeta.url) ? raw.repoMeta.url : undefined,
      permissions: Array.isArray(raw.repoMeta.permissions)
        ? raw.repoMeta.permissions.slice(0, 10).map((p: any) => sanitizeWidgetString(p, 60))
        : undefined
    };
  }

  // Diagram / Timeline
  if (Array.isArray(raw.nodes)) {
    validated.nodes = raw.nodes.slice(0, 20).map((n: any, idx: number) => ({
      id: sanitizeWidgetString(n?.id || `node_${idx}`, 60),
      label: sanitizeWidgetString(n?.label || n?.title || `Step ${idx + 1}`, 120),
      detail: n?.detail ? sanitizeWidgetString(n.detail, 240) : undefined,
      status: n?.status ? sanitizeWidgetString(n.status, 30) : undefined
    }));
  }

  // Game preview (note: rendered inside sandbox="allow-scripts" iframe, never in main DOM)
  if (typeof raw.gameGenre === 'string') {
    validated.gameGenre = sanitizeWidgetString(raw.gameGenre, 40);
  }
  if (typeof raw.gameHtml === 'string') {
    validated.gameHtml = raw.gameHtml.slice(0, 120000);
  }
  if (typeof raw.controlsHint === 'string') {
    validated.controlsHint = sanitizeWidgetString(raw.controlsHint, 200);
  }

  return validated;
}

/**
 * Parses raw code block text into a validated DynamicWidgetData object.
 */
export function parseWidgetBlock(
  rawCode: string,
  langTag: string
): { status: 'valid'; data: DynamicWidgetData } | { status: 'loading' } | { status: 'not_widget' } {
  const lowerLang = (langTag || '').toLowerCase().trim();
  const isExplicitWidgetBlock = lowerLang.startsWith('widget:') || lowerLang === 'widget';
  const explicitType = lowerLang.startsWith('widget:') ? lowerLang.split(':')[1] : undefined;

  if (!isExplicitWidgetBlock && lowerLang !== 'json') {
    return { status: 'not_widget' };
  }

  const trimmed = rawCode.trim();
  if (!trimmed) {
    return isExplicitWidgetBlock ? { status: 'loading' } : { status: 'not_widget' };
  }

  try {
    const parsed = JSON.parse(trimmed);
    // For ```json blocks, require explicit widget markers so normal JSON code examples stay as code blocks
    if (lowerLang === 'json' && !parsed.widgetType && !parsed.isWidget && !(parsed.type && VALID_WIDGET_TYPES.has(String(parsed.type).toLowerCase()) && (parsed.chartData || parsed.fields || parsed.calculatorMode || parsed.timerMode || parsed.converterCategory || parsed.tasks))) {
      return { status: 'not_widget' };
    }

    const validated = validateWidgetSchema(parsed, explicitType);
    if (validated) {
      return { status: 'valid', data: validated };
    }
  } catch {
    // While streaming, an incomplete widget JSON block should show a clean loading card instead of raw broken JSON
    if (isExplicitWidgetBlock) {
      return { status: 'loading' };
    }
  }

  return isExplicitWidgetBlock ? { status: 'loading' } : { status: 'not_widget' };
}

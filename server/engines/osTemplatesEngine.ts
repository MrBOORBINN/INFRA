import { saveWorkspaceFile } from '../executionEngine';

export interface OsTemplateEntry {
  id: string;
  name: string;
  category: 'game_dev' | 'architecture' | 'documentation';
  language: 'typescript' | 'markdown';
  defaultFilePath: string;
  description: string;
  content: string;
}

export const REUSABLE_FSM_TYPESCRIPT_CODE = `/**
 * Reusable Generic Finite State Machine (FSM) + Enemy AI Patrol/Attack Example
 * Provided by INFRA OS Developer Templates
 */

export interface State<TContext> {
  readonly name: string;
  enter(context: TContext): void;
  update(context: TContext, deltaTimeSec: number): string | null;
  exit(context: TContext): void;
}

export abstract class BaseState<TContext> implements State<TContext> {
  public abstract readonly name: string;

  public enter(_context: TContext): void {}

  /**
   * Executes frame/tick logic. Return a target state name to trigger a transition,
   * or null to remain in the current state.
   */
  public abstract update(context: TContext, deltaTimeSec: number): string | null;

  public exit(_context: TContext): void {}
}

export class StateMachine<TContext> {
  private readonly states = new Map<string, State<TContext>>();
  private currentState: State<TContext> | null = null;
  private readonly transitionLog: Array<{ from: string | null; to: string; timestamp: number }> = [];

  constructor(private readonly context: TContext) {}

  public registerState(state: State<TContext>): this {
    this.states.set(state.name, state);
    return this;
  }

  public setInitialState(stateName: string): void {
    const next = this.states.get(stateName);
    if (!next) {
      throw new Error(\`FSM Error: Unknown initial state "\${stateName}"\`);
    }
    this.currentState = next;
    this.transitionLog.push({ from: null, to: next.name, timestamp: Date.now() });
    this.currentState.enter(this.context);
  }

  public transitionTo(stateName: string): void {
    if (this.currentState?.name === stateName) return;
    const next = this.states.get(stateName);
    if (!next) {
      throw new Error(\`FSM Error: Cannot transition to unknown state "\${stateName}"\`);
    }
    const prevName = this.currentState?.name ?? null;
    if (this.currentState) {
      this.currentState.exit(this.context);
    }
    this.currentState = next;
    this.transitionLog.push({ from: prevName, to: next.name, timestamp: Date.now() });
    this.currentState.enter(this.context);
  }

  public update(deltaTimeSec: number): string | null {
    if (!this.currentState) {
      throw new Error('FSM Error: Call setInitialState() before update().');
    }
    const requestedNext = this.currentState.update(this.context, deltaTimeSec);
    if (requestedNext && requestedNext !== this.currentState.name) {
      this.transitionTo(requestedNext);
    }
    return this.currentState.name;
  }

  public getCurrentStateName(): string | null {
    return this.currentState?.name ?? null;
  }

  public getTransitionHistory() {
    return [...this.transitionLog];
  }
}

/* ============================================================================
 * Concrete Example: Enemy AI with PatrolState & AttackState
 * ========================================================================== */

export interface Vec2 {
  x: number;
  y: number;
}

export interface EnemyContext {
  id: string;
  position: Vec2;
  speed: number;
  waypoints: Vec2[];
  currentWaypointIndex: number;
  playerPosition: Vec2 | null;
  aggroRange: number;
  leashRange: number;
  attackCooldownSec: number;
  attackTimerSec: number;
  damagePerHit: number;
  events: string[];
}

function distanceBetween(a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return Math.hypot(dx, dy);
}

export class PatrolState extends BaseState<EnemyContext> {
  public readonly name = 'Patrol';

  public override enter(ctx: EnemyContext): void {
    ctx.events.push(\`[\${ctx.id}] Entered Patrol state\`);
  }

  public override update(ctx: EnemyContext, dt: number): string | null {
    if (ctx.playerPosition && distanceBetween(ctx.position, ctx.playerPosition) <= ctx.aggroRange) {
      return 'Attack';
    }

    if (ctx.waypoints.length === 0) return null;
    const target = ctx.waypoints[ctx.currentWaypointIndex];
    const dist = distanceBetween(ctx.position, target);

    if (dist <= 0.25) {
      ctx.currentWaypointIndex = (ctx.currentWaypointIndex + 1) % ctx.waypoints.length;
      return null;
    }

    const step = Math.min(dist, ctx.speed * dt);
    ctx.position.x += ((target.x - ctx.position.x) / dist) * step;
    ctx.position.y += ((target.y - ctx.position.y) / dist) * step;
    return null;
  }

  public override exit(ctx: EnemyContext): void {
    ctx.events.push(\`[\${ctx.id}] Exited Patrol state\`);
  }
}

export class AttackState extends BaseState<EnemyContext> {
  public readonly name = 'Attack';

  public override enter(ctx: EnemyContext): void {
    ctx.attackTimerSec = 0;
    ctx.events.push(\`[\${ctx.id}] Acquired target — entering Attack state\`);
  }

  public override update(ctx: EnemyContext, dt: number): string | null {
    if (!ctx.playerPosition || distanceBetween(ctx.position, ctx.playerPosition) > ctx.leashRange) {
      return 'Patrol';
    }

    const dist = distanceBetween(ctx.position, ctx.playerPosition);
    if (dist > 1.5) {
      const step = Math.min(dist - 1.5, ctx.speed * 1.25 * dt);
      ctx.position.x += ((ctx.playerPosition.x - ctx.position.x) / dist) * step;
      ctx.position.y += ((ctx.playerPosition.y - ctx.position.y) / dist) * step;
    }

    ctx.attackTimerSec = Math.max(0, ctx.attackTimerSec - dt);
    if (dist <= 1.75 && ctx.attackTimerSec <= 0) {
      ctx.attackTimerSec = ctx.attackCooldownSec;
      ctx.events.push(\`[\${ctx.id}] Attacked player for \${ctx.damagePerHit} damage!\`);
    }

    return null;
  }

  public override exit(ctx: EnemyContext): void {
    ctx.events.push(\`[\${ctx.id}] Target lost — returning to Patrol\`);
  }
}

export function createEnemyAiController(initialContext?: Partial<EnemyContext>) {
  const context: EnemyContext = {
    id: 'sentinel_01',
    position: { x: 0, y: 0 },
    speed: 4,
    waypoints: [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
    ],
    currentWaypointIndex: 1,
    playerPosition: null,
    aggroRange: 6,
    leashRange: 10,
    attackCooldownSec: 1.2,
    attackTimerSec: 0,
    damagePerHit: 15,
    events: [],
    ...initialContext,
  };

  const fsm = new StateMachine<EnemyContext>(context)
    .registerState(new PatrolState())
    .registerState(new AttackState());
  fsm.setInitialState('Patrol');

  return { fsm, context };
}
`;

export const DETAILED_GDD_MARKDOWN_TEMPLATE = `# Game Design Document (GDD) Template

## 1. Game Overview
- **Title**: *[Project Working Title]*
- **Genre & Perspective**: *[e.g., Action RPG / Top-Down Tactical Roguelike / 3D Platformer]*
- **Target Platform(s)**: *[PC, Web, Console, Mobile]*
- **Target Audience & ESRB/PEGI Rating**: *[Core demographic, playstyle expectations]*
- **High Concept Pitch (1–2 Sentences)**: *[Hook + Core Fantasy + Unique Twist]*
- **Design Pillars (3–4 Non-Negotiables)**:
  1. *[Pillar 1 — e.g., Responsive Risk-Reward Combat]*
  2. *[Pillar 2 — Meaningful Environmental Storytelling]*
  3. *[Pillar 3 — Readable Visual & Audio Feedback]*
- **Win / Loss & Session Loop**: *[How a 5-minute loop and full campaign resolve]*

---

## 2. Core Mechanics & Systems
### 2.1 Core Gameplay Loop
1. **Explore / Gather Intelligence**: Navigate zones, read environmental cues, manage stamina/resources.
2. **Engage / Decide**: Execute movement, abilities, stealth, or tactical AI interactions.
3. **Reward / Upgrade**: Collect currency, blueprint unlocks, or narrative keys; return or push deeper.

### 2.2 Controls & Player Actions
| Action | Keyboard / Mouse | Gamepad | Rules & Edge Cases |
|---|---|---|---|
| Move | WASD | Left Stick | Normalized diagonal velocity, coyote time 100ms |
| Primary Action | Left Click / J | X / Square | Input buffering window 150ms |
| Dodge / Dash | Space / Shift | B / Circle | Invulnerability frames (i-frames) 220ms, cooldown 0.9s |
| Interact | E | A / Cross | Context prompt within 2.0m radius |

### 2.3 Progression, Economy & AI Behavior
- **Player Stats & Scaling**: Health, stamina/energy, damage curves, soft/hard caps.
- **Enemy AI State Machine**: \`Idle -> Patrol -> Alert -> Attack -> Recover / Flee\` with clear telegraph windows before hitboxes activate.
- **Economy & Balance Formulas**: Currency sinks vs. faucets, drop-rate tables, difficulty scaling per stage/wave.

---

## 3. Narrative Design & Worldbuilding
- **Setting & Lore Foundation**: *[World era, conflict catalyst, faction dynamics]*
- **Main Story Arc (Three-Act Structure)**:
  - **Act I (Inciting Incident)**: Establish player motivation, stakes, and core antagonist threat.
  - **Act II (Escalation & Twist)**: Mid-game revelation forcing tactical/moral adaptation.
  - **Act III (Climax & Resolution)**: High-stakes confrontation testing every learned mechanic.
- **Key Characters & Factions**: Protagonist, mentor/ally, antagonist motivations, silhouettes, and voice tone.
- **Environmental & Diegetic Storytelling**: Audio logs, ruined architecture, dynamic NPC barks, UI diegesis.

---

## 4. Art Style & Audio Direction
- **Visual Direction**: *[Color palette, lighting contrast, silhouette hierarchy, shader/post-processing mood]*
- **Environment & Character Readability**:
  - Interactive objects use distinct rim lighting or high-value contrast against backgrounds.
  - Enemy attack telegraphs use consistent color coding (e.g., amber = blockable, crimson = unblockable).
- **UI / HUD Philosophy**: Minimal HUD during exploration; contextual status bars during combat; accessible typography and colorblind-safe iconography.
- **Audio & Soundscape**:
  - Dynamic adaptive music layers (ambient -> tension -> combat -> victory).
  - Distinct Foley and spatial SFX cues tied to animation anticipation frames.

---

## 5. Technical Architecture & Production Plan
- **Engine & Runtime Stack**: *[e.g., TypeScript + Canvas/WebGL/Three.js, Unity, Unreal, Godot]*
- **Core Module Architecture**:
  - **Simulation Layer**: Fixed-timestep game loop (\`dt\` clamped), deterministic entity update pipeline.
  - **AI & Gameplay Layer**: Generic \`StateMachine<TContext>\` controllers, event bus for decoupled combat/audio triggers, object pooling for projectiles/VFX.
  - **Save / Persistence Layer**: Versioned JSON/cloud save schema, checksum integrity, migration hooks.
  - **Input & Camera System**: Rebindable input map, buffered actions, damped follow camera with screen-shake trauma decay.
- **Performance Targets & Budgets**:
  - Target FPS: \`60 FPS\` steady frame time (\`< 16.6ms\` total CPU+GPU budget).
  - Memory Ceiling, Draw Call Budget, Asset Compression & LOD strategy.
- **Telemetry, QA & Milestones**:
  - **Vertical Slice (Milestone 1)**: 1 playable biome, 2 enemy archetypes, full HUD + save loop.
  - **Alpha (Feature Complete)** -> **Beta (Content & Balance Lock)** -> **Gold / Release Candidate**.
`;

export const OS_TEMPLATE_CATALOG: OsTemplateEntry[] = [
  {
    id: 'fsm_typescript',
    name: 'Reusable Finite State Machine + Enemy AI',
    category: 'game_dev',
    language: 'typescript',
    defaultFilePath: 'src/ai/StateMachine.ts',
    description:
      'Production-ready generic StateMachine<TContext>, BaseState<TContext>, and a full EnemyAI Patrol/Attack example.',
    content: REUSABLE_FSM_TYPESCRIPT_CODE,
  },
  {
    id: 'gdd_markdown',
    name: 'Game Design Document (GDD) Blueprint',
    category: 'documentation',
    language: 'markdown',
    defaultFilePath: 'docs/GAME_DESIGN_DOCUMENT.md',
    description:
      'Comprehensive GDD template covering Overview, Core Mechanics, Narrative Design, Art Style, and Technical Architecture.',
    content: DETAILED_GDD_MARKDOWN_TEMPLATE,
  },
];

export function listOsTemplates(): Array<Omit<OsTemplateEntry, 'content'> & { byteLength: number }> {
  return OS_TEMPLATE_CATALOG.map(({ content, ...meta }) => ({
    ...meta,
    byteLength: Buffer.byteLength(content, 'utf-8'),
  }));
}

export function getOsTemplate(templateId: string): OsTemplateEntry | null {
  return OS_TEMPLATE_CATALOG.find((t) => t.id === templateId) || null;
}

export function applyOsTemplateToWorkspace(params: {
  uid: string;
  workspaceId?: string;
  templateId: string;
  targetPath?: string;
}): { ok: boolean; path?: string; size?: number; templateId: string; error?: string } {
  const tpl = getOsTemplate(params.templateId);
  if (!tpl) {
    return { ok: false, templateId: params.templateId, error: `Template "${params.templateId}" not found.` };
  }
  const dest = (params.targetPath || tpl.defaultFilePath).trim();
  const saved = saveWorkspaceFile(params.uid, params.workspaceId || 'default', dest, tpl.content);
  return {
    ok: true,
    templateId: tpl.id,
    path: saved.path,
    size: saved.size,
  };
}

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { infraEventBus } from '../core/eventBus';
import {
  buildSanitizedChildEnv,
  getWorkspaceRootForUser,
  resolveSafeWorkspacePath,
  saveWorkspaceFile,
} from '../executionEngine';
import { checkOperationPermission } from '../permissionService';
import { redactSecrets } from '../safetyEngine';
import { createPreEditSnapshot } from './gitEngine';

const execFileAsync = promisify(execFile);

export type BlenderTaskMode = 'asset' | 'low_poly_prop' | 'environment' | 'archviz' | 'character_blockout';

export interface BlenderBinaryStatus {
  available: boolean;
  binaryPath: string | null;
  version: string | null;
  setupInstructions: string[];
}

export interface BlenderScriptSpec {
  taskPrompt?: string;
  mode?: BlenderTaskMode;
  assetName?: string;
  optimizeLowPoly?: boolean;
  targetTriangles?: number;
  blendOutputPath?: string;
  exportGltfPath?: string;
  objects?: Array<{
    name?: string;
    primitive?: 'cube' | 'uv_sphere' | 'ico_sphere' | 'cylinder' | 'cone' | 'torus' | 'plane';
    location?: [number, number, number];
    rotationEuler?: [number, number, number];
    scale?: [number, number, number];
    colorRgba?: [number, number, number, number];
    metallic?: number;
    roughness?: number;
    subsurfLevel?: number;
    bevelWidth?: number;
  }>;
}

export interface BlenderExecutionResult {
  ok: boolean;
  executed: boolean;
  binaryFound: boolean;
  blenderVersion?: string | null;
  code?: string;
  error?: string;
  setupInstructions?: string[];
  scriptPath?: string;
  stdout?: string;
  stderr?: string;
  generatedFiles: Array<{ path: string; bytes: number; format: 'blend' | 'glb' | 'gltf' | 'py' }>;
  logs: string[];
}

export interface BlenderInspectResult {
  ok: boolean;
  binaryFound: boolean;
  code?: string;
  filePath: string;
  format: 'blend' | 'glb' | 'gltf' | 'unknown';
  bytes: number;
  headerInfo?: Record<string, unknown>;
  scene?: {
    objects: Array<{ name: string; type: string; vertices?: number; faces?: number; location?: number[] }>;
    materials: string[];
    cameras: string[];
    lights: string[];
    animations: string[];
    collections?: string[];
  };
  error?: string;
  setupInstructions?: string[];
}

const DEFAULT_BLENDER_SETUP_INSTRUCTIONS = [
  'Install Blender 4.x (e.g. apt-get install blender / brew install --cask blender / blender.org/download).',
  'Ensure `blender` is on PATH or set BLENDER_BIN=/path/to/blender in server environment variables.',
  'Re-run the VOXEL Blender task once the runtime binary is available.',
];

function normalizeWorkspaceRelOutputPath(rawPath: string | undefined, defaultRel: string): string {
  const clean = (rawPath || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!clean) return defaultRel;
  if (clean.includes('..') || clean.includes('\0') || path.isAbsolute(clean)) {
    throw new Error(`Invalid workspace-relative path: "${rawPath}"`);
  }
  return clean;
}

export async function detectBlenderBinary(): Promise<BlenderBinaryStatus> {
  const candidates: string[] = [];
  if (process.env.BLENDER_BIN?.trim()) {
    candidates.push(process.env.BLENDER_BIN.trim());
  }
  try {
    const { stdout } = await execFileAsync('which', ['blender'], {
      timeout: 2000,
      env: buildSanitizedChildEnv(),
    });
    const resolved = String(stdout || '').trim();
    if (resolved) candidates.push(resolved);
  } catch {}

  candidates.push(
    '/usr/bin/blender',
    '/usr/local/bin/blender',
    '/snap/bin/blender',
    '/Applications/Blender.app/Contents/MacOS/Blender'
  );

  const seen = new Set<string>();
  for (const bin of candidates) {
    if (!bin || seen.has(bin)) continue;
    seen.add(bin);
    try {
      const { stdout } = await execFileAsync(bin, ['--version'], {
        timeout: 3500,
        maxBuffer: 256 * 1024,
        env: buildSanitizedChildEnv(),
      });
      const versionLine = String(stdout || '').split(/\r?\n/)[0]?.trim() || 'Blender';
      return {
        available: true,
        binaryPath: bin,
        version: versionLine,
        setupInstructions: DEFAULT_BLENDER_SETUP_INSTRUCTIONS,
      };
    } catch {}
  }

  return {
    available: false,
    binaryPath: null,
    version: null,
    setupInstructions: DEFAULT_BLENDER_SETUP_INSTRUCTIONS,
  };
}

export function validateBpyScriptSandbox(script: string): { allowed: boolean; errors: string[] } {
  const errors: string[] = [];
  const src = String(script || '');
  if (!src.trim()) {
    return { allowed: false, errors: ['Blender Python script cannot be empty.'] };
  }
  if (src.length > 80_000) {
    return { allowed: false, errors: ['Blender Python script exceeds 80KB safety cap.'] };
  }

  const forbiddenPatterns: Array<{ pattern: RegExp; reason: string }> = [
    {
      pattern: /\bimport\s+(?:[A-Za-z0-9_.\s]+,\s*)*subprocess\b|\bfrom\s+subprocess\s+import\b|\bsubprocess\s*\./,
      reason: 'subprocess module is forbidden in sandboxed bpy scripts.',
    },
    { pattern: /\bos\.(?:system|popen|execv|execl|spawn|fork|remove|unlink|rmdir)\b/, reason: 'Unsafe os execution/destructive calls are forbidden.' },
    { pattern: /\bshutil\.rmtree\b/, reason: 'shutil.rmtree is forbidden.' },
    {
      pattern: /\bimport\s+(?:[A-Za-z0-9_.\s]+,\s*)*(?:urllib|requests|httpx|aiohttp|socket|http|ftplib|ctypes|pty)\b|\b(?:urllib|requests|httpx|aiohttp|socket|http\.client|ftplib|ctypes|pty)\b/,
      reason: 'Network and low-level system modules are forbidden in Blender worker.',
    },
    { pattern: /\b(?:eval|exec|compile|__import__)\s*\(/, reason: 'Dynamic eval/exec/compile/__import__ calls are forbidden.' },
    { pattern: /(["'])(?:\/etc\/|\/root\/|\/proc\/|\/sys\/|\/var\/run\/|\.\.\/)/i, reason: 'Path traversal or sensitive host path reference detected.' },
  ];

  for (const rule of forbiddenPatterns) {
    if (rule.pattern.test(src)) {
      errors.push(rule.reason);
    }
  }

  return {
    allowed: errors.length === 0,
    errors,
  };
}

export async function compileCheckPythonSyntax(script: string, tmpDir: string): Promise<{ ok: boolean; error?: string }> {
  const pyFile = path.join(tmpDir, `.infra_check_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.py`);
  try {
    fs.mkdirSync(tmpDir, { recursive: true });
    fs.writeFileSync(pyFile, script, 'utf-8');
    try {
      await execFileAsync('python3', ['-m', 'py_compile', pyFile], {
        timeout: 4000,
        env: buildSanitizedChildEnv(),
      });
    } catch (err: any) {
      if (err?.code === 'ENOENT') {
        return { ok: true };
      }
      return {
        ok: false,
        error: redactSecrets(String(err?.stderr || err?.message || 'Python syntax verification failed.')),
      };
    }
    return { ok: true };
  } finally {
    try {
      if (fs.existsSync(pyFile)) fs.unlinkSync(pyFile);
      const pycacheDir = path.join(tmpDir, '__pycache__');
      if (fs.existsSync(pycacheDir)) fs.rmSync(pycacheDir, { recursive: true, force: true });
    } catch {}
  }
}

export function buildBlenderPythonScript(spec: BlenderScriptSpec): string {
  const safeAssetName =
    (spec.assetName || 'infra_asset')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .slice(0, 48) || 'infra_asset';

  const blendRel = normalizeWorkspaceRelOutputPath(
    spec.blendOutputPath,
    `assets/blender/${safeAssetName}.blend`
  );
  const gltfRel = normalizeWorkspaceRelOutputPath(
    spec.exportGltfPath,
    `assets/models/${safeAssetName}.glb`
  );

  const objects =
    Array.isArray(spec.objects) && spec.objects.length > 0
      ? spec.objects.slice(0, 32)
      : spec.mode === 'environment'
      ? [
          { name: 'GroundPlane', primitive: 'plane' as const, location: [0, 0, 0] as [number, number, number], scale: [10, 10, 1] as [number, number, number], colorRgba: [0.16, 0.28, 0.19, 1] as [number, number, number, number], roughness: 0.85 },
          { name: 'HeroPillar', primitive: 'cylinder' as const, location: [0, 0, 1.2] as [number, number, number], scale: [0.7, 0.7, 1.2] as [number, number, number], colorRgba: [0.45, 0.5, 0.58, 1] as [number, number, number, number], metallic: 0.25, roughness: 0.45, bevelWidth: 0.04 },
          { name: 'AccentCrystal', primitive: 'ico_sphere' as const, location: [0, 0, 2.8] as [number, number, number], scale: [0.5, 0.5, 0.7] as [number, number, number], colorRgba: [0.15, 0.78, 0.92, 1] as [number, number, number, number], metallic: 0.1, roughness: 0.15 },
        ]
      : [
          {
            name: safeAssetName,
            primitive: 'cube' as const,
            location: [0, 0, 0.5] as [number, number, number],
            scale: [1, 1, 1] as [number, number, number],
            colorRgba: [0.22, 0.6, 0.92, 1] as [number, number, number, number],
            metallic: 0.2,
            roughness: 0.35,
            bevelWidth: 0.05,
            subsurfLevel: spec.optimizeLowPoly ? 0 : 1,
          },
        ];

  const payloadJson = JSON.stringify({
    blendRel,
    gltfRel,
    optimizeLowPoly: Boolean(spec.optimizeLowPoly || spec.mode === 'low_poly_prop'),
    targetTriangles: spec.targetTriangles || 1200,
    objects,
  });

  return `import json
import math
import os
import bpy

SPEC = json.loads(${JSON.stringify(payloadJson)})

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.system = 'METRIC'

collection = bpy.data.collections.new('INFRA_Assets')
scene.collection.children.link(collection)

def create_pbr_material(name, rgba, metallic=0.0, roughness=0.5):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    if bsdf:
        bsdf.inputs['Base Color'].default_value = tuple(rgba)
        bsdf.inputs['Metallic'].default_value = float(metallic)
        bsdf.inputs['Roughness'].default_value = float(roughness)
    return mat

def add_primitive(obj_spec, idx):
    prim = obj_spec.get('primitive', 'cube')
    loc = tuple(obj_spec.get('location', [0, 0, 0]))
    if prim == 'uv_sphere':
        bpy.ops.mesh.primitive_uv_sphere_add(location=loc, segments=24, ring_count=12)
    elif prim == 'ico_sphere':
        bpy.ops.mesh.primitive_ico_sphere_add(location=loc, subdivisions=2)
    elif prim == 'cylinder':
        bpy.ops.mesh.primitive_cylinder_add(location=loc, vertices=16)
    elif prim == 'cone':
        bpy.ops.mesh.primitive_cone_add(location=loc, vertices=16)
    elif prim == 'torus':
        bpy.ops.mesh.primitive_torus_add(location=loc)
    elif prim == 'plane':
        bpy.ops.mesh.primitive_plane_add(location=loc)
    else:
        bpy.ops.mesh.primitive_cube_add(location=loc)

    obj = bpy.context.active_object
    obj.name = obj_spec.get('name') or f'Mesh_{idx}'
    rot = obj_spec.get('rotationEuler')
    if rot:
        obj.rotation_euler = tuple(float(v) for v in rot)
    scale = obj_spec.get('scale')
    if scale:
        obj.scale = tuple(float(v) for v in scale)

    for col in list(obj.users_collection):
        col.objects.unlink(obj)
    collection.objects.link(obj)

    bevel = float(obj_spec.get('bevelWidth', 0) or 0)
    if bevel > 0 and prim != 'plane':
        mod = obj.modifiers.new(name='Bevel', type='BEVEL')
        mod.width = bevel
        mod.segments = 2

    subsurf = int(obj_spec.get('subsurfLevel', 0) or 0)
    if subsurf > 0 and not SPEC['optimizeLowPoly']:
        mod = obj.modifiers.new(name='Subsurf', type='SUBSURF')
        mod.levels = min(2, subsurf)
        mod.render_levels = min(2, subsurf)

    if SPEC['optimizeLowPoly'] and len(obj.data.polygons) > 64:
        dec = obj.modifiers.new(name='LowPolyDecimate', type='DECIMATE')
        dec.ratio = 0.5

    mat = create_pbr_material(
        f"{obj.name}_Mat",
        obj_spec.get('colorRgba', [0.7, 0.7, 0.75, 1.0]),
        obj_spec.get('metallic', 0.1),
        obj_spec.get('roughness', 0.5),
    )
    obj.data.materials.append(mat)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    return obj

for i, spec_obj in enumerate(SPEC['objects']):
    add_primitive(spec_obj, i)

# Studio lighting & camera for clean Godot/render preview
light_data = bpy.data.lights.new(name='KeySun', type='SUN')
light_data.energy = 3.0
light_obj = bpy.data.objects.new(name='KeySun', object_data=light_data)
light_obj.location = (4.0, -4.0, 6.0)
light_obj.rotation_euler = (math.radians(45), 0.0, math.radians(35))
collection.objects.link(light_obj)

cam_data = bpy.data.cameras.new(name='MainCamera')
cam_obj = bpy.data.objects.new(name='MainCamera', object_data=cam_data)
cam_obj.location = (4.5, -4.5, 3.2)
cam_obj.rotation_euler = (math.radians(64), 0.0, math.radians(45))
collection.objects.link(cam_obj)
scene.camera = cam_obj

ws_root = os.getcwd()
blend_out = os.path.abspath(os.path.join(ws_root, SPEC['blendRel']))
gltf_out = os.path.abspath(os.path.join(ws_root, SPEC['gltfRel']))
os.makedirs(os.path.dirname(blend_out), exist_ok=True)
os.makedirs(os.path.dirname(gltf_out), exist_ok=True)

bpy.ops.wm.save_as_mainfile(filepath=blend_out)
export_format = 'GLTF_SEPARATE' if gltf_out.lower().endswith('.gltf') else 'GLB'
bpy.ops.export_scene.gltf(filepath=gltf_out, export_format=export_format, export_apply=True)
print(json.dumps({'savedBlend': SPEC['blendRel'], 'exportedGltf': SPEC['gltfRel'], 'objectCount': len(SPEC['objects'])}))
`;
}

export async function executeBlenderTask(params: {
  uid: string;
  workspaceId?: string;
  taskPrompt?: string;
  bpyScript?: string;
  mode?: BlenderTaskMode;
  assetName?: string;
  optimizeLowPoly?: boolean;
  blendOutputPath?: string;
  exportGltfPath?: string;
  objects?: BlenderScriptSpec['objects'];
  approved?: boolean;
}): Promise<BlenderExecutionResult> {
  const workspaceId = params.workspaceId || 'default';
  const permWrite = checkOperationPermission(params.uid, 'file_creation', {
    workspaceId,
    approved: params.approved,
  });
  if (!permWrite.allowed) {
    throw new Error(permWrite.reason || 'Workspace file write permission denied for Blender task.');
  }

  const permExec = checkOperationPermission(params.uid, 'terminal_access', {
    workspaceId,
    approved: params.approved,
  });
  if (!permExec.allowed) {
    throw new Error(permExec.reason || 'Blender execution requires terminal/worker execution permission.');
  }

  const wsRoot = getWorkspaceRootForUser(params.uid, workspaceId);
  const safeAssetName =
    (params.assetName || 'infra_asset')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .slice(0, 48) || 'infra_asset';

  const blendRel = normalizeWorkspaceRelOutputPath(
    params.blendOutputPath,
    `assets/blender/${safeAssetName}.blend`
  );
  const gltfRel = normalizeWorkspaceRelOutputPath(
    params.exportGltfPath,
    `assets/models/${safeAssetName}.glb`
  );
  // Confine output targets strictly to workspace root
  resolveSafeWorkspacePath(params.uid, workspaceId, blendRel);
  resolveSafeWorkspacePath(params.uid, workspaceId, gltfRel);

  const script =
    params.bpyScript && params.bpyScript.trim()
      ? params.bpyScript
      : buildBlenderPythonScript({
          taskPrompt: params.taskPrompt,
          mode: params.mode,
          assetName: safeAssetName,
          optimizeLowPoly: params.optimizeLowPoly,
          blendOutputPath: blendRel,
          exportGltfPath: gltfRel,
          objects: params.objects,
        });

  const sandboxCheck = validateBpyScriptSandbox(script);
  if (!sandboxCheck.allowed) {
    return {
      ok: false,
      executed: false,
      binaryFound: false,
      code: 'BLENDER_SCRIPT_UNSAFE',
      error: sandboxCheck.errors.join(' '),
      generatedFiles: [],
      logs: sandboxCheck.errors,
    };
  }

  const pySyntax = await compileCheckPythonSyntax(script, path.join(wsRoot, '.infra_blender'));
  if (!pySyntax.ok) {
    return {
      ok: false,
      executed: false,
      binaryFound: false,
      code: 'BLENDER_PYTHON_SYNTAX_ERROR',
      error: pySyntax.error || 'Python syntax check failed.',
      generatedFiles: [],
      logs: [pySyntax.error || 'Python syntax error'],
    };
  }

  const scriptRelPath = `.infra_blender/${safeAssetName}_${Date.now()}.py`;
  const savedScript = saveWorkspaceFile(params.uid, workspaceId, scriptRelPath, script);
  const scriptAbsPath = resolveSafeWorkspacePath(params.uid, workspaceId, savedScript.path);

  const binary = await detectBlenderBinary();
  if (!binary.available || !binary.binaryPath) {
    return {
      ok: false,
      executed: false,
      binaryFound: false,
      blenderVersion: null,
      code: 'BLENDER_BINARY_MISSING',
      error:
        'Blender runtime binary was not found on this host (PATH or BLENDER_BIN). Validated bpy script was saved, but 3D execution did not run.',
      setupInstructions: binary.setupInstructions,
      scriptPath: savedScript.path,
      generatedFiles: [{ path: savedScript.path, bytes: savedScript.size, format: 'py' }],
      logs: [
        `[Blender] Validated bpy script saved to "${savedScript.path}".`,
        '[Blender] Missing host binary: configure BLENDER_BIN or install Blender 4.x to execute headless bpy rendering/export.',
      ],
    };
  }

  try {
    await createPreEditSnapshot({
      uid: params.uid,
      workspaceId,
      reason: `Before Blender task (${safeAssetName})`,
    });
  } catch {}

  try {
    const { stdout, stderr } = await execFileAsync(
      binary.binaryPath,
      ['--background', '--factory-startup', '--python', scriptAbsPath],
      {
        cwd: wsRoot,
        timeout: 60_000,
        maxBuffer: 2 * 1024 * 1024,
        env: buildSanitizedChildEnv(),
      }
    );

    const generatedFiles: BlenderExecutionResult['generatedFiles'] = [
      { path: savedScript.path, bytes: savedScript.size, format: 'py' },
    ];

    for (const candidateRel of [blendRel, gltfRel]) {
      try {
        const abs = resolveSafeWorkspacePath(params.uid, workspaceId, candidateRel);
        if (fs.existsSync(abs)) {
          const stat = fs.statSync(abs);
          const ext = path.extname(candidateRel).toLowerCase();
          const fmt = ext === '.blend' ? 'blend' : ext === '.gltf' ? 'gltf' : 'glb';
          generatedFiles.push({ path: candidateRel, bytes: stat.size, format: fmt });
        }
      } catch {}
    }

    const cleanStdout = redactSecrets(String(stdout || '')).slice(0, 4000);
    const cleanStderr = redactSecrets(String(stderr || '')).slice(0, 2000);

    await infraEventBus.publish({
      domain: 'agent.workflow',
      eventType: 'blender.task.executed',
      uid: params.uid,
      workspaceId,
      payload: {
        blenderVersion: binary.version,
        generatedCount: generatedFiles.length,
        blendRel,
        gltfRel,
      },
    });

    return {
      ok: true,
      executed: true,
      binaryFound: true,
      blenderVersion: binary.version,
      scriptPath: savedScript.path,
      stdout: cleanStdout,
      stderr: cleanStderr,
      generatedFiles,
      logs: [
        `[Blender] Executed via ${binary.version || binary.binaryPath}`,
        ...generatedFiles.map((g) => `[Output] ${g.path} (${g.bytes} bytes)`),
      ],
    };
  } catch (err: any) {
    const errOut = redactSecrets(String(err?.stderr || err?.stdout || err?.message || 'Blender execution failed.')).slice(0, 3000);
    return {
      ok: false,
      executed: true,
      binaryFound: true,
      blenderVersion: binary.version,
      code: 'BLENDER_EXECUTION_FAILED',
      scriptPath: savedScript.path,
      error: errOut,
      stderr: errOut,
      generatedFiles: [{ path: savedScript.path, bytes: savedScript.size, format: 'py' }],
      logs: [`[Blender Error] ${errOut}`],
    };
  }
}

export async function inspectBlenderProject(params: {
  uid: string;
  workspaceId?: string;
  relativePath: string;
}): Promise<BlenderInspectResult> {
  const workspaceId = params.workspaceId || 'default';
  const cleanRel = normalizeWorkspaceRelOutputPath(params.relativePath, '');
  const absPath = resolveSafeWorkspacePath(params.uid, workspaceId, cleanRel);
  if (!fs.existsSync(absPath) || fs.statSync(absPath).isDirectory()) {
    throw new Error(`Blender/3D asset not found: "${cleanRel}"`);
  }

  const stat = fs.statSync(absPath);
  const ext = path.extname(cleanRel).toLowerCase();

  if (ext === '.gltf') {
    const rawJson = JSON.parse(fs.readFileSync(absPath, 'utf-8'));
    const objects = Array.isArray(rawJson.nodes)
      ? rawJson.nodes.slice(0, 64).map((n: any, idx: number) => ({
          name: n?.name || `Node_${idx}`,
          type: typeof n?.mesh === 'number' ? 'MESH' : 'EMPTY',
          location: Array.isArray(n?.translation) ? n.translation : undefined,
        }))
      : [];
    return {
      ok: true,
      binaryFound: true,
      filePath: cleanRel,
      format: 'gltf',
      bytes: stat.size,
      headerInfo: { generator: rawJson.asset?.generator, version: rawJson.asset?.version },
      scene: {
        objects,
        materials: Array.isArray(rawJson.materials) ? rawJson.materials.map((m: any, i: number) => m?.name || `Material_${i}`) : [],
        cameras: Array.isArray(rawJson.cameras) ? rawJson.cameras.map((c: any, i: number) => c?.name || `Camera_${i}`) : [],
        lights: [],
        animations: Array.isArray(rawJson.animations) ? rawJson.animations.map((a: any, i: number) => a?.name || `Animation_${i}`) : [],
      },
    };
  }

  if (ext === '.glb') {
    const buf = fs.readFileSync(absPath);
    if (buf.length < 20 || buf.readUInt32LE(0) !== 0x46546c67) {
      return {
        ok: false,
        binaryFound: true,
        code: 'INVALID_GLB',
        filePath: cleanRel,
        format: 'glb',
        bytes: stat.size,
        error: 'File does not contain a valid GLB v2 header.',
      };
    }
    const version = buf.readUInt32LE(4);
    const jsonChunkLen = buf.readUInt32LE(12);
    const jsonChunkType = buf.readUInt32LE(16);
    if (jsonChunkType !== 0x4e4f534a || 20 + jsonChunkLen > buf.length) {
      return {
        ok: false,
        binaryFound: true,
        code: 'INVALID_GLB_CHUNK',
        filePath: cleanRel,
        format: 'glb',
        bytes: stat.size,
        error: 'GLB JSON chunk is missing or truncated.',
      };
    }
    const parsed = JSON.parse(buf.subarray(20, 20 + jsonChunkLen).toString('utf-8'));
    return {
      ok: true,
      binaryFound: true,
      filePath: cleanRel,
      format: 'glb',
      bytes: stat.size,
      headerInfo: { glbVersion: version, generator: parsed.asset?.generator },
      scene: {
        objects: Array.isArray(parsed.nodes)
          ? parsed.nodes.slice(0, 64).map((n: any, idx: number) => ({
              name: n?.name || `Node_${idx}`,
              type: typeof n?.mesh === 'number' ? 'MESH' : 'EMPTY',
              location: Array.isArray(n?.translation) ? n.translation : undefined,
            }))
          : [],
        materials: Array.isArray(parsed.materials) ? parsed.materials.map((m: any, i: number) => m?.name || `Material_${i}`) : [],
        cameras: Array.isArray(parsed.cameras) ? parsed.cameras.map((c: any, i: number) => c?.name || `Camera_${i}`) : [],
        lights: [],
        animations: Array.isArray(parsed.animations) ? parsed.animations.map((a: any, i: number) => a?.name || `Animation_${i}`) : [],
      },
    };
  }

  if (ext === '.blend') {
    const headerBuf = fs.readFileSync(absPath).subarray(0, 16);
    const asciiMagic = headerBuf.subarray(0, 7).toString('ascii');
    const isGzip = headerBuf[0] === 0x1f && headerBuf[1] === 0x8b;
    const headerInfo = {
      magic: asciiMagic === 'BLENDER' ? 'BLENDER' : isGzip ? 'BLENDER_GZIP' : 'UNKNOWN',
      blenderFileVersion: asciiMagic === 'BLENDER' ? headerBuf.subarray(9, 12).toString('ascii') : undefined,
    };

    const binary = await detectBlenderBinary();
    if (!binary.available || !binary.binaryPath) {
      return {
        ok: false,
        binaryFound: false,
        code: 'BLENDER_BINARY_MISSING',
        filePath: cleanRel,
        format: 'blend',
        bytes: stat.size,
        headerInfo,
        error: 'Blender binary is required to inspect internal scene objects of a .blend file.',
        setupInstructions: binary.setupInstructions,
      };
    }

    const inspectScript = `import json, bpy
data = {
  'objects': [{'name': o.name, 'type': o.type, 'vertices': len(o.data.vertices) if o.type == 'MESH' and o.data else 0, 'faces': len(o.data.polygons) if o.type == 'MESH' and o.data else 0, 'location': [round(v, 3) for v in o.location]} for o in bpy.data.objects],
  'materials': [m.name for m in bpy.data.materials],
  'cameras': [c.name for c in bpy.data.cameras],
  'lights': [l.name for l in bpy.data.lights],
  'animations': [a.name for a in bpy.data.actions],
  'collections': [c.name for c in bpy.data.collections],
}
print('__INFRA_BLEND_INSPECT__' + json.dumps(data))
`;
    const wsRoot = getWorkspaceRootForUser(params.uid, workspaceId);
    const inspectPyAbs = path.join(wsRoot, '.infra_blender', `inspect_${Date.now()}.py`);
    fs.mkdirSync(path.dirname(inspectPyAbs), { recursive: true });
    fs.writeFileSync(inspectPyAbs, inspectScript, 'utf-8');
    try {
      const { stdout } = await execFileAsync(
        binary.binaryPath,
        ['--background', absPath, '--python', inspectPyAbs],
        {
          cwd: wsRoot,
          timeout: 30_000,
          maxBuffer: 2 * 1024 * 1024,
          env: buildSanitizedChildEnv(),
        }
      );
      const markerLine = String(stdout || '')
        .split(/\r?\n/)
        .find((l) => l.includes('__INFRA_BLEND_INSPECT__'));
      if (!markerLine) {
        return {
          ok: false,
          binaryFound: true,
          code: 'BLENDER_INSPECT_EMPTY',
          filePath: cleanRel,
          format: 'blend',
          bytes: stat.size,
          headerInfo,
          error: 'Blender did not emit scene inspection payload.',
        };
      }
      const parsed = JSON.parse(markerLine.split('__INFRA_BLEND_INSPECT__')[1]);
      return {
        ok: true,
        binaryFound: true,
        filePath: cleanRel,
        format: 'blend',
        bytes: stat.size,
        headerInfo,
        scene: parsed,
      };
    } finally {
      try {
        if (fs.existsSync(inspectPyAbs)) fs.unlinkSync(inspectPyAbs);
      } catch {}
    }
  }

  return {
    ok: false,
    binaryFound: false,
    code: 'UNSUPPORTED_3D_FORMAT',
    filePath: cleanRel,
    format: 'unknown',
    bytes: stat.size,
    error: 'Supported 3D asset formats are .blend, .glb, and .gltf.',
  };
}

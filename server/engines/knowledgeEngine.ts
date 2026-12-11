import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {
  detectWorkspaceProject,
  isPathIgnoredByRules,
  listWorkspaceFiles,
  loadWorkspaceIgnoreRules,
  resolveSafeWorkspacePath,
} from '../executionEngine';

export interface ProjectKnowledgeGraph {
  workspaceId: string;
  detectedStack: string[];
  filesCount: number;
  modules: Array<{
    path: string;
    imports: string[];
    exports: string[];
    routes: string[];
  }>;
  apiEndpoints: string[];
  architectureMarkdown: string;
}

export async function generateProjectKnowledgeGraph(
  uid: string,
  workspaceId: string = 'default'
): Promise<ProjectKnowledgeGraph> {
  const proj = await detectWorkspaceProject(uid, workspaceId);
  const ignoreRules = loadWorkspaceIgnoreRules(uid, workspaceId);
  const files = listWorkspaceFiles(uid, workspaceId).filter((f) => !f.isDirectory && f.size <= 512 * 1024);

  const modules: ProjectKnowledgeGraph['modules'] = [];
  const apiEndpoints = new Set<string>();

  for (const f of files) {
    if (isPathIgnoredByRules(f.path, ignoreRules)) continue;
    if (!/\.(ts|tsx|js|jsx|py|go|rs)$/.test(f.path)) continue;

    let raw = '';
    try {
      raw = fs.readFileSync(resolveSafeWorkspacePath(uid, workspaceId, f.path), 'utf-8');
    } catch {
      continue;
    }

    const imports: string[] = [];
    const exportsList: string[] = [];
    const routes: string[] = [];

    if (/\.(ts|tsx|js|jsx)$/.test(f.path)) {
      try {
        const sf = ts.createSourceFile(f.path, raw, ts.ScriptTarget.Latest, true);
        ts.forEachChild(sf, (node) => {
          if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
            imports.push(node.moduleSpecifier.text);
          } else if (
            (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) &&
            node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
            node.name
          ) {
            exportsList.push(node.name.text);
          }
        });
      } catch {}
    }

    for (const rm of raw.matchAll(/\bapp\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/gi)) {
      const ep = `${rm[1].toUpperCase()} ${rm[2]}`;
      routes.push(ep);
      apiEndpoints.add(ep);
    }

    modules.push({
      path: f.path,
      imports: Array.from(new Set(imports)).slice(0, 25),
      exports: Array.from(new Set(exportsList)).slice(0, 25),
      routes: Array.from(new Set(routes)),
    });
    if (modules.length >= 120) break;
  }

  const endpointList = Array.from(apiEndpoints).sort();
  const architectureMarkdown = [
    `# Project Architecture Overview (${workspaceId})`,
    '',
    `- **Detected Stack**: ${proj.projectTypes.join(', ') || 'Generic'}`,
    `- **Indexed Source Modules**: ${modules.length}`,
    `- **Exposed Endpoints**: ${endpointList.length}`,
    '',
    '## Key Modules & Symbols',
    ...modules
      .filter((m) => m.exports.length > 0 || m.routes.length > 0)
      .slice(0, 30)
      .map((m) => `- \`${m.path}\`: exports=[${m.exports.join(', ') || 'none'}]${m.routes.length ? ` routes=[${m.routes.join(', ')}]` : ''}`),
    '',
    '## API Endpoints',
    ...(endpointList.length ? endpointList.map((e) => `- \`${e}\``) : ['- No HTTP endpoints detected']),
    '',
  ].join('\n');

  return {
    workspaceId,
    detectedStack: proj.projectTypes,
    filesCount: files.length,
    modules,
    apiEndpoints: endpointList,
    architectureMarkdown,
  };
}

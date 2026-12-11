import fs from 'node:fs';
import { infraEventBus } from '../core/eventBus';
import { listWorkspaceFiles, resolveSafeWorkspacePath } from '../executionEngine';

export type DatabaseDialect = 'postgresql' | 'mysql' | 'sqlite' | 'prisma' | 'drizzle' | 'typeorm' | 'mongoose';

export interface SchemaColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  isPrimaryKey: boolean;
  references?: string;
}

export interface SchemaTableInfo {
  name: string;
  dialect: DatabaseDialect;
  sourceFile: string;
  columns: SchemaColumnInfo[];
  indexes: string[];
}

export interface DatabaseAnalysisReport {
  detectedDialects: DatabaseDialect[];
  tables: SchemaTableInfo[];
  relationships: Array<{ fromTable: string; fromColumn: string; toTarget: string }>;
  missingForeignKeyIndexes: Array<{ table: string; column: string; suggestion: string }>;
  nPlusOneRisks: Array<{ file: string; line: number; snippet: string }>;
}

export function introspectWorkspaceDatabase(uid: string, workspaceId: string = 'default'): DatabaseAnalysisReport {
  const files = listWorkspaceFiles(uid, workspaceId).filter((f) => !f.isDirectory && f.size <= 512 * 1024);
  const detectedDialects = new Set<DatabaseDialect>();
  const tables: SchemaTableInfo[] = [];
  const relationships: DatabaseAnalysisReport['relationships'] = [];
  const nPlusOneRisks: DatabaseAnalysisReport['nPlusOneRisks'] = [];

  for (const f of files) {
    let raw = '';
    try {
      raw = fs.readFileSync(resolveSafeWorkspacePath(uid, workspaceId, f.path), 'utf-8');
    } catch {
      continue;
    }

    // 1. Prisma schema
    if (f.path.endsWith('.prisma')) {
      detectedDialects.add('prisma');
      for (const m of raw.matchAll(/model\s+([A-Za-z0-9_]+)\s*\{([\s\S]*?)\}/g)) {
        const modelName = m[1];
        const body = m[2];
        const columns: SchemaColumnInfo[] = [];
        const indexes: string[] = [];
        for (const line of body.split(/\r?\n/)) {
          const trim = line.trim();
          if (!trim || trim.startsWith('//')) continue;
          if (trim.startsWith('@@index')) {
            indexes.push(trim);
            continue;
          }
          const fm = /^([A-Za-z0-9_]+)\s+([A-Za-z0-9_]+)(\?)?/.exec(trim);
          if (fm) {
            const colName = fm[1];
            const colType = fm[2];
            const isPk = /@id\b/.test(trim);
            const relMatch = /@relation\(fields:\s*\[([^\]]+)\],\s*references:\s*\[([^\]]+)\]/.exec(trim);
            if (relMatch) {
              relationships.push({
                fromTable: modelName,
                fromColumn: relMatch[1].trim(),
                toTarget: `${colType}.${relMatch[2].trim()}`,
              });
            }
            columns.push({ name: colName, type: colType, nullable: Boolean(fm[3]), isPrimaryKey: isPk });
          }
        }
        tables.push({ name: modelName, dialect: 'prisma', sourceFile: f.path, columns, indexes });
      }
    }

    // 2. SQL DDL files
    if (f.path.endsWith('.sql')) {
      const dialect: DatabaseDialect = /AUTOINCREMENT/i.test(raw)
        ? 'sqlite'
        : /AUTO_INCREMENT|ENGINE=InnoDB/i.test(raw)
        ? 'mysql'
        : 'postgresql';
      detectedDialects.add(dialect);
      for (const m of raw.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([A-Za-z0-9_]+)["`]?\s*\(([\s\S]*?)\);/gi)) {
        const tableName = m[1];
        const colsRaw: string[] = [];
        let curCol = '';
        let depth = 0;
        for (const ch of m[2]) {
          if (ch === '(') depth += 1;
          else if (ch === ')' && depth > 0) depth -= 1;
          if (ch === ',' && depth === 0) {
            colsRaw.push(curCol);
            curCol = '';
          } else {
            curCol += ch;
          }
        }
        if (curCol.trim()) colsRaw.push(curCol);

        const columns: SchemaColumnInfo[] = [];
        for (const c of colsRaw) {
          const t = c.trim();
          const cm = /^["`]?([A-Za-z0-9_]+)["`]?\s+([A-Za-z0-9_()]+)/.exec(t);
          if (cm && !/^(PRIMARY|FOREIGN|CONSTRAINT|UNIQUE|INDEX)$/i.test(cm[1])) {
            const refM = /REFERENCES\s+["`]?([A-Za-z0-9_]+)["`]?\s*\(["`]?([A-Za-z0-9_]+)["`]?\)/i.exec(t);
            const references = refM ? `${refM[1]}.${refM[2]}` : undefined;
            if (references) {
              relationships.push({ fromTable: tableName, fromColumn: cm[1], toTarget: references });
            }
            columns.push({
              name: cm[1],
              type: cm[2],
              nullable: !/NOT\s+NULL/i.test(t),
              isPrimaryKey: /PRIMARY\s+KEY/i.test(t),
              references,
            });
          }
        }
        tables.push({ name: tableName, dialect, sourceFile: f.path, columns, indexes: [] });
      }
    }

    // 3. Drizzle ORM
    if (/\.(ts|js)$/.test(f.path) && /(pgTable|sqliteTable|mysqlTable)\(/.test(raw)) {
      detectedDialects.add('drizzle');
      for (const m of raw.matchAll(/(?:pgTable|sqliteTable|mysqlTable)\(\s*['"]([A-Za-z0-9_]+)['"]/g)) {
        tables.push({
          name: m[1],
          dialect: 'drizzle',
          sourceFile: f.path,
          columns: [],
          indexes: [],
        });
      }
    }

    // 4. TypeORM / Mongoose detection
    if (/\.(ts|js)$/.test(f.path) && /@Entity\b/.test(raw)) detectedDialects.add('typeorm');
    if (/\.(ts|js)$/.test(f.path) && /new\s+(?:mongoose\.)?Schema\s*\(/.test(raw)) detectedDialects.add('mongoose');

    // 5. Static N+1 loop query detection
    if (/\.(ts|tsx|js|jsx|py)$/.test(f.path)) {
      const lines = raw.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (/\b(for|while)\s*\(|\.map\(\s*async/.test(lines[i])) {
          const window = lines.slice(i, Math.min(lines.length, i + 6)).join('\n');
          if (/await\s+.*\.(?:findOne|findUnique|findMany|query|execute|select)\(/i.test(window)) {
            nPlusOneRisks.push({
              file: f.path,
              line: i + 1,
              snippet: lines[i].trim().slice(0, 120),
            });
          }
        }
      }
    }
  }

  // Missing FK index recommendations
  const missingForeignKeyIndexes: DatabaseAnalysisReport['missingForeignKeyIndexes'] = [];
  for (const rel of relationships) {
    const tbl = tables.find((t) => t.name === rel.fromTable);
    const hasIndex = tbl?.indexes.some((ix) => ix.includes(rel.fromColumn));
    if (!hasIndex) {
      missingForeignKeyIndexes.push({
        table: rel.fromTable,
        column: rel.fromColumn,
        suggestion: `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_${rel.fromTable}_${rel.fromColumn} ON "${rel.fromTable}" ("${rel.fromColumn}");`,
      });
    }
  }

  return {
    detectedDialects: Array.from(detectedDialects),
    tables,
    relationships,
    missingForeignKeyIndexes,
    nPlusOneRisks: nPlusOneRisks.slice(0, 30),
  };
}

export async function generateSafeMigrationPlan(params: {
  uid: string;
  workspaceId?: string;
  tableName: string;
  action: 'create_table' | 'add_column' | 'add_index';
  dialect?: 'postgresql' | 'mysql' | 'sqlite';
  columnName?: string;
  columnType?: string;
  nullable?: boolean;
}): Promise<{
  safe: boolean;
  upSql: string;
  rollbackSql: string;
  warnings: string[];
}> {
  const workspaceId = params.workspaceId || 'default';
  const dialect = params.dialect || 'postgresql';
  const safeTable = params.tableName.replace(/[^a-zA-Z0-9_]/g, '');
  const safeCol = (params.columnName || 'created_at').replace(/[^a-zA-Z0-9_]/g, '');
  const safeType = (params.columnType || 'TEXT').replace(/[^a-zA-Z0-9_(),\s]/g, '');
  const warnings: string[] = [];

  if (!safeTable) {
    throw new Error('Valid tableName is required.');
  }

  let upSql = '';
  let rollbackSql = '';

  if (params.action === 'create_table') {
    const pkDef = dialect === 'postgresql' ? 'id TEXT PRIMARY KEY' : 'id VARCHAR(128) PRIMARY KEY';
    upSql = `BEGIN;\nCREATE TABLE IF NOT EXISTS "${safeTable}" (\n  ${pkDef},\n  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP\n);\nCOMMIT;`;
    rollbackSql = `BEGIN;\n-- Review before executing in production:\nDROP TABLE IF EXISTS "${safeTable}";\nCOMMIT;`;
  } else if (params.action === 'add_index') {
    const concurrent = dialect === 'postgresql' ? ' CONCURRENTLY' : '';
    upSql = `CREATE INDEX${concurrent} IF NOT EXISTS "idx_${safeTable}_${safeCol}" ON "${safeTable}" ("${safeCol}");`;
    rollbackSql = `DROP INDEX IF EXISTS "idx_${safeTable}_${safeCol}";`;
  } else {
    if (params.nullable === false) {
      warnings.push('Adding a NOT NULL column without DEFAULT can lock or fail on populated tables; prefer NULLABLE + backfill + constraint.');
    }
    const nullClause = params.nullable === false ? ' NOT NULL' : '';
    upSql = `BEGIN;\nALTER TABLE "${safeTable}" ADD COLUMN "${safeCol}" ${safeType}${nullClause};\nCOMMIT;`;
    rollbackSql = `BEGIN;\nALTER TABLE "${safeTable}" DROP COLUMN IF EXISTS "${safeCol}";\nCOMMIT;`;
  }

  await infraEventBus.publish({
    domain: 'db.migration',
    eventType: 'db.migration.planned',
    uid: params.uid,
    workspaceId,
    payload: { table: safeTable, action: params.action, dialect },
  });

  return {
    safe: warnings.length === 0,
    upSql,
    rollbackSql,
    warnings,
  };
}

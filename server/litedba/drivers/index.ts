import type { DbDriverType } from '../../../shared/litedba.js';
import { mysqlDriver } from './mysqlDriver.js';
import { postgresDriver } from './postgresDriver.js';
import { sqliteDriver } from './sqliteDriver.js';
import type { DbDriver } from './types.js';

export function getDriver(type: DbDriverType): DbDriver {
  switch (type) {
    case 'postgresql':
      return postgresDriver;
    case 'mysql':
      return mysqlDriver;
    case 'sqlite':
      return sqliteDriver;
    default:
      throw new Error(`Unsupported or disabled driver: ${type}`);
  }
}

/** Detect write/DDL SQL statements so read-only & Prod confirm-before-write guards can enforce safety. */
export function isWriteSql(sql: string): boolean {
  const cleaned = sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .trim();
  const firstWord = cleaned.split(/\s+/)[0]?.toUpperCase() ?? '';
  if (!firstWord) return false;
  const readOnlyPrefixes = new Set(['SELECT', 'SHOW', 'EXPLAIN', 'DESCRIBE', 'DESC', 'PRAGMA', 'WITH']);
  if (firstWord === 'WITH') {
    // Check if CTE is followed by INSERT/UPDATE/DELETE
    return /\b(INSERT|UPDATE|DELETE|MERGE)\b/i.test(cleaned);
  }
  if (firstWord === 'PRAGMA') {
    return /=/.test(cleaned);
  }
  return !readOnlyPrefixes.has(firstWord);
}

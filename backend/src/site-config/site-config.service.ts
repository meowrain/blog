import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { promises as fs } from 'fs';
import path from 'path';
import { FileService } from '../common/file.service';
import { BACKUP_AREAS, PATHS } from '../common/constants';
import {
  deepEqual,
  describeExports,
  evaluateConfig,
  getSyntaxErrors,
  patchConfigSource,
} from './config-ast.util';
import { CONFIG_SECTIONS, validateConfigPatch } from './config-schema';

export interface SiteConfigSnapshot {
  /** Evaluated values of every export (supported ones). */
  values: Record<string, unknown>;
  /** Section/field metadata for rendering the form. */
  sections: typeof CONFIG_SECTIONS;
  /** Raw source text of the module. */
  source: string;
  /** Exports that could not be statically evaluated (readonly in the UI). */
  unsupported: Record<string, string>;
  filePath: string;
  updatedAt: string;
}

/** One config entry: dotted path relative to the export object and its new value. */
export type ConfigPatch = Record<string, unknown>;

@Injectable()
export class SiteConfigService {
  private readonly logger = new Logger(SiteConfigService.name);
  private readonly fileService: FileService;
  private readonly rootDir: string;
  private readonly configFile: string;

  constructor(
    configFile: string = PATHS.CONFIG_FILE,
    fileService?: FileService,
    rootDir: string = PATHS.ROOT,
  ) {
    this.configFile = configFile;
    this.rootDir = rootDir;
    this.fileService =
      fileService ?? new FileService(rootDir, BACKUP_AREAS.CONFIG);
  }

  async getSnapshot(): Promise<SiteConfigSnapshot> {
    const source = await this.readSource();
    const { values, errors } = evaluateConfig(source);
    const stats = await fs.stat(this.configFile);
    return {
      values,
      sections: CONFIG_SECTIONS,
      source,
      unsupported: errors,
      filePath: path
        .relative(this.rootDir, this.configFile)
        .replace(/\\/g, '/'),
      updatedAt: stats.mtime.toISOString(),
    };
  }

  /**
   * Apply a batch of dotted-path changes to src/config.ts.
   *
   * Safety chain:
   *   1. reject unknown paths / wrong types before touching anything;
   *   2. apply minimal text edits via the TypeScript AST (comments survive);
   *   3. re-parse the result and check for syntax errors;
   *   4. re-evaluate every export and compare with the expected shape, so a
   *      patch can never turn one section into another type;
   *   5. write through FileService (backup first, atomic rename).
   */
  async update(patch: ConfigPatch): Promise<SiteConfigSnapshot> {
    if (
      !patch ||
      typeof patch !== 'object' ||
      Object.keys(patch).length === 0
    ) {
      throw new BadRequestException('No config changes supplied');
    }

    const normalizedPatch: ConfigPatch = {};
    for (const [key, value] of Object.entries(patch)) {
      const cleanedKey = key.trim();
      if (!cleanedKey) continue;
      normalizedPatch[cleanedKey] = value;
    }

    if (Object.keys(normalizedPatch).length === 0) {
      throw new BadRequestException('No config changes supplied');
    }

    const validationErrors = validateConfigPatch(normalizedPatch);
    if (validationErrors.length > 0) {
      throw new BadRequestException(validationErrors.join('; '));
    }

    const original = await this.readSource();
    const before = evaluateConfig(original);
    if (Object.keys(before.errors).length > 0) {
      throw new ConflictException(
        `src/config.ts has sections that cannot be evaluated safely: ${Object.values(before.errors).join('; ')}`,
      );
    }
    if (getSyntaxErrors(original).length > 0) {
      throw new ConflictException(
        'src/config.ts currently has syntax errors; refusing to edit it',
      );
    }

    // Drop entries whose value already equals the current one before editing,
    // so an unchanged batch never rewrites (or backs up) the file.
    const effectivePatch: ConfigPatch = {};
    for (const [key, value] of Object.entries(normalizedPatch)) {
      const current = readPath(before.values, key);
      if (!deepEqual(current, value)) {
        effectivePatch[key] = value;
      }
    }
    if (Object.keys(effectivePatch).length === 0) {
      return this.getSnapshot();
    }

    let next: string;
    try {
      next = patchConfigSource(original, effectivePatch);
    } catch (error) {
      throw new BadRequestException(
        `Cannot apply config change: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (next === original) {
      return this.getSnapshot();
    }

    this.assertResultIsSafe(original, next, effectivePatch);

    // Write through the root FileService so backups land in the shared backup
    // store under the `@config` area; relative path is the file relative to ROOT.
    const relativePath = path
      .relative(this.rootDir, this.configFile)
      .replace(/\\/g, '/');
    await this.fileService.writeFile(relativePath, next);
    return this.getSnapshot();
  }

  private assertResultIsSafe(
    original: string,
    next: string,
    patch: ConfigPatch,
  ): void {
    const syntaxErrors = getSyntaxErrors(next);
    if (syntaxErrors.length > 0) {
      throw new BadRequestException(
        `Config edit produced invalid TypeScript: ${syntaxErrors.join('; ')}`,
      );
    }

    const before = evaluateConfig(original);
    const after = evaluateConfig(next);

    if (Object.keys(after.errors).length > 0) {
      throw new BadRequestException(
        `Config edit left sections unevaluable: ${Object.values(after.errors).join('; ')}`,
      );
    }

    // Every export that existed before must still exist; nothing else changed.
    for (const exportName of Object.keys(before.values)) {
      if (!(exportName in after.values)) {
        throw new BadRequestException(
          `Config edit removed export ${exportName}`,
        );
      }
      const beforeVal = before.values[exportName];
      const afterVal = after.values[exportName];
      if (!sameShape(beforeVal, afterVal)) {
        throw new BadRequestException(
          `Config edit changed the type of ${exportName} (${typeof beforeVal} -> ${typeof afterVal})`,
        );
      }
    }

    // Apply the patch to the evaluated "before" snapshot and compare with
    // "after": the file must change exactly the requested keys and nothing else.
    const expected = structuredClone(before.values);
    for (const [key, value] of Object.entries(patch)) {
      const segments = key.split('.');
      if (segments.length === 1) {
        expected[segments[0]] = value;
        continue;
      }
      const [exportName, ...rest] = segments;
      let cursor: Record<string, unknown> | undefined = expected[exportName] as
        | Record<string, unknown>
        | undefined;
      let missing =
        !cursor || typeof cursor !== 'object' || Array.isArray(cursor);
      for (let i = 0; i < rest.length - 1 && !missing; i += 1) {
        const nextCursor = cursor?.[rest[i]];
        if (
          !nextCursor ||
          typeof nextCursor !== 'object' ||
          Array.isArray(nextCursor)
        ) {
          // The intermediate object does not exist yet: the patcher will
          // create it, so mirror that here.
          cursor = undefined;
          missing = true;
          break;
        }
        cursor = nextCursor as Record<string, unknown>;
      }
      if (missing) {
        if (value === null || value === undefined) continue;
        const root = expected[exportName];
        if (!root || typeof root !== 'object' || Array.isArray(root)) {
          throw new BadRequestException(`Config path does not exist: ${key}`);
        }
        let target = root as Record<string, unknown>;
        // Re-walk from the export root, creating intermediate objects.
        for (let i = 0; i < rest.length - 1; i += 1) {
          const segment = rest[i];
          const nextCursor = target[segment];
          if (
            !nextCursor ||
            typeof nextCursor !== 'object' ||
            Array.isArray(nextCursor)
          ) {
            target[segment] = {};
          }
          target = target[segment] as Record<string, unknown>;
        }
        target[rest[rest.length - 1]] = value;
        continue;
      }
      const last = rest[rest.length - 1];
      if (value === null || value === undefined) {
        delete cursor![last];
      } else {
        cursor![last] = value;
      }
    }

    if (!deepEqual(expected, after.values)) {
      const changedExports = Object.keys(after.values).filter(
        (name) => !deepEqual(expected[name], after.values[name]),
      );
      this.logger.warn(
        `Config patch touched unexpected exports: ${changedExports.join(', ')}`,
      );
      throw new BadRequestException(
        `Config edit would change unexpected fields (${changedExports.join(', ')}); aborted`,
      );
    }
  }

  private async readSource(): Promise<string> {
    try {
      return await fs.readFile(this.configFile, 'utf-8');
    } catch {
      throw new NotFoundException(`Config file not found: ${this.configFile}`);
    }
  }

  /** Exports currently present in the file, for UI hints and diagnostics. */
  async listExports(): Promise<string[]> {
    const source = await this.readSource();
    return describeExports(source).map((item) => item.name);
  }
}

function sameShape(a: unknown, b: unknown): boolean {
  if (a === null || b === null) return a === b;
  if (Array.isArray(a)) return Array.isArray(b);
  if (typeof a === 'object')
    return b !== null && typeof b === 'object' && !Array.isArray(b);
  return typeof a === typeof b;
}

/** Read a dotted path from an evaluated snapshot (`siteConfig.themeColor.hue`). */
function readPath(values: Record<string, unknown>, key: string): unknown {
  let cursor: unknown = values;
  for (const segment of key.split('.')) {
    if (!cursor || typeof cursor !== 'object') return undefined;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return cursor;
}

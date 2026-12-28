import {
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { execFile } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { IMGBED } from '../common/constants';

export interface ImgBedStatus {
  /** 能否连上图床服务；是否自动拉起成功以 running 为准 */
  running: boolean;
  /** 最近一次探活是否成功（与 running 含义一致，便于前端区分） */
  reachable: boolean;
  /** 是否由本后端自动拉起的进程 */
  managed: boolean;
  /** 图床服务对外上传地址（如 http://127.0.0.1:8787/） */
  url: string;
  /** 探活端点 */
  healthUrl: string;
  repo: string | null;
  branch: string | null;
  baseUrl: string | null;
  /** 上传配置是否就绪（后端 UPLOAD_ENDPOINT 已配置） */
  uploadEndpointConfigured: boolean;
  serviceDir: string;
  message: string;
  checkedAt: string;
}

export interface ImgBedRunResult {
  ok: boolean;
  action: 'start' | 'stop' | 'restart';
  message: string;
  output?: string;
  status: ImgBedStatus;
}

interface EnvPair {
  [key: string]: string;
}

/** 解析 .env 文本为键值对（只做轻量读取，用于展示状态与推导探活地址） */
export function parseEnvFile(raw: string): EnvPair {
  const out: EnvPair = {};
  for (const line of String(raw).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    let value = trimmed.slice(idx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/** 根据 IMGBED_URL 或 .env 的 IMG_HOST/IMG_PORT 推导探活地址与上传地址 */
export function resolveServiceUrls(
  explicitUrl: string,
  env: EnvPair,
): { url: string; healthUrl: string } {
  const explicit = String(explicitUrl || '')
    .trim()
    .replace(/\/+$/, '');
  if (explicit) {
    return { url: `${explicit}/`, healthUrl: `${explicit}/healthz` };
  }
  let host = env.IMG_HOST || '127.0.0.1';
  if (host === '0.0.0.0' || host === '::' || host === '') host = '127.0.0.1';
  const port = env.IMG_PORT || '8787';
  const base = `http://${host}:${port}`;
  return { url: `${base}/`, healthUrl: `${base}/healthz` };
}

function runScript(
  script: string,
  args: string[],
  cwd: string,
  timeout: number,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      'bash',
      [script, ...args],
      {
        cwd,
        timeout,
        maxBuffer: 1024 * 1024,
      },
      (error, stdout, stderr) => {
        resolve({
          ok: !error,
          stdout: String(stdout || '').trim(),
          stderr: String(stderr || error?.message || '').trim(),
        });
      },
    );
  });
}

/**
 * img-bed-service 进程管理 + 状态监控。
 *
 * 启动流程：OnModuleInit 里若自动启动开启且探活不通，则调用 img-bed-service/start.sh start；
 * 后端退出时只停止自己拉起的实例（不误杀用户手动启动或 systemd 管理的进程）。
 */
@Injectable()
export class ImgBedService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger('ImgBedService');
  private managed = false;
  private lastStartError = '';
  private cachedEnv: EnvPair | null = null;
  private busy: Promise<unknown> = Promise.resolve();

  private readonly dir: string;
  private readonly script: string;

  constructor() {
    this.dir = IMGBED.DIR;
    this.script = path.join(this.dir, 'start.sh');
  }

  async onModuleInit(): Promise<void> {
    if (!IMGBED.AUTOSTART) return;
    try {
      const current = await this.getStatus();
      if (current.running) {
        this.logger.log(`img-bed-service 已在运行: ${current.url}`);
        return;
      }
      const result = await this.start();
      if (result.ok) {
        this.logger.log(`img-bed-service 已随后端启动: ${result.status.url}`);
      } else {
        this.lastStartError = result.message;
        this.logger.warn(`img-bed-service 自动启动失败: ${result.message}`);
      }
    } catch (error) {
      this.lastStartError = (error as Error).message;
      this.logger.warn(`img-bed-service 自动启动异常: ${this.lastStartError}`);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    if (!IMGBED.AUTOSTOP || !this.managed) return;
    try {
      const result = await this.stop();
      if (result.ok) this.logger.log('已随后端停止 img-bed-service');
    } catch (error) {
      this.logger.warn(
        `停止 img-bed-service 失败: ${(error as Error).message}`,
      );
    }
  }

  private readEnv(): EnvPair {
    if (this.cachedEnv) return this.cachedEnv;
    try {
      const raw = readFileSync(path.join(this.dir, '.env'), 'utf-8');
      this.cachedEnv = parseEnvFile(raw);
    } catch {
      this.cachedEnv = {};
    }
    return this.cachedEnv;
  }

  private urls(): { url: string; healthUrl: string } {
    return resolveServiceUrls(IMGBED.URL, this.readEnv());
  }

  /** 串行化 start/stop/restart，避免并发点击把 start.sh 跑乱 */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.busy.then(fn, fn);
    this.busy = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async probe(
    healthUrl: string,
  ): Promise<{ ok: boolean; payload: Record<string, unknown> | null }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), IMGBED.PROBE_TIMEOUT_MS);
    try {
      const res = await fetch(healthUrl, {
        signal: controller.signal,
        // 探活只访问本机/内网，不走代理
        redirect: 'error',
      });
      if (!res.ok) return { ok: false, payload: null };
      const payload = (await res.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;
      return { ok: true, payload };
    } catch {
      return { ok: false, payload: null };
    } finally {
      clearTimeout(timer);
    }
  }

  async getStatus(): Promise<ImgBedStatus> {
    const { url, healthUrl } = this.urls();
    const probe = await this.probe(healthUrl);
    const payload = probe.payload ?? {};
    let message: string;
    if (probe.ok) {
      message = this.managed
        ? '运行中（由后端自动启动）'
        : '运行中（外部启动）';
    } else if (!existsSync(this.script)) {
      message = `找不到 ${this.script}，无法管理图床服务`;
    } else if (this.lastStartError) {
      message = `未运行：${this.lastStartError}`;
    } else {
      message = '未运行';
    }
    return {
      running: probe.ok,
      reachable: probe.ok,
      managed: this.managed,
      url,
      healthUrl,
      repo: typeof payload.repo === 'string' ? payload.repo : null,
      branch: typeof payload.branch === 'string' ? payload.branch : null,
      baseUrl: typeof payload.baseUrl === 'string' ? payload.baseUrl : null,
      uploadEndpointConfigured: Boolean(process.env.UPLOAD_ENDPOINT?.trim()),
      serviceDir: this.dir,
      message,
      checkedAt: new Date().toISOString(),
    };
  }

  async start(): Promise<ImgBedRunResult> {
    return this.enqueue(async () => {
      const current = await this.getStatus();
      if (current.running) {
        this.lastStartError = '';
        return {
          ok: true,
          action: 'start',
          message: current.managed
            ? '图床服务已在运行（由后端自动启动）'
            : '图床服务已在运行（外部启动）',
          status: current,
        };
      }
      if (!existsSync(this.script)) {
        const message = `找不到启动脚本 ${this.script}（检查 IMGBED_DIR）`;
        this.lastStartError = message;
        return { ok: false, action: 'start', message, status: current };
      }
      const run = await runScript(
        this.script,
        ['start'],
        this.dir,
        IMGBED.SCRIPT_TIMEOUT_MS,
      );
      // start.sh 会等到端口就绪才返回；以探活结果为准
      const status = await this.getStatus();
      if (status.running) {
        this.managed = true;
        this.lastStartError = '';
        const output = [run.stdout, run.stderr].filter(Boolean).join('\n');
        return {
          ok: true,
          action: 'start',
          message: '图床服务已启动',
          output: output || undefined,
          status,
        };
      }
      const message =
        run.stderr || run.stdout || '启动脚本执行失败（详见服务端日志）';
      this.lastStartError = message;
      return { ok: false, action: 'start', message, output: message, status };
    });
  }

  async stop(): Promise<ImgBedRunResult> {
    return this.enqueue(async () => {
      const before = await this.getStatus();
      if (!before.running) {
        this.managed = false;
        return {
          ok: true,
          action: 'stop',
          message: '图床服务本来就没有运行',
          status: before,
        };
      }
      if (!existsSync(this.script)) {
        const message = `找不到启动脚本 ${this.script}（检查 IMGBED_DIR）`;
        return { ok: false, action: 'stop', message, status: before };
      }
      const run = await runScript(
        this.script,
        ['stop'],
        this.dir,
        IMGBED.SCRIPT_TIMEOUT_MS,
      );
      const status = await this.getStatus();
      this.managed = false;
      const ok = !status.running;
      return {
        ok,
        action: 'stop',
        message: ok ? '图床服务已停止' : run.stderr || run.stdout || '停止失败',
        output:
          [run.stdout, run.stderr].filter(Boolean).join('\n') || undefined,
        status,
      };
    });
  }

  async restart(): Promise<ImgBedRunResult> {
    return this.enqueue(async () => {
      if (!existsSync(this.script)) {
        const status = await this.getStatus();
        const message = `找不到启动脚本 ${this.script}（检查 IMGBED_DIR）`;
        return { ok: false, action: 'restart', message, status };
      }
      const run = await runScript(
        this.script,
        ['restart'],
        this.dir,
        IMGBED.SCRIPT_TIMEOUT_MS,
      );
      const status = await this.getStatus();
      if (status.running) {
        this.managed = true;
        this.lastStartError = '';
        return {
          ok: true,
          action: 'restart',
          message: '图床服务已重启',
          output:
            [run.stdout, run.stderr].filter(Boolean).join('\n') || undefined,
          status,
        };
      }
      const message = run.stderr || run.stdout || '重启失败（详见服务端日志）';
      this.lastStartError = message;
      return { ok: false, action: 'restart', message, output: message, status };
    });
  }
}

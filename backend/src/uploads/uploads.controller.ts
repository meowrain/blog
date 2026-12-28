import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Optional,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
  UploadedFile,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import {
  FileFieldsInterceptor,
  FileInterceptor,
} from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { randomUUID } from 'crypto';
import { IMGBED, UPLOAD } from '../common/constants';
import { ImgBedService } from '../imgbed/imgbed.service';

export interface UploadedFileLike {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/**
 * 允许透传给图床的文件类型：
 * - 普通图片 png / jpeg / gif / webp / avif / svg
 * - 实况照片（Live Photo）静帧 HEIC（image/heic / image/heif）与伴生视频 MOV（video/quicktime）
 * 这里只做白名单初筛，真正的格式识别仍由图床按 magic bytes 判断。
 */
const ALLOWED_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/svg+xml',
  'image/heic',
  'image/heif',
  'video/quicktime',
  'video/mov',
]);

/** 实况照片伴生视频允许的类型（MOV / QuickTime） */
const LIVE_VIDEO_MIME = new Set(['video/quicktime', 'video/mov']);

/** 实况照片静帧允许的类型：普通图片 + HEIC */
const LIVE_STILL_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/heic',
  'image/heif',
]);

/**
 * Image-bed proxy. The upstream endpoint and token are configured only through
 * environment variables (UPLOAD_ENDPOINT / UPLOAD_TOKEN), so the browser never
 * receives the secret. Without configuration the endpoint reports 503 and the
 * admin UI disables upload buttons.
 */
@Controller('uploads')
export class UploadsController {
  constructor(@Optional() private readonly imgBed?: ImgBedService) {}

  @Get('config')
  async getConfig(): Promise<{
    enabled: boolean;
    maxBytes: number;
    field: string;
    imgBed: {
      running: boolean;
      managed: boolean;
      url: string;
      message: string;
      autoStart: boolean;
    } | null;
  }> {
    const status = this.imgBed ? await this.imgBed.getStatus() : null;
    return {
      enabled: Boolean(UPLOAD.ENDPOINT),
      maxBytes: UPLOAD.MAX_BYTES,
      field: UPLOAD.FILE_FIELD,
      imgBed: status
        ? {
            running: status.running,
            managed: status.managed,
            url: status.url,
            message: status.message,
            autoStart: IMGBED.AUTOSTART,
          }
        : null,
    };
  }

  @Post('image')
  @HttpCode(200)
  @UseInterceptors(
    FileInterceptor('image', { limits: { fileSize: UPLOAD.MAX_BYTES } }),
  )
  async uploadImage(
    @UploadedFile() file: UploadedFileLike | undefined,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    if (!UPLOAD.ENDPOINT) {
      throw new ServiceUnavailableException(
        '图片上传未配置：请在服务端设置 UPLOAD_ENDPOINT（以及按需设置 UPLOAD_TOKEN）',
      );
    }
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('未收到图片文件（表单字段名应为 image）');
    }
    if (!ALLOWED_MIME.has(file.mimetype)) {
      throw new BadRequestException(`不支持的图片类型：${file.mimetype}`);
    }
    if (file.size > UPLOAD.MAX_BYTES) {
      throw new BadRequestException(
        `图片超过上限 ${(UPLOAD.MAX_BYTES / (1024 * 1024)).toFixed(1)} MB`,
      );
    }

    const fileName =
      sanitizeFileName(file.originalname) || `upload-${randomUUID()}.png`;
    const appendExtraFields = (form: FormData) => {
      // Forward any extra fields the admin sent (e.g. album / format hints),
      // except ones that could collide with the file or token.
      for (const [key, value] of Object.entries(body ?? {})) {
        if (
          key === UPLOAD.FILE_FIELD ||
          key === UPLOAD.TOKEN_FIELD ||
          key === 'live' ||
          key === 'video'
        ) {
          continue;
        }
        if (typeof value === 'string' && value.length < 500) {
          form.append(key, value);
        }
      }
    };

    await this.forwardUpload([{ name: fileName, mimetype: file.mimetype, bytes: file.buffer }], {
      body,
      req,
      res,
      appendExtraFields,
      size: file.size,
      fallbackName: fileName,
    });
  }

  /**
   * 实况照片（Live Photo）上传代理：multipart 字段 `image`（静帧）+ `video`（伴生 MOV）一次提交。
   * 转发到图床时用 `image` + `video` + `live=1`，返回 `{ url, name, size, live: { video } }`。
   */
  @Post('live')
  @HttpCode(200)
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'image', maxCount: 1 },
        { name: 'video', maxCount: 1 },
      ],
      { limits: { fileSize: UPLOAD.MAX_BYTES, files: 2 } },
    ),
  )
  async uploadLive(
    @UploadedFiles()
    files:
      | { image?: UploadedFileLike[]; video?: UploadedFileLike[] }
      | undefined,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    if (!UPLOAD.ENDPOINT) {
      throw new ServiceUnavailableException(
        '图片上传未配置：请在服务端设置 UPLOAD_ENDPOINT（以及按需设置 UPLOAD_TOKEN）',
      );
    }
    const still = files?.image?.[0];
    const video = files?.video?.[0];
    if (!still || !still.buffer || still.buffer.length === 0) {
      throw new BadRequestException('未收到实况照片静帧（表单字段名应为 image）');
    }
    if (!video || !video.buffer || video.buffer.length === 0) {
      throw new BadRequestException('未收到实况照片伴生视频（表单字段名应为 video）');
    }
    if (!LIVE_STILL_MIME.has(still.mimetype)) {
      throw new BadRequestException(`不支持的实况照片静帧类型：${still.mimetype}`);
    }
    if (!LIVE_VIDEO_MIME.has(video.mimetype)) {
      throw new BadRequestException(`不支持的实况照片视频类型：${video.mimetype}`);
    }
    if (still.size > UPLOAD.MAX_BYTES || video.size > UPLOAD.MAX_BYTES) {
      throw new BadRequestException(
        `文件超过上限 ${(UPLOAD.MAX_BYTES / (1024 * 1024)).toFixed(1)} MB`,
      );
    }

    const stillName =
      sanitizeFileName(still.originalname) || `live-${randomUUID()}.jpg`;
    const videoName =
      sanitizeFileName(video.originalname) ||
      `${stillName.replace(/\.[^.]+$/, '')}.mov`;

    await this.forwardUpload(
      [
        { name: stillName, mimetype: still.mimetype, bytes: still.buffer },
        { name: videoName, mimetype: video.mimetype, bytes: video.buffer, field: 'video' },
      ],
      {
        body,
        req,
        res,
        live: true,
        appendExtraFields: (form) => {
          for (const [key, value] of Object.entries(body ?? {})) {
            if (
              key === UPLOAD.FILE_FIELD ||
              key === UPLOAD.TOKEN_FIELD ||
              key === 'live' ||
              key === 'video'
            ) {
              continue;
            }
            if (typeof value === 'string' && value.length < 500) {
              form.append(key, value);
            }
          }
          form.append('live', '1');
        },
        size: still.size + video.size,
        fallbackName: stillName,
      },
    );
  }

  /** 公共转发逻辑：组装 FormData、带服务端令牌请求上游、解析 url 与 live 信息 */
  private async forwardUpload(
    entries: Array<{
      name: string;
      mimetype: string;
      bytes: Buffer;
      field?: string;
    }>,
    opts: {
      body: Record<string, string>;
      req: Request;
      res: Response;
      appendExtraFields: (form: FormData) => void;
      size: number;
      fallbackName: string;
      live?: boolean;
    },
  ): Promise<void> {
    const { req, res } = opts;
    const form = new FormData();
    for (const entry of entries) {
      form.append(
        entry.field ?? UPLOAD.FILE_FIELD,
        new Blob([new Uint8Array(entry.bytes)], { type: entry.mimetype }),
        entry.name,
      );
    }
    if (UPLOAD.TOKEN) {
      form.append(UPLOAD.TOKEN_FIELD, UPLOAD.TOKEN);
    }
    opts.appendExtraFields(form);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPLOAD.TIMEOUT_MS);
    try {
      const upstream = await fetch(UPLOAD.ENDPOINT, {
        method: 'POST',
        body: form,
        signal: controller.signal,
      });
      // Image beds often answer HTTP 200 with `{ url }` or `{ code, message }`.
      const payload = (await upstream.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;
      const url = extractUrl(payload);
      if (!url) {
        const rawMessage = payload
          ? (payload.message ?? payload.msg ?? payload.error)
          : undefined;
        const message =
          typeof rawMessage === 'string' && rawMessage
            ? rawMessage
            : `上游返回异常（HTTP ${upstream.status}）`;
        res.status(502).json({
          code: 'UPSTREAM_ERROR',
          message,
          requestId: req.requestId ?? null,
          timestamp: new Date().toISOString(),
          path: req.originalUrl,
        });
        return;
      }
      const live = extractLive(payload);
      res.status(200).json({
        url,
        name: opts.fallbackName,
        size: opts.size,
        ...(live ? { live } : {}),
      });
    } catch (error) {
      const aborted = (error as Error).name === 'AbortError';
      if (aborted) {
        res.status(504).json({
          code: 'UPSTREAM_TIMEOUT',
          message: '图片上传超时，请稍后重试',
          requestId: req.requestId ?? null,
          timestamp: new Date().toISOString(),
          path: req.originalUrl,
        });
        return;
      }
      throw new BadRequestException(
        `无法连接图床：${(error as Error).message}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

function sanitizeFileName(name: string): string {
  const cleaned = Array.from(name ?? '')
    .map((char) => {
      const code = char.charCodeAt(0);
      if (code < 0x20 || /[\\/:*?"<>|]/.test(char)) return '_';
      return char;
    })
    .join('');
  return cleaned.replace(/\s+/g, '-').slice(0, 120);
}

function pickPath(payload: unknown, path: string): unknown {
  let cursor: unknown = payload;
  for (const segment of path.split('.')) {
    if (!cursor || typeof cursor !== 'object') return undefined;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return cursor;
}

function extractUrl(
  payload: Record<string, unknown> | null,
): string | undefined {
  if (!payload) return undefined;
  if (UPLOAD.URL_FIELD) {
    const custom = pickPath(payload, UPLOAD.URL_FIELD);
    if (typeof custom === 'string' && custom) return custom;
  }
  for (const key of ['url', 'src', 'image', 'link']) {
    const value = payload[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  for (const nested of ['data', 'result', 'image']) {
    const inner = payload[nested];
    if (inner && typeof inner === 'object') {
      const candidate = inner as Record<string, unknown>;
      for (const key of ['url', 'src', 'link']) {
        const value = candidate[key];
        if (typeof value === 'string' && value.length > 0) return value;
      }
    }
  }
  return undefined;
}

/** 从上游响应里取实况配对信息（`live: { video }`）；没有或格式不对返回 undefined */
function extractLive(
  payload: Record<string, unknown> | null,
): { video: string } | undefined {
  if (!payload) return undefined;
  const live = payload.live;
  if (!live || typeof live !== 'object') return undefined;
  const video = (live as Record<string, unknown>).video;
  return typeof video === 'string' && video.length > 0 ? { video } : undefined;
}

import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { UPLOAD } from '../common/constants';

export interface UploadedFileLike {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/**
 * 图床上传同源代理：浏览器只把图片发给本后台的 `/api/uploads/image`，
 * 上游地址与令牌只来自后台环境变量（UPLOAD_ENDPOINT / UPLOAD_TOKEN），
 * 前端代码和仓库里都不保存密钥。未配置 UPLOAD_ENDPOINT 时返回 503。
 */
@Controller('uploads')
export class UploadsController {
  @Get('config')
  getConfig() {
    return {
      enabled: Boolean(UPLOAD.ENDPOINT),
      maxBytes: UPLOAD.MAX_BYTES,
      field: UPLOAD.FILE_FIELD,
    };
  }

  @Post('image')
  @HttpCode(200)
  @UseInterceptors(
    FileInterceptor('image', { limits: { fileSize: UPLOAD.MAX_BYTES } }),
  )
  async uploadImage(
    @UploadedFile() file: UploadedFileLike | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    if (!UPLOAD.ENDPOINT) {
      throw new ServiceUnavailableException(
        '图片上传未配置：请在服务端设置 UPLOAD_ENDPOINT（以及 UPLOAD_TOKEN）',
      );
    }
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('未收到图片文件（表单字段名应为 image）');
    }

    // 上游只认 magic bytes，这里不依赖浏览器声明的 mimetype；
    // 文件名仅作展示，落盘名由 img-bed-service 自行生成。
    const form = new FormData();
    const fileName = sanitizeFileName(file.originalname) || 'pasted-image.png';
    form.append(
      UPLOAD.FILE_FIELD,
      new Blob([new Uint8Array(file.buffer)], {
        type: file.mimetype || 'application/octet-stream',
      }),
      fileName,
    );
    if (UPLOAD.TOKEN) form.append(UPLOAD.TOKEN_FIELD, UPLOAD.TOKEN);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPLOAD.TIMEOUT_MS);
    try {
      const upstream = await fetch(UPLOAD.ENDPOINT, {
        method: 'POST',
        body: form,
        signal: controller.signal,
      });
      const payload = (await upstream.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;
      const url = typeof payload?.url === 'string' ? payload.url : '';
      if (!url) {
        const rawMessage = payload?.message ?? payload?.msg ?? payload?.error;
        const message =
          typeof rawMessage === 'string' && rawMessage
            ? rawMessage
            : `图床返回异常（HTTP ${upstream.status}）`;
        res.status(502).json({
          code: 'UPSTREAM_ERROR',
          message,
          requestId: req.requestId ?? null,
          timestamp: new Date().toISOString(),
          path: req.originalUrl,
        });
        return;
      }
      res.status(200).json({
        url,
        srcName:
          typeof payload?.srcName === 'string' ? payload.srcName : fileName,
        thumbnail:
          typeof payload?.thumbnail === 'string' ? payload.thumbnail : '',
        commit: typeof payload?.commit === 'string' ? payload.commit : null,
        pushed: Boolean(payload?.pushed),
      });
    } catch (error) {
      if ((error as Error).name === 'AbortError') {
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

import {
  ServiceUnavailableException,
  BadRequestException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { UploadsController } from './uploads.controller';
import { UPLOAD } from '../common/constants';
import { ImgBedService } from '../imgbed/imgbed.service';

interface FakeRes {
  statusCode: number;
  body: unknown;
  status(code: number): FakeRes;
  json(payload: unknown): FakeRes;
}

function fakeRes(): FakeRes {
  const res: FakeRes = {
    statusCode: 0,
    body: undefined,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      res.body = payload;
      return res;
    },
  };
  return res;
}

describe('UploadsController', () => {
  const original = { ...UPLOAD };
  const req = {
    requestId: 'req-1',
    originalUrl: '/api/uploads/image',
  } as Request;

  afterEach(() => {
    Object.assign(UPLOAD, original);
    jest.restoreAllMocks();
  });

  it('reports disabled config when UPLOAD_ENDPOINT is unset', async () => {
    UPLOAD.ENDPOINT = '';
    const controller = new UploadsController();
    await expect(controller.getConfig()).resolves.toMatchObject({
      enabled: false,
    });
  });

  it('includes img-bed-service status when the service is injected', async () => {
    UPLOAD.ENDPOINT = 'https://bed.example/upload';
    const controller = new UploadsController({
      getStatus: () =>
        Promise.resolve({
          running: true,
          reachable: true,
          managed: true,
          url: 'http://127.0.0.1:8787/',
          healthUrl: 'http://127.0.0.1:8787/healthz',
          repo: '/repo',
          branch: 'main',
          baseUrl: 'https://blog.example',
          uploadEndpointConfigured: true,
          serviceDir: '/svc',
          message: '运行中（由后端自动启动）',
          checkedAt: '2026-01-01T00:00:00.000Z',
        }),
    } as unknown as ImgBedService);
    await expect(controller.getConfig()).resolves.toMatchObject({
      enabled: true,
      imgBed: {
        running: true,
        managed: true,
        url: 'http://127.0.0.1:8787/',
      },
    });
  });

  it('answers 503 when uploads are not configured', async () => {
    UPLOAD.ENDPOINT = '';
    const controller = new UploadsController();
    const res = fakeRes();
    await expect(
      controller.uploadImage(
        {
          originalname: 'a.png',
          mimetype: 'image/png',
          size: 4,
          buffer: Buffer.from('1234'),
        },
        {},
        req,
        res as unknown as Response,
      ),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('rejects non-image files', async () => {
    UPLOAD.ENDPOINT = 'https://bed.example/upload';
    const controller = new UploadsController();
    const res = fakeRes();
    await expect(
      controller.uploadImage(
        {
          originalname: 'a.txt',
          mimetype: 'text/plain',
          size: 4,
          buffer: Buffer.from('1234'),
        },
        {},
        req,
        res as unknown as Response,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('forwards to the configured endpoint with the server-side token and returns the url', async () => {
    UPLOAD.ENDPOINT = 'https://bed.example/upload';
    UPLOAD.TOKEN = 'secret-token';
    UPLOAD.TOKEN_FIELD = 'token';
    UPLOAD.FILE_FIELD = 'image';
    UPLOAD.URL_FIELD = '';
    let captured: FormData | undefined;
    const fetchMock = jest.spyOn(global, 'fetch' as never).mockImplementation(((
      _url: string,
      init: RequestInit,
    ) => {
      captured = init.body as FormData;
      return Promise.resolve(
        new Response(JSON.stringify({ url: 'https://cdn.example/a.png' }), {
          status: 200,
        }),
      );
    }) as never);

    const controller = new UploadsController();
    const res = fakeRes();
    await controller.uploadImage(
      {
        originalname: 'a.png',
        mimetype: 'image/png',
        size: 4,
        buffer: Buffer.from('1234'),
      },
      { album: 'posts' },
      req,
      res as unknown as Response,
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(captured?.get('token')).toBe('secret-token');
    expect(captured?.get('image')).toBeInstanceOf(Blob);
    expect(captured?.get('album')).toBe('posts');
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      url: 'https://cdn.example/a.png',
      name: 'a.png',
    });
  });

  it('reports upstream failures as 502 without leaking the token', async () => {
    UPLOAD.ENDPOINT = 'https://bed.example/upload';
    UPLOAD.TOKEN = 'secret-token';
    jest.spyOn(global, 'fetch' as never).mockImplementation((() =>
      Promise.resolve(
        new Response(JSON.stringify({ message: 'bad token' }), {
          status: 200,
        }),
      )) as never);

    const controller = new UploadsController();
    const res = fakeRes();
    await controller.uploadImage(
      {
        originalname: 'a.png',
        mimetype: 'image/png',
        size: 4,
        buffer: Buffer.from('1234'),
      },
      {},
      req,
      res as unknown as Response,
    );
    expect(res.statusCode).toBe(502);
    expect(JSON.stringify(res.body)).not.toContain('secret-token');
  });

  it('allows HEIC and MOV mime types through the image upload whitelist', async () => {
    UPLOAD.ENDPOINT = 'https://bed.example/upload';
    UPLOAD.TOKEN = 'secret-token';
    UPLOAD.TOKEN_FIELD = 'token';
    UPLOAD.FILE_FIELD = 'image';
    jest.spyOn(global, 'fetch' as never).mockImplementation((() =>
      Promise.resolve(
        new Response(JSON.stringify({ url: 'https://cdn.example/live.heic' }), {
          status: 200,
        }),
      )) as never);

    const controller = new UploadsController();
    for (const mimetype of ['image/heic', 'video/quicktime']) {
      const res = fakeRes();
      await controller.uploadImage(
        {
          originalname: `live-${mimetype.includes('quicktime') ? 'mov' : 'heic'}`,
          mimetype,
          size: 4,
          buffer: Buffer.from('1234'),
        },
        {},
        req,
        res as unknown as Response,
      );
      expect(res.statusCode).toBe(200);
    }
  });

  it('forwards a live photo pair (image + video) with live flag and returns live.video', async () => {
    UPLOAD.ENDPOINT = 'https://bed.example/upload';
    UPLOAD.TOKEN = 'secret-token';
    UPLOAD.TOKEN_FIELD = 'token';
    UPLOAD.FILE_FIELD = 'image';
    let captured: FormData | undefined;
    jest.spyOn(global, 'fetch' as never).mockImplementation(((
      _url: string,
      init: RequestInit,
    ) => {
      captured = init.body as FormData;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            url: 'https://cdn.example/live.jpg',
            live: { video: 'https://cdn.example/live.mov' },
          }),
          { status: 200 },
        ),
      );
    }) as never);

    const controller = new UploadsController();
    const res = fakeRes();
    await controller.uploadLive(
      {
        image: [
          {
            originalname: 'live.jpg',
            mimetype: 'image/jpeg',
            size: 4,
            buffer: Buffer.from('1234'),
          },
        ],
        video: [
          {
            originalname: 'live.mov',
            mimetype: 'video/quicktime',
            size: 5,
            buffer: Buffer.from('12345'),
          },
        ],
      },
      {},
      req,
      res as unknown as Response,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(captured?.get('token')).toBe('secret-token');
    expect(captured?.get('image')).toBeInstanceOf(Blob);
    expect(captured?.get('video')).toBeInstanceOf(Blob);
    expect(captured?.get('live')).toBe('1');
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      url: 'https://cdn.example/live.jpg',
      name: 'live.jpg',
      live: { video: 'https://cdn.example/live.mov' },
    });
  });

  it('rejects a live photo upload when the companion video is missing', async () => {
    UPLOAD.ENDPOINT = 'https://bed.example/upload';
    const controller = new UploadsController();
    const res = fakeRes();
    await expect(
      controller.uploadLive(
        {
          image: [
            {
              originalname: 'live.jpg',
              mimetype: 'image/jpeg',
              size: 4,
              buffer: Buffer.from('1234'),
            },
          ],
        },
        {},
        req,
        res as unknown as Response,
      ),
    ).rejects.toThrow(BadRequestException);
  });
});

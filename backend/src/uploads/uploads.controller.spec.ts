import {
  ServiceUnavailableException,
  BadRequestException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { UploadsController } from './uploads.controller';
import { UPLOAD } from '../common/constants';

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

  it('reports disabled config when UPLOAD_ENDPOINT is unset', () => {
    UPLOAD.ENDPOINT = '';
    const controller = new UploadsController();
    expect(controller.getConfig()).toMatchObject({ enabled: false });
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
});

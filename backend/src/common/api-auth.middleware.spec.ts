import { NextFunction, Request, Response } from 'express';
import { createApiAuthMiddleware } from './api-auth.middleware';

function fakeReq(path: string, authorization?: string): Request {
  return {
    path,
    originalUrl: path,
    method: 'GET',
    headers: authorization ? { authorization } : {},
    requestId: 'req-1',
  } as unknown as Request;
}

function fakeRes() {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      res.body = payload;
      return res;
    },
  };
  return res as unknown as Response & { statusCode: number; body: any };
}

describe('createApiAuthMiddleware', () => {
  it('is a no-op when no token is configured', () => {
    const middleware = createApiAuthMiddleware('');
    const next = jest.fn();
    middleware(
      fakeReq('/api/articles'),
      fakeRes() as unknown as Response,
      next as unknown as NextFunction,
    );
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('protects /api routes but leaves health, favicon and the admin shell open', () => {
    const middleware = createApiAuthMiddleware('secret');
    for (const path of [
      '/api/health',
      '/api/favicon.ico',
      '/admin/',
      '/admin/js/app.js',
      '/admin/styles.css',
    ]) {
      const next = jest.fn();
      const res = fakeRes();
      middleware(
        fakeReq(path),
        res as unknown as Response,
        next as unknown as NextFunction,
      );
      expect(next).toHaveBeenCalledTimes(1);
      expect(res.statusCode).toBe(0);
    }
    for (const path of [
      '/api/articles',
      '/api/dashboard',
      '/api/site-config',
      '/api/backups',
    ]) {
      const next = jest.fn();
      const res = fakeRes();
      middleware(
        fakeReq(path),
        res as unknown as Response,
        next as unknown as NextFunction,
      );
      expect(next).not.toHaveBeenCalled();
      expect(res.statusCode).toBe(401);
      expect(res.body).toMatchObject({
        code: 'UNAUTHORIZED',
        details: { authRequired: true },
      });
    }
  });

  it('accepts the exact bearer token and rejects wrong ones', () => {
    const middleware = createApiAuthMiddleware('secret');
    const ok = jest.fn();
    middleware(
      fakeReq('/api/articles', 'Bearer secret'),
      fakeRes() as unknown as Response,
      ok as unknown as NextFunction,
    );
    expect(ok).toHaveBeenCalledTimes(1);

    const bad = jest.fn();
    const res = fakeRes();
    middleware(
      fakeReq('/api/articles', 'Bearer nope'),
      res as unknown as Response,
      bad as unknown as NextFunction,
    );
    expect(bad).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });
});

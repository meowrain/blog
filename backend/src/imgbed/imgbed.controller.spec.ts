import { ImgBedController } from './imgbed.controller';
import { ImgBedService, ImgBedStatus } from './imgbed.service';

function status(overrides: Partial<ImgBedStatus> = {}): ImgBedStatus {
  return {
    running: true,
    reachable: true,
    managed: true,
    url: 'http://127.0.0.1:8787/',
    healthUrl: 'http://127.0.0.1:8787/healthz',
    repo: '/repo/img-bed',
    branch: 'main',
    baseUrl: 'https://blog.example',
    uploadEndpointConfigured: true,
    serviceDir: '/svc/img-bed-service',
    message: '运行中（由后端自动启动）',
    checkedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('ImgBedController', () => {
  it('delegates status/start/stop/restart to the service', async () => {
    const getStatus = jest.fn(() => Promise.resolve(status()));
    const start = jest.fn(() =>
      Promise.resolve({
        ok: true,
        action: 'start' as const,
        message: '图床服务已启动',
        status: status(),
      }),
    );
    const stop = jest.fn(() =>
      Promise.resolve({
        ok: true,
        action: 'stop' as const,
        message: '图床服务已停止',
        status: status({ running: false, reachable: false, managed: false }),
      }),
    );
    const restart = jest.fn(() =>
      Promise.resolve({
        ok: true,
        action: 'restart' as const,
        message: '图床服务已重启',
        status: status(),
      }),
    );
    const service = {
      getStatus,
      start,
      stop,
      restart,
    } as unknown as ImgBedService;

    const controller = new ImgBedController(service);
    await expect(controller.status()).resolves.toMatchObject({ running: true });
    await expect(controller.start()).resolves.toMatchObject({ ok: true });
    await expect(controller.stop()).resolves.toMatchObject({ ok: true });
    await expect(controller.restart()).resolves.toMatchObject({ ok: true });
    expect(start).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(restart).toHaveBeenCalledTimes(1);
  });
});

import { execFileSync } from 'child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { createServer } from 'net';
import os from 'os';
import path from 'path';
import { IMGBED } from '../common/constants';
import {
  ImgBedService,
  parseEnvFile,
  resolveServiceUrls,
} from './imgbed.service';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(
  check: () => Promise<boolean>,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await wait(100);
  }
  throw new Error('waitFor timeout');
}

/**
 * 假图床服务：用 bash 脚本模拟 start.sh 的 start/stop/restart，
 * 内部起一个最小 HTTP 服务响应 /healthz，不碰真实 img-bed-service 与真实仓库。
 */
function makeFakeServiceDir(port: number): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'imgbed-manage-test-'));
  writeFileSync(
    path.join(dir, '.env'),
    `IMG_HOST=127.0.0.1\nIMG_PORT=${port}\nIMG_UPLOAD_TOKEN=test-token\n`,
  );
  const nodeCode = `require('http').createServer((req,res)=>{res.setHeader('content-type','application/json');if(req.url==='/healthz'){res.end(JSON.stringify({ok:true,repo:'/tmp/fake-repo',branch:'main',baseUrl:'https://blog.example'}));return}res.statusCode=404;res.end('{}')}).listen(${port},'127.0.0.1')`;
  const script = `#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
PID_FILE="$DIR/fake.pid"
is_running() { [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; }
do_start() {
  if is_running; then return 0; fi
  "${process.execPath}" -e ${JSON.stringify(nodeCode)} >/dev/null 2>&1 &
  echo $! > "$PID_FILE"
  sleep 0.2
}
do_stop() {
  if is_running; then kill "$(cat "$PID_FILE")" 2>/dev/null || true; fi
  rm -f "$PID_FILE"
}
case "\${1:-start}" in
  start) do_start ;;
  stop) do_stop ;;
  restart) do_stop; do_start ;;
esac
`;
  const file = path.join(dir, 'start.sh');
  writeFileSync(file, script, { mode: 0o755 });
  return dir;
}

describe('img-bed helpers', () => {
  it('parseEnvFile ignores comments and strips quotes', () => {
    expect(
      parseEnvFile(
        `# comment\nIMG_PORT=8799\nIMG_HOST="127.0.0.1"\nBAD_LINE\nEMPTY=\n`,
      ),
    ).toEqual({ IMG_PORT: '8799', IMG_HOST: '127.0.0.1', EMPTY: '' });
  });

  it('resolveServiceUrls prefers explicit URL, else derives from .env', () => {
    expect(resolveServiceUrls('https://img.example/', {})).toEqual({
      url: 'https://img.example/',
      healthUrl: 'https://img.example/healthz',
    });
    expect(
      resolveServiceUrls('', { IMG_HOST: '0.0.0.0', IMG_PORT: '9000' }),
    ).toEqual({
      url: 'http://127.0.0.1:9000/',
      healthUrl: 'http://127.0.0.1:9000/healthz',
    });
    expect(resolveServiceUrls('', {})).toEqual({
      url: 'http://127.0.0.1:8787/',
      healthUrl: 'http://127.0.0.1:8787/healthz',
    });
  });
});

describe('ImgBedService', () => {
  const original = { ...IMGBED };
  let dirs: string[] = [];

  afterEach(() => {
    Object.assign(IMGBED, original);
    for (const dir of dirs) {
      try {
        const pidFile = path.join(dir, 'fake.pid');
        if (existsSync(pidFile)) {
          const pid = Number(readFileSync(pidFile, 'utf-8'));
          if (pid) process.kill(pid, 'SIGKILL');
        }
      } catch {
        /* already gone */
      }
      rmSync(dir, { recursive: true, force: true });
    }
    dirs = [];
  });

  it('reports not running when the service is unreachable', async () => {
    const port = await freePort();
    const dir = makeFakeServiceDir(port);
    dirs.push(dir);
    Object.assign(IMGBED, { DIR: dir, URL: '', AUTOSTART: false });
    const service = new ImgBedService();
    const status = await service.getStatus();
    expect(status.running).toBe(false);
    expect(status.reachable).toBe(false);
    expect(status.managed).toBe(false);
    expect(status.healthUrl).toBe(`http://127.0.0.1:${port}/healthz`);
    expect(status.message).toBe('未运行');
  });

  it('auto-starts the service on module init and stops it on shutdown', async () => {
    const port = await freePort();
    const dir = makeFakeServiceDir(port);
    dirs.push(dir);
    Object.assign(IMGBED, { DIR: dir, URL: '', AUTOSTART: true });
    const service = new ImgBedService();
    await service.onModuleInit();

    const status = await service.getStatus();
    expect(status.running).toBe(true);
    expect(status.managed).toBe(true);
    expect(status.repo).toBe('/tmp/fake-repo');
    expect(status.branch).toBe('main');
    expect(status.baseUrl).toBe('https://blog.example');
    expect(status.message).toBe('运行中（由后端自动启动）');

    await service.onApplicationShutdown();
    expect((await service.getStatus()).running).toBe(false);
  });

  it('does not claim or stop an externally started service', async () => {
    const port = await freePort();
    const dir = makeFakeServiceDir(port);
    dirs.push(dir);
    // 模拟外部先启动
    execFileSync('bash', [path.join(dir, 'start.sh'), 'start'], { cwd: dir });
    await waitFor(async () => {
      const probe = new ImgBedService();
      return (await probe.getStatus()).running;
    });

    Object.assign(IMGBED, { DIR: dir, URL: '', AUTOSTART: true });
    const service = new ImgBedService();
    await service.onModuleInit();
    expect((await service.getStatus()).managed).toBe(false);
    expect(existsSync(path.join(dir, 'fake.pid'))).toBe(true);

    // 不是本次拉起的，关闭时不应误杀
    await service.onApplicationShutdown();
    expect((await service.getStatus()).running).toBe(true);
  });

  it('start / stop / restart actions work through start.sh', async () => {
    const port = await freePort();
    const dir = makeFakeServiceDir(port);
    dirs.push(dir);
    Object.assign(IMGBED, { DIR: dir, URL: '', AUTOSTART: false });
    const service = new ImgBedService();

    const started = await service.start();
    expect(started.ok).toBe(true);
    expect(started.status.running).toBe(true);

    const restarted = await service.restart();
    expect(restarted.ok).toBe(true);
    expect(restarted.status.running).toBe(true);

    const stopped = await service.stop();
    expect(stopped.ok).toBe(true);
    expect(stopped.status.running).toBe(false);
    expect(service['managed']).toBe(false);
  });

  it('fails clearly when start.sh is missing', async () => {
    const empty = mkdtempSync(path.join(os.tmpdir(), 'imgbed-empty-'));
    dirs.push(empty);
    Object.assign(IMGBED, {
      DIR: empty,
      URL: 'http://127.0.0.1:1',
      AUTOSTART: false,
    });
    const service = new ImgBedService();
    const result = await service.start();
    expect(result.ok).toBe(false);
    expect(result.message).toContain('找不到启动脚本');
    expect((await service.getStatus()).message).toContain('找不到');
  });
});

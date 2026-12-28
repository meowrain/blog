import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// 必须在其它模块之前 import：constants.ts 在模块加载时就会读取 process.env。
// 读取 backend/.env（已被 .gitignore 忽略），系统环境变量优先、不会被覆盖。
const envFile = resolve(process.cwd(), '.env');
if (existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

// 相册索引：扫描图床目录，生成 `images.json` 给 /gallery/ 读取。
//
// 图片按 public/api/i/YYYY/MM/DD/<filename>.<ext> 组织，索引写到同目录下的
// images.json，字段为 { url, filename, year, month, day, date }，
// 实况照片额外带 `live: { video }`（同目录同名的 .mov 伴生视频）。
// .mov 本身不单独成条目，只用来给同 basename 的静帧补 live.video。
//
// 扫描目录默认是 public/api/i（本地 EasyImage 或直接放图），要扫别处就用：
//
//   pnpm gallery:index --dir ../img-bed/public/api/i
//   GALLERY_BED_DIR=../img-bed/public/api/i pnpm gallery:index
//
// 注意不自动去扫兄弟目录的图床仓库：那等于往另一个 git 仓库里写文件，
// 会让构建悄悄改动别的仓库。
//
// 找不到目录时直接跳过并以 0 退出：线上的 /api/i/* 由 EdgeOne Pages Function
// 代理到 CNB 图床，构建机器上没有图床是正常情况，不该让 build 失败；也不写空索引，
// 免得把线上正在用的那份覆盖成 []。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { glob } from 'glob';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

// 支持的图片扩展名（heic 仅作实况静帧；普通浏览器可能无法直接显示，但卡片会走缩略图）
const IMAGE_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.bmp', '.ico', '.avif', '.heic'
]);
// 实况照片的伴生视频扩展名：只用于配对，不单独成条目
const LIVE_VIDEO_EXTENSIONS = new Set(['.mov', '.mp4']);

function parseImagePath(relativePath) {
  // 路径格式: public/api/i/YYYY/MM/DD/filename.ext
  const match = relativePath.match(/(\d{4})\/(\d{1,2})\/(\d{1,2})\/([^/]+)\.(.+)$/);
  if (!match) return null;

  const [, year, month, day, filename, ext] = match;

  return {
    url: `/api/i/${year}/${month}/${day}/${filename}.${ext}`,
    filename: `${filename}.${ext}`,
    year,
    month: month.padStart(2, '0'),
    day: day.padStart(2, '0'),
    date: `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  };
}

/** `--dir <path>` / `--dir=<path>`，没给就取 GALLERY_BED_DIR，再没有就用 public/api/i */
function resolveImageDir(argv = process.argv.slice(2)) {
  const flagIndex = argv.findIndex(arg => arg === '--dir' || arg.startsWith('--dir='));
  let explicit = null;
  if (flagIndex !== -1) {
    const arg = argv[flagIndex];
    explicit = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[flagIndex + 1];
  }
  explicit = explicit || process.env.GALLERY_BED_DIR || null;

  const dir = path.resolve(rootDir, explicit || path.join('public', 'api', 'i'));
  return fs.existsSync(dir) ? dir : null;
}

/** 相对路径（YYYY/MM/DD/<name>.<ext>）的配对键：目录 + 去扩展名的文件名（忽略大小写） */
export function livePairKey(relativePath) {
  return relativePath.replace(/\.[^./]+$/, '').toLowerCase();
}

/**
 * 把扫描结果整理成索引数组（导出便于单测）：
 * 输入相对路径列表（相对 imageDir），输出按日期倒序的条目。
 * - .mov 等视频只进配对表，不单独成条目；
 * - 静帧按同目录同 basename 配到视频，写入 live: { video: url }；
 * - 没有静帧的孤立视频丢弃；
 * - 同一配对键多静帧（a.jpg 与 a.png）时都能配上同一个 .mov。
 */
export function buildGalleryIndex(relativePaths) {
  const videos = new Map();
  const stills = [];
  for (const raw of relativePaths) {
    const rel = raw.replace(/\\/g, '/');
    const ext = path.extname(rel).toLowerCase();
    if (LIVE_VIDEO_EXTENSIONS.has(ext)) {
      const parsed = parseImagePath(rel);
      if (!parsed) continue;
      const key = livePairKey(rel);
      if (!videos.has(key)) videos.set(key, parsed.url);
      continue;
    }
    if (!IMAGE_EXTENSIONS.has(ext)) continue;
    const parsed = parseImagePath(rel);
    if (parsed) stills.push({ rel, parsed });
  }
  const images = [];
  for (const { rel, parsed } of stills) {
    const video = videos.get(livePairKey(rel));
    if (video) parsed.live = { video };
    images.push(parsed);
  }
  images.sort((a, b) => b.date.localeCompare(a.date));
  return images;
}

async function generateGalleryIndex() {
  const imageDir = resolveImageDir();
  if (!imageDir) {
    console.log('[gallery] 未找到图床目录，跳过相册索引生成');
    console.log('[gallery] 需要的话用 --dir <path> 或 GALLERY_BED_DIR 指定');
    return;
  }

  const outputFile = path.join(imageDir, 'images.json');
  console.log(`[gallery] 扫描目录: ${imageDir}`);

  const pattern = path.join(imageDir, '**/*.*').replace(/\\/g, '/');
  const files = await glob(pattern, {
    ignore: [
      '**/images.json',      // 忽略索引文件本身
      '**/_t/**',            // 忽略缩略图目录：路径里同样带年/月/日，收进来会变成重复项
      '**/cache/**',         // 忽略缓存目录
      '**/gallery-meow/**',  // 忽略其他目录
      '**/favicon.ico',      // 忽略 favicon
      '**/index.html'        // 忽略 index.html
    ]
  });

  // 解析并过滤图片（含实况配对）
  const relativePaths = files.map(file => path.relative(imageDir, file).replace(/\\/g, '/'));
  const images = buildGalleryIndex(relativePaths);

  // 写入 JSON 文件
  fs.writeFileSync(outputFile, JSON.stringify(images, null, 2), 'utf-8');
  console.log(`[gallery] ${files.length} 个文件中解析出 ${images.length} 张图片`);
  console.log(`[gallery] 已生成索引: ${outputFile}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  generateGalleryIndex().catch(error => {
    console.error('[gallery] 生成相册索引失败:', error);
    process.exitCode = 1;
  });
}

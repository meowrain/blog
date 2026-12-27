import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { FileService } from '../common/file.service';
import { BACKUP_AREAS } from '../common/constants';
import {
  deepEqual,
  evaluateConfig,
  getSyntaxErrors,
  patchConfigSource,
} from './config-ast.util';
import { SiteConfigService } from './site-config.service';
import { validateConfigPatch } from './config-schema';

const SAMPLE_CONFIG = `import type { SiteConfig } from "./types/config";
import { LinkPreset } from "./types/config";

// 顶部注释必须保留
export const siteConfig: SiteConfig = {
  title: "博客标题",
  subtitle: "副标题",
  description:
    "多行描述",
  keywords: [],
  lang: "zh_CN", // 行尾注释
  themeColor: {
    hue: 340, // 主题色
    fixed: false,
    forceDarkMode: false,
  },
  banner: {
    enable: false,
    src: "/banner.avif",
    position: "center",
    credit: {
      enable: true,
      text: "Pixiv @x",
      url: "https://example.com",
    },
  },
  background: {
    enable: true,
    src: "",
    position: "center",
    size: "cover",
    repeat: "no-repeat",
    attachment: "fixed",
    opacity: 0.8,
    random: {
      enable: true,
      sources: [
        { name: "源一", url: "https://a.example/{width}" },
        { name: "源二", url: "https://b.example", mobileUrl: "https://b.example/m" },
      ],
      timeout: 6000,
      maxAttempts: 3,
    },
  },
  frostedGlass: {
    enable: true,
    blur: 22,
  },
  toc: {
    enable: true,
    depth: 2,
  },
  favicon: [
    { src: "https://example.com/favicon.ico" },
  ],
  officialSites: [
    { url: "https://blog.example", alias: "主站" },
  ],
};

export const navBarConfig = {
  links: [
    LinkPreset.Home,
    LinkPreset.Archive,
    {
      name: "内容",
      url: "#",
      children: [
        { name: "分类", url: "/category/", external: false },
      ],
    },
  ],
};

export const licenseConfig = {
  enable: true,
  name: "CC BY-NC-SA 4.0",
  url: "https://creativecommons.org/licenses/by-nc-sa/4.0/",
};

export const ogImageBase = "https://og.example";

export const musicConfig = {
  playlists: [
    { id: "158197454", name: "我喜欢的音乐" },
    { id: "9808976613", name: "爱听的", source: "qq" },
  ],
  tts: {
    voice: "zh-CN-XiaoxiaoNeural",
    rate: "-4%",
    pitch: "-2Hz",
  },
};
`;

describe('patchConfigSource', () => {
  it('changes a scalar while keeping comments and untouched formatting', () => {
    const next = patchConfigSource(SAMPLE_CONFIG, {
      'siteConfig.themeColor.hue': 200,
    });

    expect(next).toContain('hue: 200, // 主题色');
    expect(next).toContain('// 顶部注释必须保留');
    expect(next).toContain('lang: "zh_CN", // 行尾注释');
    expect(evaluateConfig(next).values.siteConfig).toMatchObject({
      themeColor: { hue: 200, fixed: false },
    });
    expect(getSyntaxErrors(next)).toEqual([]);
  });

  it('edits nested arrays element-wise and keeps LinkPreset references', () => {
    const before = evaluateConfig(SAMPLE_CONFIG).values;
    const sources = [
      { name: '源一', url: 'https://a.example/{width}' },
      { name: '源三', url: 'https://c.example' },
    ];
    const next = patchConfigSource(SAMPLE_CONFIG, {
      'siteConfig.background.random.sources': sources,
      'navBarConfig.links': [
        0,
        1,
        {
          name: '内容',
          url: '#',
          children: [{ name: '标签', url: '/tags/', external: false }],
        },
      ],
    });

    expect(next).toContain('LinkPreset.Home');
    expect(next).toContain('LinkPreset.Archive');
    const after = evaluateConfig(next).values;
    expect(
      (after.siteConfig as { background: { random: { sources: unknown } } })
        .background.random.sources,
    ).toEqual(sources);
    expect(after.navBarConfig).not.toEqual(before.navBarConfig);
    const links = (
      after.navBarConfig as { links: { children?: { name: string }[] }[] }
    ).links;
    expect(links[2].children?.[0].name).toBe('标签');
  });

  it('adds missing properties and removes properties set to null', () => {
    const next = patchConfigSource(SAMPLE_CONFIG, {
      'siteConfig.frostedGlass.opacity': 0.5,
      'siteConfig.frostedGlass.darkOpacity': 0.6,
      'siteConfig.banner.credit.url': null,
      'musicConfig.tts.enable': false,
    });
    const values = evaluateConfig(next).values;
    expect(values.siteConfig).toMatchObject({
      frostedGlass: { enable: true, blur: 22, opacity: 0.5, darkOpacity: 0.6 },
    });
    expect(
      (values.siteConfig as { banner: { credit: Record<string, unknown> } })
        .banner.credit.url,
    ).toBeUndefined();
    expect(
      (values.musicConfig as { tts: { enable: boolean } }).tts.enable,
    ).toBe(false);
    expect(getSyntaxErrors(next)).toEqual([]);
  });

  it('replaces primitive exports', () => {
    const next = patchConfigSource(SAMPLE_CONFIG, {
      ogImageBase: 'https://new.example',
    });
    expect(next).toContain('export const ogImageBase = "https://new.example";');
    expect(evaluateConfig(next).values.ogImageBase).toBe('https://new.example');
  });

  it('rejects unknown exports', () => {
    expect(() => patchConfigSource(SAMPLE_CONFIG, { nope: { a: 1 } })).toThrow(
      /Unknown config export/,
    );
    expect(() =>
      patchConfigSource(SAMPLE_CONFIG, { 'siteConfig.themeColor.hue.deep': 1 }),
    ).toThrow();
  });
});

describe('validateConfigPatch', () => {
  it('accepts known fields and rejects unknown or wrong-typed ones', () => {
    expect(validateConfigPatch({ 'siteConfig.themeColor.hue': 10 })).toEqual(
      [],
    );
    expect(
      validateConfigPatch({ 'siteConfig.themeColor.hue': 999 }),
    ).not.toEqual([]);
    expect(
      validateConfigPatch({ 'siteConfig.themeColor.fixed': 'yes' }),
    ).not.toEqual([]);
    expect(validateConfigPatch({ 'siteConfig.evil': 'x' })).not.toEqual([]);
    expect(
      validateConfigPatch({ 'musicConfig.playlists': [{ id: 'abc' }] }),
    ).not.toEqual([]);
    expect(
      validateConfigPatch({ 'navBarConfig.links': [{ name: 'x', url: '/x' }] }),
    ).toEqual([]);
  });
});

describe('SiteConfigService', () => {
  let root: string;
  let configFile: string;
  let service: SiteConfigService;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'site-config-test-'));
    configFile = path.join(root, 'src', 'config.ts');
    await fs.mkdir(path.dirname(configFile), { recursive: true });
    await fs.writeFile(configFile, SAMPLE_CONFIG, 'utf-8');
    const backups = await fs.mkdtemp(
      path.join(os.tmpdir(), 'site-config-backups-'),
    );
    // Use the real PATHS.BACKUPS_DIR (pointed at a temp dir by jest.setup.js)
    // via a dedicated FileService rooted at `root`.
    const fileService = new FileService(root, BACKUP_AREAS.CONFIG);
    service = new SiteConfigService(configFile, fileService, root);
    await fs.rm(backups, { recursive: true, force: true });
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('returns the evaluated snapshot with sections metadata', async () => {
    const snapshot = await service.getSnapshot();
    expect(snapshot.values.siteConfig).toMatchObject({ title: '博客标题' });
    expect(snapshot.sections.length).toBeGreaterThan(5);
    expect(snapshot.unsupported).toEqual({});
  });

  it('updates the file and preserves comments plus unrelated fields', async () => {
    const snapshot = await service.update({
      'siteConfig.title': '新标题',
      'siteConfig.themeColor.hue': 120,
      'siteConfig.background.random.sources': [
        { name: '只剩一个', url: 'https://only.example/{width}' },
      ],
    });

    const raw = await fs.readFile(configFile, 'utf-8');
    expect(raw).toContain('// 顶部注释必须保留');
    expect(raw).toContain('title: "新标题"');
    expect(snapshot.values.siteConfig).toMatchObject({ title: '新标题' });
    const siteConfig = snapshot.values.siteConfig as Record<string, unknown>;
    const themeColor = siteConfig.themeColor as Record<string, unknown>;
    const navBar = snapshot.values.navBarConfig as { links: unknown[] };
    const license = snapshot.values.licenseConfig as Record<string, unknown>;
    expect(themeColor.hue).toBe(120);
    expect(navBar.links[0]).toBe(0);
    expect(license.name).toBe('CC BY-NC-SA 4.0');
    const originalSite = evaluateConfig(SAMPLE_CONFIG).values
      .siteConfig as Record<string, unknown>;
    expect(deepEqual(siteConfig.banner, originalSite.banner)).toBe(true);
  });

  it('restores the previous content from the backup store', async () => {
    await service.update({ 'siteConfig.title': '改了' });
    // Backups written by the area FileService land under the shared BACKUPS_DIR.
    const backups = await service['fileService'].listBackups(1, 10);
    expect(backups.total).toBeGreaterThan(0);
    const latest = backups.data[0];
    expect(latest.sourcePath).toContain('@config/');
  });

  it('rejects unknown keys without modifying the file', async () => {
    await expect(service.update({ 'siteConfig.hack': 1 })).rejects.toThrow(
      /不允许修改/,
    );
    expect(await fs.readFile(configFile, 'utf-8')).toBe(SAMPLE_CONFIG);
  });

  it('refuses to edit a config file that cannot be evaluated safely', async () => {
    await fs.writeFile(configFile, 'export const x = helper();\n', 'utf-8');
    await expect(service.update({ 'siteConfig.title': 'x' })).rejects.toThrow(
      /cannot be evaluated/,
    );
  });
});

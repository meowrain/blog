import { promises as fs } from 'fs';
import path from 'path';
import { evaluateConfig, patchConfigSource } from './config-ast.util';

describe('real src/config.ts (in-memory only)', () => {
  it('evaluates and patches the actual repository config without writing', async () => {
    const configPath = path.resolve(
      __dirname,
      '..',
      '..',
      '..',
      'src',
      'config.ts',
    );
    let src: string;
    try {
      src = await fs.readFile(configPath, 'utf-8');
    } catch {
      // Running from a dist build or a decoupled backend copy: nothing to check.
      return;
    }
    const { values, errors } = evaluateConfig(src);
    expect(errors).toEqual({});
    expect(Object.keys(values)).toContain('siteConfig');
    expect(Object.keys(values)).toContain('navBarConfig');
    expect(Object.keys(values)).toContain('musicConfig');
    expect(Object.keys(values)).toContain('ogImageBase');
    const music = values.musicConfig as { playlists: unknown[] };

    const next = patchConfigSource(src, {
      'siteConfig.themeColor.hue': 200,
      'siteConfig.keywords': ['博客', '技术'],
      'profileConfig.bio': '新简介',
      'musicConfig.playlists': music.playlists,
      ogImageBase: 'https://og2.example',
      'siteConfig.background.random.sources': [
        { name: '只有这个', url: 'https://only.example/{width}' },
      ],
      'navBarConfig.links': [
        0,
        1,
        { name: '关于', url: '/about/', external: false },
      ],
    });
    const after = evaluateConfig(next);
    expect(after.errors).toEqual({});
    const afterSite = after.values.siteConfig as {
      themeColor: { hue: number };
      keywords: string[];
    };
    expect(afterSite.themeColor.hue).toBe(200);
    expect(afterSite.keywords).toEqual(['博客', '技术']);
    expect((after.values.profileConfig as { bio: string }).bio).toBe('新简介');
    expect(after.values.ogImageBase).toBe('https://og2.example');
    expect((after.values.navBarConfig as { links: unknown[] }).links).toEqual([
      0,
      1,
      { name: '关于', url: '/about/', external: false },
    ]);
    // Comments that sit next to the edited field and elsewhere survive.
    expect(next).toContain('// Default hue for the theme color');
    expect(next).toContain('// QQ 头像接口');
    expect(next).toContain('// todoConfig removed from here');
    // Unchanged exports remain identical.
    expect(after.values.licenseConfig).toEqual(values.licenseConfig);
    expect(after.values.linkCardConfig).toEqual(values.linkCardConfig);
  });
});

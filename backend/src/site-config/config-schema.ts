/**
 * Field metadata for the site configuration page. This describes the editable
 * shape of `src/config.ts` to the admin UI (input types, options, hints) and
 * doubles as the validation whitelist: only keys listed here can be patched.
 */

export type ConfigFieldType =
  | 'string'
  | 'text'
  | 'number'
  | 'boolean'
  | 'select'
  | 'color-hue'
  | 'string-list'
  | 'sources'
  | 'favicons'
  | 'official-sites'
  | 'links'
  | 'nav-links'
  | 'playlists'
  | 'background';

export interface ConfigFieldMeta {
  path: string;
  label: string;
  type: ConfigFieldType;
  hint?: string;
  placeholder?: string;
  min?: number;
  max?: number;
  step?: number;
  options?: { value: string; label: string }[];
  /** Effective value when the property is absent from config.ts. */
  defaultValue?: unknown;
}

export interface ConfigSectionMeta {
  key: string;
  title: string;
  description: string;
  fields: ConfigFieldMeta[];
}

export const CONFIG_SECTIONS: ConfigSectionMeta[] = [
  {
    key: 'siteConfig',
    title: '站点信息',
    description: '站点标题、描述、语言与主题色',
    fields: [
      { path: 'siteConfig.title', label: '站点标题', type: 'string' },
      { path: 'siteConfig.subtitle', label: '副标题', type: 'string' },
      { path: 'siteConfig.description', label: '站点描述', type: 'text' },
      {
        path: 'siteConfig.keywords',
        label: '关键词',
        type: 'string-list',
        hint: '每行一个关键词',
      },
      {
        path: 'siteConfig.lang',
        label: '站点语言',
        type: 'select',
        options: [
          { value: 'zh_CN', label: '简体中文 (zh_CN)' },
          { value: 'zh_TW', label: '繁體中文 (zh_TW)' },
          { value: 'en', label: 'English (en)' },
          { value: 'ja', label: '日本語 (ja)' },
          { value: 'ko', label: '한국어 (ko)' },
          { value: 'es', label: 'Español (es)' },
          { value: 'th', label: 'ไทย (th)' },
        ],
      },
      {
        path: 'siteConfig.themeColor.hue',
        label: '主题色相',
        type: 'color-hue',
        min: 0,
        max: 360,
        step: 1,
        hint: '0-360，例如 340 为粉色、200 为青色',
      },
      {
        path: 'siteConfig.themeColor.fixed',
        label: '锁定主题色',
        type: 'boolean',
        hint: '隐藏访客的主题色选择器',
      },
      {
        path: 'siteConfig.themeColor.forceDarkMode',
        label: '强制暗色模式',
        type: 'boolean',
      },
      { path: 'siteConfig.toc.enable', label: '显示目录', type: 'boolean' },
      {
        path: 'siteConfig.toc.depth',
        label: '目录深度',
        type: 'select',
        options: [
          { value: '1', label: '1 级标题' },
          { value: '2', label: '2 级标题' },
          { value: '3', label: '3 级标题' },
        ],
      },
      {
        path: 'siteConfig.favicon',
        label: 'Favicon',
        type: 'favicons',
        hint: '可配置亮色/暗色与尺寸，留空使用默认图标',
      },
      {
        path: 'siteConfig.officialSites',
        label: '官方站点 / 镜像入口',
        type: 'official-sites',
      },
    ],
  },
  {
    key: 'siteConfig.banner',
    title: '横幅（Banner）',
    description: '文章页顶部横幅的图片与署名',
    fields: [
      { path: 'siteConfig.banner.enable', label: '启用横幅', type: 'boolean' },
      {
        path: 'siteConfig.banner.src',
        label: '横幅图片',
        type: 'string',
        hint: '相对 /public 的路径或完整 URL',
      },
      {
        path: 'siteConfig.banner.position',
        label: '图片位置',
        type: 'select',
        options: [
          { value: 'top', label: '顶部' },
          { value: 'center', label: '居中' },
          { value: 'bottom', label: '底部' },
        ],
      },
      {
        path: 'siteConfig.banner.credit.enable',
        label: '显示署名',
        type: 'boolean',
      },
      {
        path: 'siteConfig.banner.credit.text',
        label: '署名文字',
        type: 'string',
      },
      {
        path: 'siteConfig.banner.credit.url',
        label: '署名链接',
        type: 'string',
      },
    ],
  },
  {
    key: 'siteConfig.background',
    title: '背景',
    description: '固定背景或随机壁纸源',
    fields: [
      {
        path: 'siteConfig.background.enable',
        label: '启用背景',
        type: 'boolean',
      },
      {
        path: 'siteConfig.background.src',
        label: '固定背景图片',
        type: 'string',
        hint: '随机模式开启时忽略',
      },
      {
        path: 'siteConfig.background.position',
        label: '背景位置',
        type: 'select',
        options: [
          { value: 'top', label: '顶部' },
          { value: 'center', label: '居中' },
          { value: 'bottom', label: '底部' },
        ],
      },
      {
        path: 'siteConfig.background.size',
        label: '背景尺寸',
        type: 'select',
        options: [
          { value: 'cover', label: 'cover' },
          { value: 'contain', label: 'contain' },
          { value: 'auto', label: 'auto' },
        ],
      },
      {
        path: 'siteConfig.background.repeat',
        label: '重复方式',
        type: 'select',
        options: [
          { value: 'no-repeat', label: 'no-repeat' },
          { value: 'repeat', label: 'repeat' },
          { value: 'repeat-x', label: 'repeat-x' },
          { value: 'repeat-y', label: 'repeat-y' },
        ],
      },
      {
        path: 'siteConfig.background.attachment',
        label: '滚动方式',
        type: 'select',
        options: [
          { value: 'fixed', label: 'fixed' },
          { value: 'scroll', label: 'scroll' },
          { value: 'local', label: 'local' },
        ],
      },
      {
        path: 'siteConfig.background.opacity',
        label: '不透明度',
        type: 'number',
        min: 0,
        max: 1,
        step: 0.05,
      },
      {
        path: 'siteConfig.background.random.enable',
        label: '随机壁纸',
        type: 'boolean',
      },
      {
        path: 'siteConfig.background.random.sources',
        label: '壁纸源',
        type: 'sources',
        hint: '{width} 会替换为屏幕像素宽度；顺序不限',
      },
      {
        path: 'siteConfig.background.random.timeout',
        label: '单张超时（毫秒）',
        type: 'number',
        min: 1000,
        max: 60000,
        step: 500,
      },
      {
        path: 'siteConfig.background.random.maxAttempts',
        label: '并发拉取数',
        type: 'number',
        min: 1,
        max: 10,
        step: 1,
      },
    ],
  },
  {
    key: 'siteConfig.frostedGlass',
    title: '磨砂玻璃',
    description: '半透明卡片与毛玻璃模糊',
    fields: [
      {
        path: 'siteConfig.frostedGlass.enable',
        label: '启用磨砂玻璃',
        type: 'boolean',
      },
      {
        path: 'siteConfig.frostedGlass.blur',
        label: '模糊半径（px）',
        type: 'number',
        min: 0,
        max: 60,
        step: 1,
      },
      {
        path: 'siteConfig.frostedGlass.opacity',
        label: '亮色不透明度',
        type: 'number',
        min: 0,
        max: 1,
        step: 0.02,
      },
      {
        path: 'siteConfig.frostedGlass.darkOpacity',
        label: '暗色不透明度',
        type: 'number',
        min: 0,
        max: 1,
        step: 0.02,
      },
    ],
  },
  {
    key: 'navBarConfig',
    title: '导航栏',
    description: '顶部导航链接与分组下拉',
    fields: [
      {
        path: 'navBarConfig.links',
        label: '导航链接',
        type: 'nav-links',
        hint: 'LinkPreset.Home / LinkPreset.Archive 表示内置首页与归档；分组可含子链接',
      },
    ],
  },
  {
    key: 'profileConfig',
    title: '个人资料',
    description: '头像、昵称、简介与社交链接',
    fields: [
      { path: 'profileConfig.avatar', label: '头像', type: 'string' },
      { path: 'profileConfig.name', label: '昵称', type: 'string' },
      { path: 'profileConfig.bio', label: '简介', type: 'string' },
      { path: 'profileConfig.links', label: '个人链接', type: 'links' },
    ],
  },
  {
    key: 'licenseConfig',
    title: '版权协议',
    description: '文章底部显示的版权信息',
    fields: [
      { path: 'licenseConfig.enable', label: '启用版权协议', type: 'boolean' },
      { path: 'licenseConfig.name', label: '协议名称', type: 'string' },
      { path: 'licenseConfig.url', label: '协议链接', type: 'string' },
    ],
  },
  {
    key: 'wikiLinkConfig',
    title: '双链（Wiki Link）',
    description: '`[[slug]]` 站内链接与反向链接',
    fields: [
      { path: 'wikiLinkConfig.enable', label: '启用双链', type: 'boolean' },
      {
        path: 'wikiLinkConfig.backlinks',
        label: '显示反向链接',
        type: 'boolean',
      },
      {
        path: 'wikiLinkConfig.outlinks',
        label: '显示本文引用',
        type: 'boolean',
      },
      {
        path: 'wikiLinkConfig.maxBacklinks',
        label: '反向链接上限',
        type: 'number',
        min: 0,
        max: 100,
        step: 1,
      },
      {
        path: 'wikiLinkConfig.brokenLinkWarn',
        label: '断链告警',
        type: 'boolean',
      },
    ],
  },
  {
    key: 'linkCardConfig',
    title: '链接卡片',
    description: '正文独占段落的外链渲染为站点卡片',
    fields: [
      { path: 'linkCardConfig.enable', label: '启用链接卡片', type: 'boolean' },
      {
        path: 'linkCardConfig.timeout',
        label: '抓取超时（毫秒）',
        type: 'number',
        min: 500,
        max: 30000,
        step: 500,
      },
      { path: 'linkCardConfig.cacheDir', label: '缓存目录', type: 'string' },
      {
        path: 'linkCardConfig.cacheMaxAge',
        label: '缓存有效期（毫秒）',
        type: 'number',
        min: 60000,
        step: 60000,
      },
      {
        path: 'linkCardConfig.skipDomains',
        label: '跳过的域名',
        type: 'string-list',
        hint: '每行一个域名',
      },
      {
        path: 'linkCardConfig.logWarnings',
        label: '抓取失败打印警告',
        type: 'boolean',
      },
    ],
  },
  {
    key: 'imageFallbackConfig',
    title: '图片回退',
    description: '原始域名加载失败时替换的图片源',
    fields: [
      {
        path: 'imageFallbackConfig.enable',
        label: '启用图片回退',
        type: 'boolean',
      },
      {
        path: 'imageFallbackConfig.originalDomain',
        label: '原始域名',
        type: 'string',
      },
      {
        path: 'imageFallbackConfig.fallbackDomain',
        label: '回退域名',
        type: 'string',
      },
    ],
  },
  {
    key: 'statsConfig',
    title: '访问统计',
    description: '站内自建访问统计开关',
    fields: [
      { path: 'statsConfig.enable', label: '启用访问统计', type: 'boolean' },
    ],
  },
  {
    key: 'expressiveCodeConfig',
    title: '代码高亮',
    description: 'Expressive Code 主题',
    fields: [
      { path: 'expressiveCodeConfig.theme', label: '高亮主题', type: 'string' },
    ],
  },
  {
    key: 'gitHubEditConfig',
    title: 'GitHub 编辑链接',
    description: '文章底部「在 GitHub 编辑」入口',
    fields: [
      {
        path: 'gitHubEditConfig.enable',
        label: '启用编辑链接',
        type: 'boolean',
      },
      {
        path: 'gitHubEditConfig.baseUrl',
        label: '仓库文章目录 URL',
        type: 'string',
      },
    ],
  },
  {
    key: 'ogImageBase',
    title: 'OG 分享图',
    description: '动态 OG 图所在的 EdgeOne Pages 域名',
    fields: [
      {
        path: 'ogImageBase',
        label: 'OG 图片域名',
        type: 'string',
        hint: '必须是部署了 Cloud Function 的绝对 URL 域名',
      },
    ],
  },
  {
    key: 'chatConfig',
    title: 'AI 助手用量',
    description: '输入框上方的 token 用量条',
    fields: [
      { path: 'chatConfig.usage.enable', label: '显示用量条', type: 'boolean' },
      {
        path: 'chatConfig.usage.scope',
        label: '统计口径',
        type: 'select',
        defaultValue: 'session',
        options: [
          { value: 'session', label: '会话累计' },
          { value: 'message', label: '每轮单独显示' },
        ],
      },
      {
        path: 'chatConfig.usage.pricing.inputPerMillion',
        label: '输入单价 / 百万 token',
        type: 'number',
        min: 0,
        step: 0.01,
      },
      {
        path: 'chatConfig.usage.pricing.outputPerMillion',
        label: '输出单价 / 百万 token',
        type: 'number',
        min: 0,
        step: 0.01,
      },
      {
        path: 'chatConfig.usage.pricing.currency',
        label: '货币代码',
        type: 'string',
        placeholder: 'USD',
      },
    ],
  },
  {
    key: 'musicConfig',
    title: '音乐页',
    description: '歌单列表与电台串词语音',
    fields: [
      {
        path: 'musicConfig.playlists',
        label: '歌单',
        type: 'playlists',
        hint: '网易云写 id；QQ 音乐需显式选择来源',
      },
      {
        path: 'musicConfig.tts.enable',
        label: '启用云端语音合成',
        type: 'boolean',
        defaultValue: true,
      },
      {
        path: 'musicConfig.tts.voice',
        label: '音色',
        type: 'select',
        options: [
          { value: 'zh-CN-XiaoxiaoNeural', label: '晓晓（女声）' },
          { value: 'zh-CN-YunxiNeural', label: '云希（男声）' },
          { value: 'zh-CN-XiaoyiNeural', label: '晓伊（女声）' },
          { value: 'zh-CN-YunjianNeural', label: '云健（男声）' },
          { value: 'zh-CN-YunyangNeural', label: '云扬（男声）' },
        ],
      },
      {
        path: 'musicConfig.tts.rate',
        label: '语速',
        type: 'string',
        placeholder: '-4%',
      },
      {
        path: 'musicConfig.tts.pitch',
        label: '音调',
        type: 'string',
        placeholder: '-2Hz',
      },
      {
        path: 'musicConfig.tts.apiBase',
        label: '接口基址',
        type: 'string',
        placeholder: '/api/tts',
      },
    ],
  },
];

/** Field meta lookup by path, including fields nested under structured editors. */
const FIELD_TYPES: Record<string, ConfigFieldType> = {};
for (const section of CONFIG_SECTIONS) {
  for (const field of section.fields) {
    FIELD_TYPES[field.path] = field.type;
  }
}

export const SECRET_CONFIG_HINTS: Record<string, string> = {
  'chatConfig.usage.pricing': '单价留空只显示 token；换模型后记得同步',
};

/**
 * Validate incoming patch entries against field metadata.
 * Returns a list of error messages; empty means the patch is acceptable.
 */
export function validateConfigPatch(patch: Record<string, unknown>): string[] {
  const errors: string[] = [];
  for (const [key, value] of Object.entries(patch)) {
    const type = FIELD_TYPES[key];
    if (!type) {
      errors.push(`不允许修改的配置项：${key}`);
      continue;
    }
    errors.push(...validateValue(key, type, value));
  }
  return errors;
}

function validateValue(
  key: string,
  type: ConfigFieldType,
  value: unknown,
): string[] {
  // Nested optional settings can be cleared by sending null (the property is
  // removed); top-level fields must always keep a concrete value.
  const nested = key.split('.').length >= 3;
  if (value === null && nested && ['string', 'text', 'select'].includes(type)) {
    return [];
  }
  switch (type) {
    case 'string':
    case 'text':
      return typeof value === 'string' ? [] : [`${key} 需要字符串`];
    case 'number': {
      if (value === null && nested) return [];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return [`${key} 需要数字`];
      }
      return [];
    }
    case 'color-hue': {
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        value < 0 ||
        value > 360
      ) {
        return [`${key} 需要在 0 到 360 之间`];
      }
      return [];
    }
    case 'boolean':
      return typeof value === 'boolean' ? [] : [`${key} 需要布尔值`];
    case 'select': {
      const field = CONFIG_SECTIONS.flatMap((s) => s.fields).find(
        (f) => f.path === key,
      );
      const allowed = (field?.options ?? []).map((o) => o.value);
      if (
        typeof value !== 'string' ||
        (allowed.length > 0 && !allowed.includes(value))
      ) {
        return [`${key} 的值不在允许范围内`];
      }
      return [];
    }
    case 'string-list':
      return Array.isArray(value) &&
        value.every((item) => typeof item === 'string')
        ? []
        : [`${key} 需要字符串数组`];
    case 'sources': {
      if (!Array.isArray(value)) return [`${key} 需要数组`];
      return value.flatMap((item, index) => {
        if (!item || typeof item !== 'object')
          return [`${key}[${index}] 需要对象`];
        const source = item as Record<string, unknown>;
        const errs: string[] = [];
        if (typeof source.name !== 'string' || !source.name.trim()) {
          errs.push(`${key}[${index}].name 不能为空`);
        }
        if (typeof source.url !== 'string' || !source.url.trim()) {
          errs.push(`${key}[${index}].url 不能为空`);
        }
        if (
          source.mobileUrl !== undefined &&
          typeof source.mobileUrl !== 'string'
        ) {
          errs.push(`${key}[${index}].mobileUrl 需要字符串`);
        }
        return errs;
      });
    }
    case 'favicons': {
      if (!Array.isArray(value)) return [`${key} 需要数组`];
      return value.flatMap((item, index) => {
        if (!item || typeof item !== 'object')
          return [`${key}[${index}] 需要对象`];
        const favicon = item as Record<string, unknown>;
        const errs: string[] = [];
        if (typeof favicon.src !== 'string' || !favicon.src.trim()) {
          errs.push(`${key}[${index}].src 不能为空`);
        }
        if (
          favicon.theme !== undefined &&
          favicon.theme !== 'light' &&
          favicon.theme !== 'dark'
        ) {
          errs.push(`${key}[${index}].theme 只能是 light 或 dark`);
        }
        if (favicon.sizes !== undefined && typeof favicon.sizes !== 'string') {
          errs.push(`${key}[${index}].sizes 需要字符串`);
        }
        return errs;
      });
    }
    case 'official-sites': {
      if (!Array.isArray(value)) return [`${key} 需要数组`];
      return value.flatMap((item, index) => {
        if (typeof item === 'string') {
          return item.trim() ? [] : [`${key}[${index}] 不能为空`];
        }
        if (!item || typeof item !== 'object')
          return [`${key}[${index}] 需要字符串或对象`];
        const site = item as Record<string, unknown>;
        if (typeof site.url !== 'string' || typeof site.alias !== 'string') {
          return [`${key}[${index}] 需要 url 与 alias`];
        }
        return [];
      });
    }
    case 'links': {
      if (!Array.isArray(value)) return [`${key} 需要数组`];
      return value.flatMap((item, index) => {
        if (!item || typeof item !== 'object')
          return [`${key}[${index}] 需要对象`];
        const link = item as Record<string, unknown>;
        const errs: string[] = [];
        for (const field of ['name', 'icon', 'url'] as const) {
          if (typeof link[field] !== 'string' || !link[field].trim()) {
            errs.push(`${key}[${index}].${field} 不能为空`);
          }
        }
        return errs;
      });
    }
    case 'nav-links': {
      if (!Array.isArray(value)) return [`${key} 需要数组`];
      return value.flatMap((item, index) =>
        validateNavLink(`${key}[${index}]`, item),
      );
    }
    case 'playlists': {
      if (!Array.isArray(value)) return [`${key} 需要数组`];
      return value.flatMap((item, index) => {
        if (!item || typeof item !== 'object')
          return [`${key}[${index}] 需要对象`];
        const playlist = item as Record<string, unknown>;
        const errs: string[] = [];
        if (
          typeof playlist.id !== 'string' ||
          !/^\d+$/.test(playlist.id.trim())
        ) {
          errs.push(`${key}[${index}].id 需要纯数字歌单 ID`);
        }
        if (playlist.name !== undefined && typeof playlist.name !== 'string') {
          errs.push(`${key}[${index}].name 需要字符串`);
        }
        if (
          playlist.source !== undefined &&
          playlist.source !== 'netease' &&
          playlist.source !== 'qq'
        ) {
          errs.push(`${key}[${index}].source 只能是 netease 或 qq`);
        }
        return errs;
      });
    }
    case 'background':
      return []; // not exposed as a single field
  }
}

function validateNavLink(prefix: string, item: unknown): string[] {
  // Numeric presets (LinkPreset.Home / LinkPreset.Archive) are valid entries.
  if (typeof item === 'number') {
    return item === 0 || item === 1 ? [] : [`${prefix} 不是有效的内置导航`];
  }
  if (!item || typeof item !== 'object') {
    return [`${prefix} 需要对象或内置导航编号`];
  }
  const link = item as Record<string, unknown>;
  const errs: string[] = [];
  if (typeof link.name !== 'string' || !link.name.trim()) {
    errs.push(`${prefix}.name 不能为空`);
  }
  if (typeof link.url !== 'string' || !link.url.trim()) {
    errs.push(`${prefix}.url 不能为空`);
  }
  if (link.external !== undefined && typeof link.external !== 'boolean') {
    errs.push(`${prefix}.external 需要布尔值`);
  }
  if (link.children !== undefined) {
    if (!Array.isArray(link.children)) {
      errs.push(`${prefix}.children 需要数组`);
    } else {
      link.children.forEach((child, i) => {
        errs.push(...validateNavLink(`${prefix}.children[${i}]`, child));
      });
    }
  }
  return errs;
}

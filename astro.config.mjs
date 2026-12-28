import sitemap from "@astrojs/sitemap";
import svelte from "@astrojs/svelte";
import tailwind from "@astrojs/tailwind";
import swup from "@swup/astro";
import icon from "astro-icon";
import { defineConfig } from "astro/config";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import rehypeComponents from "rehype-components"; /* Render the custom directive content */
import rehypeKatex from "rehype-katex";
import rehypeSlug from "rehype-slug";
import remarkDirective from "remark-directive"; /* Handle directives */
import remarkGithubAdmonitionsToDirectives from "remark-github-admonitions-to-directives";
import remarkMath from "remark-math";
import remarkSectionize from "remark-sectionize";
import { imageFallbackConfig, linkCardConfig, siteConfig, wikiLinkConfig } from "./src/config.ts";
import { AdmonitionComponent } from "./src/plugins/rehype-component-admonition.mjs";
import { GithubCardComponent } from "./src/plugins/rehype-component-github-card.mjs";
import rehypeImageFallback from "./src/plugins/rehype-image-fallback.mjs";
import rehypeLinkCard from "./src/plugins/rehype-link-card.mjs";
import rehypeLivePhoto from "./src/plugins/rehype-live-photo.mjs";
import rehypeNoteImages from "./src/plugins/rehype-note-images.mjs";
import { parseDirectiveNode } from "./src/plugins/remark-directive-rehype.js";
import { remarkExcerpt } from "./src/plugins/remark-excerpt.js";
import { remarkReadingTime } from "./src/plugins/remark-reading-time.mjs";
import rehypeExternalLinks from "rehype-external-links";
import rehypeTableWrap from "./src/plugins/rehype-table-wrap.mjs";
import expressiveCode from "astro-expressive-code";
import { pluginCollapsibleSections } from "@expressive-code/plugin-collapsible-sections";
import { pluginLineNumbers } from "@expressive-code/plugin-line-numbers";
import { expressiveCodeConfig } from "./src/config.ts";
// import { pluginLanguageBadge } from "./src/plugins/expressive-code/language-badge.ts";
import { pluginCustomCopyButton } from "./src/plugins/expressive-code/custom-copy-button.js";
import { devImageBed } from "./src/plugins/dev-image-bed.mjs";
import { devMusicApi } from "./src/plugins/dev-music-api.mjs";
import { devSearchIndex } from "./src/plugins/dev-search-index.mjs";
import { devStatsApi } from "./src/plugins/dev-stats-api.mjs";
import { devTtsApi } from "./src/plugins/dev-tts-api.mjs";
import { remarkWikiLink } from "./src/plugins/remark-wikilink.js";
import { scanWikiTargets } from "./src/utils/wikilink-targets.ts";
import { defineConfig, passthroughImageService } from "astro/config";

// https://astro.build/config
export default defineConfig({
  server: {
    port: 25544,
  },
  image: {
    service: passthroughImageService(),
  },
  site: "https://blog.meowrain.cn",
  base: "/",
  trailingSlash: "always",
  output: "static",
  redirects: {
    "/donate": "/sponsors",
    "/ak":
      "https://akile.io/register?aff_code=503fe5ea-e7c5-4d68-ae05-6de99513680e",
    "/kook": "https://kook.vip/K29zpT",
    "/long":
      "https://iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii.iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii.in/",
    "/mly": "https://muleyun.com/aff/GOTRJLPN",
    "/tg": "https://t.me/+_07DERp7k1ljYTc1",
    "/tit": "/posts/pin/",
    "/tly": "https://tianlicloud.cn/aff/HNNCFKGP",
    "/wly": "https://wl.awcmam.com/#/register?code=FNQwOQBM",
    "/yyb": "https://www.rainyun.com/acofork_?s=bilibili",
    "/iku": "https://ikuuu.de/auth/register?code=Bjou",
    "/esa":
      "https://tianchi.aliyun.com/specials/promotion/freetier/esa?taskCode=25254&recordId=c856e61228828a0423417a767828d166",
  },
  integrations: [
    tailwind({
      nesting: true,
    }),
    swup({
      theme: false,
      animationClass: "transition-swup-", // see https://swup.js.org/options/#animationselector
      // the default value `transition-` cause transition delay
      // when the Tailwind class `transition-all` is used
      containers: ["main", "#toc"],
      smoothScrolling: true,
      cache: true,
      preload: true,
      accessibility: true,
      updateHead: true,
      updateBodyClass: false,
      globalInstance: true,
    }),
    icon({
      include: {
        "preprocess: vitePreprocess(),": ["*"],
        "fa6-brands": ["*"],
        "fa6-regular": ["*"],
        "fa6-solid": ["*"],
        "simple-icons": ["*"],
        "material-symbols-light": ["*"],
        "material-symbols": ["*"],
      },
    }),
    svelte(),
    sitemap(),
    expressiveCode({
      themes: [expressiveCodeConfig.theme, expressiveCodeConfig.theme],
      plugins: [
        pluginCollapsibleSections(),
        pluginLineNumbers(),
        // pluginLanguageBadge(),
        pluginCustomCopyButton(),
      ],
      defaultProps: {
        wrap: true,
        overridesByLang: {
          shellsession: {
            showLineNumbers: false,
          },
        },
      },
      styleOverrides: {
        codeBackground: "var(--codeblock-bg)",
        borderRadius: "0.25rem",
        borderColor: "none",
        codeFontSize: "0.875rem",
        codeFontFamily:
          "'JetBrains Mono Variable', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace",
        codeLineHeight: "1.5rem",
        frames: {
          editorBackground: "var(--codeblock-bg)",
          terminalBackground: "var(--codeblock-bg)",
          terminalTitlebarBackground: "var(--codeblock-topbar-bg)",
          editorTabBarBackground: "var(--codeblock-topbar-bg)",
          editorActiveTabBackground: "none",
          editorActiveTabIndicatorBottomColor: "var(--primary)",
          editorActiveTabIndicatorTopColor: "none",
          editorTabBarBorderBottomColor: "var(--codeblock-topbar-bg)",
          terminalTitlebarBorderBottomColor: "none",
        },
        textMarkers: {
          delHue: 0,
          insHue: 180,
          markHue: 250,
        },
      },
      frames: {
        showCopyToClipboardButton: false,
      },
    }),
  ],
  markdown: {
    remarkPlugins: [
      // 双链 [[slug]]：换成真实的 link 节点，顺手把出链清单写进 frontmatter。
      // 标题表在这里同步扫目录得到：配置求值时 astro:content 还不可用，
      // 而 remark 插件是同步注册的，不能 await 集合。
      [
        remarkWikiLink,
        {
          enable: wikiLinkConfig.enable,
          brokenLinkWarn: wikiLinkConfig.brokenLinkWarn,
          posts: wikiLinkConfig.enable
            ? scanWikiTargets("./src/content/posts")
            : new Map(),
        },
      ],
      remarkMath,
      remarkReadingTime,
      remarkExcerpt,
      remarkGithubAdmonitionsToDirectives,
      remarkDirective,
      remarkSectionize,
      parseDirectiveNode,
    ],
    rehypePlugins: [
      rehypeKatex,
      rehypeSlug,
      rehypeTableWrap,
      // 碎碎念正文独占段落的图片包成 figure + figcaption（只认 src/content/notes/，见插件说明）
      rehypeNoteImages,
      // 实况照片：带 live 标记（title="live" 或 data-live）的 <img> 包成 <span data-live-photo>
      // 必须放在 rehypeNoteImages 之后，碎碎念的 figure 包裹仍能生效
      rehypeLivePhoto,
      [rehypeImageFallback, imageFallbackConfig],
      [
        rehypeComponents,
        {
          components: {
            github: GithubCardComponent,
            note: (x, y) => AdmonitionComponent(x, y, "note"),
            tip: (x, y) => AdmonitionComponent(x, y, "tip"),
            important: (x, y) => AdmonitionComponent(x, y, "important"),
            caution: (x, y) => AdmonitionComponent(x, y, "caution"),
            warning: (x, y) => AdmonitionComponent(x, y, "warning"),
          },
        },
      ],
      // 独占段落的外链 → 网站卡片。要放在 rehypeExternalLinks 之前，
      // 这样拿到的是 markdown 原始 <a>，判定更干净（卡片自己加 target/rel）。
      [
        rehypeLinkCard,
        {
          enable: linkCardConfig.enable,
          site: "https://blog.meowrain.cn",
          timeout: linkCardConfig.timeout,
          cacheDir: linkCardConfig.cacheDir,
          cacheMaxAge: linkCardConfig.cacheMaxAge,
          skipDomains: linkCardConfig.skipDomains,
          log: linkCardConfig.logWarnings ? console.warn : () => {},
        },
      ],
      [
        rehypeExternalLinks,
        {
          target: "_blank",
        },
      ],
      [
        rehypeAutolinkHeadings,
        {
          behavior: "append",
          properties: {
            className: ["anchor"],
          },
          content: {
            type: "element",
            tagName: "span",
            properties: {
              className: ["anchor-icon"],
              "data-pagefind-ignore": true,
            },
            children: [
              {
                type: "text",
                value: "#",
              },
            ],
          },
        },
      ],
    ],
  },
  vite: {
    assetsInclude: ["**/*.awebp"],
    // astro dev 不跑 EdgeOne Pages Function，本地图床中间件顶上 /api/i/*
    // /api/music/* 同理：本地直接复用云函数那份 onRequest
    // devSearchIndex：dev 下给 /search-index/*.json 补斜杠，和静态托管行为对齐
    plugins: [devImageBed(), devMusicApi(), devTtsApi(), devSearchIndex(), devStatsApi()],
    build: {
      rollupOptions: {
        onwarn(warning, warn) {
          // temporarily suppress this warning
          if (
            warning.message.includes("is dynamically imported by") &&
            warning.message.includes("but also statically imported by")
          ) {
            return;
          }
          warn(warning);
        },
      },
    },
  },
});

import type { AUTO_MODE, DARK_MODE, LIGHT_MODE } from "@constants/constants";

export type SiteConfig = {
	title: string;
	subtitle: string;
	description?: string;
	keywords?: string[];

	lang: string;

	themeColor: {
		hue: number;
		fixed: boolean;
		forceDarkMode?: boolean;
	};
	banner: {
		enable: boolean;
		src: string;
		position?: "top" | "center" | "bottom";
		credit: {
			enable: boolean;
			text: string;
			url?: string;
		};
	};
	background: {
		enable: boolean;
		src: string;
		position?: "top" | "center" | "bottom";
		size?: "cover" | "contain" | "auto";
		repeat?: "no-repeat" | "repeat" | "repeat-x" | "repeat-y";
		attachment?: "fixed" | "scroll" | "local";
		opacity?: number;
		/**
		 * 随机背景图。开启后忽略 `src`，每次打开页面从 `sources` 里随机挑一个
		 * 接口拉图；加载失败自动换下一个源，全部失败则回落到纯渐变背景。
		 */
		random?: {
			enable: boolean;
			sources: BackgroundSource[];
			/** 单张图加载超时（毫秒），超时即放弃，默认 6000 */
			timeout?: number;
			/** 一次并发拉几个源，默认 3 */
			maxAttempts?: number;
		};
	};
	/**
	 * 磨砂玻璃（毛玻璃）外观。开启后卡片变成半透明并模糊背后的背景，
	 * 同时背景会叠一层跟随主题色的柔光色块。纯 CSS，不需要额外图片。
	 */
	frostedGlass?: {
		enable: boolean;
		blur?: number;
		opacity?: number;
		darkOpacity?: number;
	};
	toc: {
		enable: boolean;
		depth: 1 | 2 | 3;
	};

	favicon: Favicon[];
	officialSites?: (string | { url: string; alias: string })[];
};

/** 随机背景图的一个图源。`mobileUrl` 不填时移动端也用 `url`。 */
export type BackgroundSource = {
	name: string;
	url: string;
	mobileUrl?: string;
};

export type Favicon = {
	src: string;
	theme?: "light" | "dark";
	sizes?: string;
};

export enum LinkPreset {
	Home = 0,
	Archive = 1,
}

export type NavBarLink = {
	name: string;
	url: string;
	external?: boolean;
	// 有 children 时，该链接会渲染成下拉菜单，url 仅作为占位
	children?: NavBarLink[];
};

export type NavBarConfig = {
	links: (NavBarLink | LinkPreset)[];
};

export type ProfileConfig = {
	avatar?: string;
	name: string;
	bio?: string;
	links: {
		name: string;
		url: string;
		icon: string;
	}[];
};

export type LicenseConfig = {
	enable: boolean;
	name: string;
	url: string;
};

export type MusicConfig = {
	/**
	 * 音乐页要展示的歌单。`id` 取分享链接里的那串数字：
	 * 网易云是 `music.163.com/#/playlist?id=<数字>`，
	 * QQ 音乐是 `y.qq.com/n/ryqq/playlist/<数字>`（长 id，别用短 dissid）。
	 * `source` 缺省是网易云；两家的歌单 id 都是纯数字，所以不能靠猜。
	 *
	 * 私密歌单 / 会员歌：网易云需要在部署环境里配 NETEASE_COOKIE（见 README 的「音乐页」）；
	 * QQ 那条路不登录、不读 Cookie，只支持公开歌单。
	 */
	playlists: {
		id: string;
		/** 可选：覆盖显示名；留空就用上游返回的歌单名 */
		name?: string;
		/** 曲库，缺省 netease */
		source?: "netease" | "qq";
	}[];
	/**
	 * 电台串词的语音。默认走站内云函数 /api/tts（Edge 朗读的神经语音，
	 * 默认晓晓），音色由这里指定；合成失败时自动回落浏览器自带语音。
	 */
	tts?: {
		/** false = 完全不请求云函数，直接用浏览器语音 */
		enable?: boolean;
		/** 音色，只接受 cloud-functions/_edge-tts.js 的白名单 */
		voice?: string;
		/** 语速，形如 "-4%" */
		rate?: string;
		/** 音调，形如 "-2Hz" */
		pitch?: string;
		/** 接口基址，默认 /api/tts（后面会自动拼 /say） */
		apiBase?: string;
	};
};

export type ImageFallbackConfig = {
	enable: boolean;
	originalDomain: string;
	fallbackDomain: string;
};

export type StatsConfig = {
	enable: boolean;
};

export type LIGHT_DARK_MODE =
	| typeof LIGHT_MODE
	| typeof DARK_MODE
	| typeof AUTO_MODE;

export type BlogPostData = {
	body: string;
	title: string;
	published: Date;
	description: string;
	tags: string[];
	category?: string | string[];
	draft?: boolean;
	image?: string;
	series?: string;
	seriesOrder?: number;
	prevTitle?: string;
	prevSlug?: string;
	nextTitle?: string;
	nextSlug?: string;
};

export type ExpressiveCodeConfig = {
	theme: string;
};

export type GitHubEditConfig = {
	enable: boolean;
	baseUrl: string;
};

/** 双链（wikilink）：正文里写 `[[slug]]` 生成站内链接 + 文末反向链接面板。 */
export type WikiLinkConfig = {
	/** 关掉后 `[[slug]]` 原样显示成文本，不生成任何节点 */
	enable: boolean;
	/** 文章底部展示「反向链接」卡片 */
	backlinks: boolean;
	/** 文章底部展示「本文引用了」卡片（本期先不做，只留开关） */
	outlinks: boolean;
	/** 反向链接最多展示几条 */
	maxBacklinks: number;
	/** 构建时对不存在的 slug / 锚点打印 `console.warn` */
	brokenLinkWarn: boolean;
};

/** 链接卡片：正文里独占一段的外链自动渲染成站点卡片。 */
export type LinkCardConfig = {
	/** 总开关，关掉后所有链接保持原样 */
	enable: boolean;
	/** 抓取超时（毫秒），超时即降级，不会让 build 失败 */
	timeout: number;
	/** 元数据落盘缓存目录（相对项目根目录，已 gitignore） */
	cacheDir: string;
	/** 缓存有效期（毫秒），过期后重新抓取 */
	cacheMaxAge: number;
	/** 额外跳过的域名（除了与 site 同域的链接） */
	skipDomains: string[];
	/** 抓取失败时打印 warn，便于排查但仍不影响构建 */
	logWarnings: boolean;
};

/** /chat/ 页的用量展示。用量数字由 agents/_agent-loop.ts 发在 SSE 里，这里只管怎么显示 */
export type ChatConfig = {
	usage?: {
		/** 要不要在输入框上方显示 token 用量条；关掉就完全不渲染 */
		enable: boolean;
		/**
		 * 显示口径：`session` 只给会话累计（刷新即清零），`message` 再给每一轮加一行。
		 * 单轮数字要刷新后也留住，得让 /history 返回 usage —— 现在不返回，见 README。
		 */
		scope?: "session" | "message";
		/**
		 * 单价，**每百万 token** 多少 `currency`。留空就只显示 token 数、不显示钱。
		 *
		 * 不要照抄文档价目表就完事：agents/_model.ts:15 允许用 `LLM_MODEL` 换模型，
		 * 换了模型而这里有价签，界面上的钱就是错的。宁可留空。
		 */
		pricing?: {
			inputPerMillion?: number;
			outputPerMillion?: number;
			/** 货币代码，默认 USD；$ / ¥ / € 会显示成符号 */
			currency?: string;
		};
	};
};

// Category types
export type CategoryPath = string[];
export type CategoryPathString = string;

export interface CategoryNode {
	name: string;
	path: CategoryPath;
	pathString: string;
	url: string;
	count: number;
	children?: CategoryNode[];
}

export interface CategoryTree {
	[key: string]: CategoryNode;
}

/**
 * /chat/ 的追问建议：一轮答完，就地给 2–3 个能接着点的下一问。
 * 纯函数、零依赖、不碰 DOM —— Node 里直接跑单测（tests/followups.test.ts）。
 *
 * 为什么在本地按规则算（ISSUE #39 的方案 A），而不是让模型再吐一轮推荐问题：
 * 1. 追问是界面上的小配件，不该为它多花一次模型调用和一跳延迟；
 * 2. 规则命中什么，看一眼这张表就知道，不用调提示词、不用解析输出格式；
 * 3. 推荐文本由前端持有，点一下就能走已有的排队路径（`enqueue`），不经过服务端。
 *
 * 代价是模板化：同一类回答给出的句子是固定的，只靠「问题里的关键词」和
 * 「这一轮用过什么工具」区分。缓解手段是让问题里的关键词至少进一条，
 * 以及同一条建议在一个会话里只推一次（`FollowupInput.used`）。
 * 剩下的限制：关键词抽得出来但很泛（比如「最近」）时，建议会显得空。
 */

/** 最多给几条（界面上一行放得下、又不至于像一堵墙） */
export const MAX_FOLLOWUPS = 3;
/** 正文超过这么多字算「长回答」，建议用户让它收敛 */
export const LONG_ANSWER_CHARS = 600;
/** 关键词最多带几个字进建议（按码点，emoji 不会被切一半） */
const TOPIC_MAX_CHARS = 12;

/** 这一轮的上下文：全由调用方算好，纯函数只管出句子 */
export interface FollowupInput {
	/** 用户这一轮问的 */
	question: string;
	/** 这一轮的回答正文（工具片段不算） */
	answer: string;
	/** 这一轮真正跑完的工具名（web_search / search / radio_tracks ...） */
	toolNames: string[];
	/** 回答里有没有代码块 */
	hasCode: boolean;
	/** 回答背后有没有可点的来源（联网结果 / 站内文章） */
	hasSources: boolean;
	/** 这条会话里已经推过或点过的建议，不再重复推 */
	used?: readonly string[];
}

/**
 * 兜底句：一条规则都没命中时用它们补到 2 条。
 *
 * 给 4 条而不是 2 条，是因为它们也要走「已用集合」过滤 —— 一条会话里
 * 连问几次闲聊，前两句用过之后还能接着给新的，不至于第二轮就没得推。
 */
const FALLBACKS: readonly string[] = [
	"举个具体例子",
	"展开讲讲第 2 点",
	"换个更简单的说法",
	"还有别的角度吗？",
];

/** 回答里的不确定表述：模型自己都在打太极时，值得追一句「有没有权威说法」 */
const HEDGE_WORDS: readonly string[] = [
	"可能",
	"也许",
	"或许",
	"大概",
	"大致",
	"一般来说",
	"通常是",
	"通常",
	"似乎",
	"应该是",
	"不确定",
	"据我所知",
	"暂时没有查到",
	"没有查到",
	"待确认",
];

/** 抽关键词时整词丢掉的词：纯疑问词 / 虚词，留下它们只会拼出「关于『什么』…」 */
const STOP_WORDS: ReadonlySet<string> = new Set([
	"什么",
	"怎么",
	"怎样",
	"如何",
	"为什么",
	"为何",
	"哪个",
	"哪些",
	"哪种",
	"多少",
	"多久",
	"能不能",
	"可不可以",
	"可以",
	"是否",
	"是不是",
	"有没有",
	"请问",
	"介绍",
	"解释",
	"一下",
	"聊聊",
	"说说",
	"讲讲",
	"帮我",
	"我想",
	"想问",
	"the",
	"a",
	"an",
	"is",
	"are",
	"was",
	"were",
	"do",
	"does",
	"did",
	"how",
	"what",
	"why",
	"which",
	"when",
	"who",
	"where",
	"to",
	"in",
	"on",
	"of",
	"for",
	"and",
	"or",
	"with",
	"my",
	"me",
	"you",
	"it",
	"its",
	"can",
	"could",
	"should",
	"would",
	"please",
	"about",
	"tell",
	"explain",
	"use",
	"using",
	"vs",
	"versus",
	"difference",
	"between",
]);
/** 单看都是「有个东西」的泛词：抽成主题只会得到一句谁都适用的废话 */
const VAGUE_WORDS: ReadonlySet<string> = new Set([
	"值得关注",
	"值得一说",
	"相关",
	"东西",
	"情况",
	"内容",
	"方面",
	"方式",
	"方法",
	"时候",
	"事情",
	"这个",
	"那个",
	"随便",
	"随便说说",
	"闲聊",
	"最近",
	"目前",
	"现在",
	"今天",
	"昨天",
	"明天",
	"今年",
	"去年",
]);

/** 中文疑问词直接粘在句首，按「整段前缀」剥（`什么是` 这类不会被 STOP_WORDS 拆开） */
const LEAD_NOISE =
	/^(?:我想知道|想问一下|想问问|请问一下|请帮我|帮我|介绍一下|解释一下|说一下|讲讲|聊聊|说说|什么是|是什么|为什么|为何|怎么|怎样|如何|哪些|哪个|多少|能否|能不能|可不可以|请问|请)+/u;

/** 夹在句子中间的套话：不剥掉的话纯中文问题会挤出一个「解释一下这个」当主题 */
const MID_NOISE =
	/(?:我想知道|想问一下|请问一下|解释一下|介绍一下|说一下|讲一讲|聊聊|说说|有什么|有没有|是什么|为什么|怎么办|怎么样|怎么回事|是不是)+/gu;

/** 语气词贴在词尾：`持久化的` → `持久化` */
const TAIL_NOISE = /(?:的|了|呢|吗|吧|啊|呀|哦|嘛)+$/u;

/**
 * 看得出「这是个问题时」才给带主题的追问。
 *
 * 「今天天气不错，随便聊聊」这种纯陈述里抽出来的「主题」是一句话，套进模板就是
 * 「再多讲讲『今天天气不错』」—— 读起来像机器人。没有疑问 / 求讲解的意图，
 * 就把这条让给兜底句，界面反而更正常。
 */
const INTENT_RE =
	/[？?]|什么|怎么|怎样|如何|为什么|为何|哪|多少|区别|是否|能不能|可不可以|吗|介绍|讲讲|解释|讲解|科普|what|how|why|which|when|where|explain|compare|difference|vs/i;

/** 有 fenced code block 就当代码场景（``` 和 ~~~ 两种围栏都认） */
export function hasCodeBlock(answer: string): boolean {
	return /```[\s\S]*?```/.test(answer) || /~~~[\s\S]*?~~~/.test(answer);
}

/** 数正文字数：代码块不算「长」，否则贴一段 100 行示例就会触发「总结」 */
function proseLength(answer: string): number {
	return answer
		.replace(/```[\s\S]*?```/g, "")
		.replace(/~~~[\s\S]*?~~~/g, "")
		.trim().length;
}

function hasHedge(answer: string): boolean {
	return HEDGE_WORDS.some((w) => answer.includes(w));
}

/**
 * 从问题里抽一个能贴进建议的关键词。
 *
 * 做法比看起来土：去标点 → 按空白和「的/和/与/及」切词 → 剥掉套话和词尾语气词
 * → 丢掉纯虚词 → 打分挑一个。打分看三件事，依次比较：
 * 1. 这个词在回答里也出现过（多半就是这一轮真正在聊的东西）；
 * 2. 带拉丁字母或数字（技术问题里主题通常是 Redis / Svelte 这类词）；
 * 3. 更长、更靠前。
 *
 * 抽不出来就返回空串，调用方自然少一条建议 —— 宁可少一条，也不拼出「关于『』…」。
 */
export function extractTopic(question: string, answer = ""): string {
	if (!question) return "";
	const tokens = question
		.replace(/```[\s\S]*?```/g, " ")
		.replace(/https?:\/\/\S+/g, " ")
		.replace(/[的与和及]/gu, " ")
		.replace(MID_NOISE, " ")
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.split(" ")
		.map((raw) => raw.trim().replace(LEAD_NOISE, "").replace(TAIL_NOISE, ""))
		.filter(
			(t) =>
				Array.from(t).length >= 2 &&
				!STOP_WORDS.has(t.toLowerCase()) &&
				!VAGUE_WORDS.has(t),
		);
	if (!tokens.length) return "";

	const lowerAnswer = answer.toLowerCase();
	let best = "";
	let bestScore = -1;
	for (const token of tokens) {
		const score =
			(lowerAnswer.includes(token.toLowerCase()) ? 2 : 0) +
			(/[a-z0-9]/i.test(token) ? 1 : 0);
		const len = Array.from(token).length;
		const bestLen = Array.from(best).length;
		if (score > bestScore || (score === bestScore && len > bestLen)) {
			best = token;
			bestScore = score;
		}
	}
	return Array.from(best).slice(0, TOPIC_MAX_CHARS).join("");
}

/**
 * 规则表，按优先级从上往下。返回候选句（可能重复、可能超过 3 条），
 * 去重 / 截断 / 补位交给 `buildFollowups`。
 *
 * 顺序即优先级：最能「接着说下去」的先上 —— 代码、来源、工具，然后才是
 * 篇幅和语气这类弱信号。
 */
function candidatesFor(input: FollowupInput): string[] {
	const out: string[] = [];

	// 1. 贴问题的关键词：保证每轮至少有一条不是纯模板（措辞必须中性，
	//    闲聊和技术问题都得读得通）
	const rawTopic = extractTopic(input.question, input.answer);
	// 拉丁字母 / 数字开头的主题（Redis、Svelte、CAP）本身就是个名词，陈述句里也带；
	// 纯中文长句则要求问题本身有提问意图，否则就是「再多讲讲『今天天气不错』」
	const topic =
		INTENT_RE.test(input.question) || /[a-z0-9]/i.test(rawTopic)
			? rawTopic
			: "";
	if (topic) out.push(`再多讲讲「${topic}」`);

	// 2. 有代码 → 让用户接着往下抠
	if (input.hasCode || hasCodeBlock(input.answer)) {
		out.push("这段代码有哪些边界情况没处理？");
		out.push("解释一下这段代码是怎么跑起来的");
	}

	// 3. 联网查过 → 追来源与边界
	const tools = input.toolNames ?? [];
	if (tools.includes("web_search")) {
		out.push("还有别的来源怎么说？");
		out.push("这个结论什么时候会不成立？");
	}
	if (input.hasSources) out.push("这些来源之间有没有说法不一致的地方？");

	// 4. 翻过站内文章 → 把文章本身要过来
	if (tools.includes("search")) out.push("把站内相关文章列出来");

	// 5. 电台类工具 → 顺着口味再找
	if (tools.includes("radio_tracks") || tools.includes("radio_play"))
		out.push("再按这个口味找几首");

	// 6. 篇幅：长了就该收敛
	if (proseLength(input.answer) > LONG_ANSWER_CHARS)
		out.push("用三句话总结一下");

	// 7. 语气：模型自己打太极的地方最值得追
	if (hasHedge(input.answer)) out.push("能查到更权威的说法吗？");

	return out;
}

function unique(list: readonly string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of list) {
		const text = item.trim();
		if (!text || seen.has(text)) continue;
		seen.add(text);
		out.push(text);
	}
	return out;
}

/**
 * 出建议：最多 3 条、不重复、`used` 里的句子一条都不出现。
 *
 * 兜底句**总是**接在规则结果后面（而不是「不够 2 条才补」）：
 * 闲聊这类规则一条都不命中的轮次，靠它们凑够 2–3 条；同时因为它们数量比 3 多，
 * 一条会话里连着闲聊几轮，前几句用过之后还能接着给新的。
 *
 * 「不重复」优先于「至少给两条」：候选全被用过时返回空数组，让界面干脆不显示
 * chip —— 再推一遍用户刚点过的句子，比没有建议更烦。
 */
export function buildFollowups(input: FollowupInput): string[] {
	const candidates = unique([...candidatesFor(input), ...FALLBACKS]);
	const used = new Set(
		(input.used ?? []).map((t) => t.trim()).filter((t) => !!t),
	);
	return candidates.filter((t) => !used.has(t)).slice(0, MAX_FOLLOWUPS);
}

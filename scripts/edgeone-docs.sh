#!/usr/bin/env bash
# 刷新 reference/edgeone-makers 下的 EdgeOne Makers 中文文档镜像。
#
# 站点为 Next.js 文档站，每篇文档都有同路径的 .md 版本：
#   https://pages.edgeone.ai/zh/document/<slug>     网页
#   https://pages.edgeone.ai/zh/document/<slug>.md  纯 Markdown（含标题/URL 元信息）
# 文档清单来自 sitemap-0.xml（/zh/document/ 下全部条目），层级结构来自 llms.txt。
#
# 用法：脚本自己建临时目录，不依赖仓库里的其它文件。
#   bash scripts/edgeone-docs.sh [输出目录]
set -euo pipefail

DEST="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/reference/edgeone-makers}"
BASE="https://pages.edgeone.ai"
SITEMAP="$BASE/sitemap-0.xml"
LLMS="$BASE/llms.txt"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/docs"

echo "==> 抓取 sitemap 与 llms.txt"
curl -fsSL --max-time 30 "$SITEMAP" -o "$TMP/sitemap.xml"
curl -fsSL --max-time 30 "$LLMS" -o "$TMP/llms.txt"

grep -oE "$BASE/zh/document/[a-z0-9-]+" "$TMP/sitemap.xml" | sort -u > "$TMP/urls.txt"
echo "==> 文档数：$(wc -l < "$TMP/urls.txt")"

echo "==> 下载 Markdown"
while read -r url; do
  slug="${url##*/}"
  out="$TMP/docs/$slug.md"
  for attempt in 1 2 3; do
    if code=$(curl -sSL --max-time 45 -o "$out" -w '%{http_code}' "$url.md") && [ "$code" = "200" ] \
       && head -c 1 "$out" | grep -q '#'; then
      break
    fi
    [ "$attempt" = 3 ] && { echo "FAILED: $slug ($code)"; rm -f "$out"; }
  done
done < "$TMP/urls.txt"

echo "==> 生成 INDEX.md（重写指向英文原文的链接为本地 docs/）"
python3 -I - "$TMP/llms.txt" "$TMP/INDEX.md" "$TMP/docs" <<'PY'
import os, re, sys

src, dst, docdir = sys.argv[1], sys.argv[2], sys.argv[3]

def zh_title(slug, fallback):
    """用本地文档的 H1 当链接文本，llms.txt 里只有英文标题。"""
    try:
        with open(os.path.join(docdir, slug + ".md"), encoding="utf-8") as f:
            for line in f:
                if line.startswith("# "):
                    return line[2:].strip()
                if line.strip() and not line.startswith(">"):
                    break
    except OSError:
        pass
    return fallback

SECTION_ZH = {
    "Pages": "文档",
    "Billing": "购买指南",
    "Package": "套餐",
    "Billing Rules": "计费规则",
    "Overdue Payments and Refunds": "欠费与退款",
    "Quick Start": "快速开始",
    "Framework Guide": "框架指南",
    "Frontends": "前端",
    "Full-stack": "全栈",
    "Space Guide": "空间指南",
    "Project Guide": "项目指南",
    "Deployment Guide": "部署指南",
    "Domain Management": "域名管理",
    "HTTPS Configuration": "配置 HTTPS 证书",
    "Observability": "可观测性",
    "Makers for Platforms": "Makers for Platforms",
    "Template Example": "模板示例",
    "Functions": "Functions",
    "Cloud Functions": "Cloud Functions",
    "Agents": "Agents",
    "Sandbox Tool": "沙箱工具",
    "Models": "Models",
    "Models and Vendors": "模型与厂商",
    "Using Vendor Keys": "使用厂商密钥",
    "Storage": "存储",
    "AI-Native Development": "AI 原生开发",
    "Copilot": "Copilot",
    "Makers SDK": "Makers SDK",
    "Examples": "示例",
    "Projects": "项目",
    "Integration Guide": "集成指南",
    "AI": "AI",
    "Database": "数据库",
    "Ecommerce": "电商",
    "Payment": "支付",
    "CMS": "CMS",
    "Authentication": "身份验证",
    "IM": "IM",
    "Best Practices": "最佳实践",
    "Migration Guides": "迁移指南",
}

lines = open(src, encoding="utf-8").read().split("\n")
start = lines.index("---") + 1

out = [
    "# EdgeOne Makers 文档导航（中文）",
    "",
    "镜像自 <https://pages.edgeone.ai/zh/document/>，纯 Markdown。",
    "文件在 `docs/<slug>.md`，每篇顶部带 title/URL 元信息。",
    "重新抓取：`bash scripts/edgeone-docs.sh`。",
    "",
]
for line in lines[start:]:
    s = line.rstrip()
    if not s.strip():
        out.append(s)
        continue
    m = re.match(
        r"^(\s*)[-*]\s+\[(.*?)\]\(https://pages\.edgeone\.ai/document/([a-z0-9-]+)\)\s*$",
        s,
    )
    if m:
        indent, title, slug = m.groups()
        out.append(f"{indent}- [{zh_title(slug, title)}](docs/{slug}.md)")
        continue
    h = re.match(r"^(\s*)(#{2,6})\s+(.*)$", s)
    if h:
        indent, hashes, title = h.groups()
        out.append(f"{indent}{hashes} {SECTION_ZH.get(title, title)}")
    else:
        out.append(s)

open(dst, "w", encoding="utf-8").write(re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip() + "\n")
PY

echo "==> 写入 $DEST"
rm -rf "$DEST/docs"
mkdir -p "$DEST"
cp -r "$TMP/docs" "$TMP/INDEX.md" "$TMP/llms.txt" "$DEST/"

echo "==> 完成：$(ls "$DEST/docs" | wc -l) 篇"

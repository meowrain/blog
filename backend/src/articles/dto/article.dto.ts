import { ArticleFrontmatter } from '../../common/frontmatter.service';
import { IndexedArticle } from '../../common/content-index.service';

export interface ArticleDto {
  path: string;
  frontmatter: ArticleFrontmatter;
  content: string;
}

export interface ArticleListItemDto {
  path: string;
  title: string;
  category: string | string[];
  tags: string[];
  draft: boolean;
  published: string;
  updated?: string;
  description: string;
  image: string;
  thumb: string;
  lang: string;
  pinned: boolean;
  series: string;
  seriesOrder?: number;
  seriesTotal?: number;
}

export interface PaginatedArticlesDto {
  data: ArticleListItemDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

/** Project an indexed article onto the list shape (no body is ever read). */
export function toArticleListItem(item: IndexedArticle): ArticleListItemDto {
  const { frontmatter } = item;
  return {
    path: item.relativePath,
    title: frontmatter.title,
    category: frontmatter.category,
    tags: frontmatter.tags,
    draft: frontmatter.draft,
    published: frontmatter.published,
    updated: frontmatter.updated,
    description: frontmatter.description,
    image: frontmatter.image,
    thumb: frontmatter.thumb,
    lang: frontmatter.lang,
    pinned: frontmatter.pinned,
    series: frontmatter.series,
    seriesOrder: frontmatter.seriesOrder,
    seriesTotal: frontmatter.seriesTotal,
  };
}

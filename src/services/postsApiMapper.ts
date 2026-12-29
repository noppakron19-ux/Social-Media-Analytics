import type { CategoryApiDto, PostApiDto } from '../types/api';
import type { PostsCategoryOption, Post, PostType } from '../types/analytics';
import { CATEGORY_TAXONOMY } from '../config/categoryTaxonomy';

const POST_TYPES = new Set<PostType>(['text', 'photo', 'video', 'reels', 'link', 'shared', 'unknown']);
const DEFAULT_CATEGORY_COLOR = '#64748B';

/** Uses the PostgreSQL UUID for filtering and the existing taxonomy only for presentation. */
export function mapCategoryApiToPostsOption(category: CategoryApiDto): PostsCategoryOption {
  const presentation = CATEGORY_TAXONOMY.find((item) => item.categoryName === category.name);
  return {
    id: presentation?.id ?? category.id,
    categoryId: category.id,
    categoryName: category.name,
    description: presentation?.description ?? '',
    color: presentation?.color ?? DEFAULT_CATEGORY_COLOR,
  };
}

/** Converts nullable API fields into the existing UI model without changing the source DTO. */
export function mapPostApiToPost(post: PostApiDto): Post {
  const postType: PostType = POST_TYPES.has(post.postType as PostType)
    ? post.postType as PostType
    : 'unknown';

  return {
    id: post.id,
    postId: post.postId,
    pageId: post.pageId,
    pageName: post.pageName,
    message: post.message ?? '',
    postType,
    // Backend derives this as 0/1 from media_url presence, not attachment count.
    mediaCount: post.mediaCount,
    imageUrl: post.imageUrl ?? undefined,
    permalinkUrl: post.permalinkUrl ?? '',
    createdTime: post.createdTime,
    likeCount: post.likeCount,
    shareCount: post.shareCount,
    commentCount: post.commentCount,
    categoryId: post.categoryId ?? '',
    category: post.category ?? '—',
    aiSummary: post.aiSummary ?? '',
    keywords: post.keywords,
    analyzed: post.analysisStatus === 'completed',
    analysisStatus: post.analysisStatus,
    updatedAt: post.updatedAt,
  };
}

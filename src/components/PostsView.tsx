import { useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Film,
  FileText,
  HelpCircle,
  Image as ImageIcon,
  Link2,
  MessageSquare,
  RefreshCw,
  Search,
  Share2,
  Sparkles,
  ThumbsUp,
  Video,
  X,
} from 'lucide-react';
import type {
  FacebookPage,
  Post,
  PostsCategoryOption,
  PostType,
} from '../types/analytics';
import type { PostsQueryParams } from '../types/api';
import {
  AI_ANALYSIS_STATUS_META,
  deduplicatePostsByPostId,
  formatNumber,
  formatThaiDate,
  POST_TYPE_META,
  POST_TYPE_ORDER,
} from '../services/postAnalyzer';

interface PostsViewProps {
  posts: Post[];
  pages: FacebookPage[];
  categories: PostsCategoryOption[];
  isCategoriesLoading: boolean;
  categoriesError: string | null;
  onRetryCategories: () => void;
  isPostsLoading: boolean;
  postsError: string | null;
  isUsingLiveApi: boolean;
  pageNumber: number;
  hasMorePosts: boolean;
  canGoPrevious: boolean;
  onNextPage: () => void;
  onPreviousPage: () => void;
  onRetryPosts: () => void;
  onFiltersChange: (filters: PostsQueryParams) => void;
  initialPostTypeFilter?: PostType | 'all';
}

type SortOrder = 'newest' | 'oldest' | 'likes' | 'shares' | 'comments';

const PAGE_SIZE = 50;

function PostThumbnail({ post }: { post: Post }) {
  const [imgError, setImgError] = useState(false);

  if (post.imageUrl && !imgError) {
    return (
      <div className="relative h-14 w-20 rounded-lg overflow-hidden border border-slate-200 bg-slate-100 shrink-0">
        <img
          src={post.imageUrl}
          alt={`ภาพประกอบโพสต์ ${post.postId}`}
          referrerPolicy="no-referrer"
          onError={() => setImgError(true)}
          className="h-full w-full object-cover"
        />
        {post.mediaCount > 1 && (
          <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-slate-900/75 text-white text-[10px] font-mono tabular-nums">
            +{post.mediaCount - 1}
          </span>
        )}
      </div>
    );
  }

  const iconMap: Record<PostType, typeof FileText> = {
    text: FileText,
    photo: ImageIcon,
    video: Video,
    reels: Film,
    link: Link2,
    shared: Share2,
    unknown: HelpCircle,
  };
  const Icon = iconMap[post.postType];

  return (
    <div className="h-14 w-20 rounded-lg border border-slate-200 bg-slate-50 flex flex-col items-center justify-center text-slate-400 shrink-0">
      <Icon className="h-4.5 w-4.5" />
      <span className="text-[10px] mt-1 font-medium text-slate-500">
        {POST_TYPE_META[post.postType].thaiLabel}
      </span>
    </div>
  );
}

export default function PostsView({
  posts,
  pages,
  categories,
  isCategoriesLoading,
  categoriesError,
  onRetryCategories,
  isPostsLoading,
  postsError,
  isUsingLiveApi,
  pageNumber,
  hasMorePosts,
  canGoPrevious,
  onNextPage,
  onPreviousPage,
  onRetryPosts,
  onFiltersChange,
  initialPostTypeFilter = 'all',
}: PostsViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategoryId, setSelectedCategoryId] = useState('all');
  const [selectedPostType, setSelectedPostType] = useState<PostType | 'all'>(
    initialPostTypeFilter
  );
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [isFilterPending, setIsFilterPending] = useState(false);
  const [sortOrder, setSortOrder] = useState<SortOrder>('newest');
  const [activePost, setActivePost] = useState<Post | null>(null);

  const pageNameMap = useMemo(
    () => new Map(pages.map((p) => [p.pageId, p.pageName])),
    [pages]
  );

  const { uniquePosts } = useMemo(
    () => deduplicatePostsByPostId(posts),
    [posts]
  );

  useEffect(() => {
    setIsFilterPending(true);
    const filters: PostsQueryParams = {
      ...(searchQuery.trim() ? { search: searchQuery.trim() } : {}),
      ...(selectedCategoryId !== 'all' ? { categoryId: selectedCategoryId } : {}),
      ...(selectedPostType !== 'all' ? { postType: selectedPostType } : {}),
      ...(startDate ? { startDate } : {}),
      ...(endDate ? { endDate } : {}),
    };
    const delay = searchQuery.trim() ? 300 : 0;
    const timeout = window.setTimeout(() => {
      setIsFilterPending(false);
      onFiltersChange(filters);
    }, delay);
    return () => window.clearTimeout(timeout);
  }, [searchQuery, selectedCategoryId, selectedPostType, startDate, endDate, onFiltersChange]);

  const filteredPosts = useMemo(() => {
    const list = [...uniquePosts];

    list.sort((a, b) => {
      if (sortOrder === 'newest') {
        return b.createdTime.localeCompare(a.createdTime);
      }
      if (sortOrder === 'oldest') {
        return a.createdTime.localeCompare(b.createdTime);
      }
      if (sortOrder === 'likes') {
        return (b.likeCount ?? -1) - (a.likeCount ?? -1);
      }
      if (sortOrder === 'shares') {
        return (b.shareCount ?? -1) - (a.shareCount ?? -1);
      }
      return (b.commentCount ?? -1) - (a.commentCount ?? -1);
    });

    return list;
  }, [uniquePosts, sortOrder]);

  const paginatedPosts = filteredPosts;

  return (
    <div className="space-y-5">
      {(isPostsLoading || isFilterPending) && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800"
        >
          <RefreshCw className="h-4 w-4 animate-spin shrink-0" />
          {isFilterPending && !isPostsLoading
            ? 'กำลังใช้ตัวกรองกับ PostgreSQL API...'
            : 'กำลังโหลด Posts จาก PostgreSQL API (สูงสุด 50 รายการ)...'}
        </div>
      )}
      {!isPostsLoading && postsError && (
        <div
          role="alert"
          className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
            <div>
              <p className="font-semibold">
                ไม่สามารถโหลด Posts จาก Backend API ได้ จึงยังไม่แสดงข้อมูลโพสต์
              </p>
              <p className="mt-1 break-words text-xs text-amber-800">{postsError}</p>
            </div>
            <button
              type="button"
              onClick={onRetryPosts}
              disabled={isPostsLoading || isFilterPending}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              ลองโหลด Posts อีกครั้ง
            </button>
          </div>
        </div>
      )}
      {!isPostsLoading && !isFilterPending && !postsError && isUsingLiveApi && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
              โหลด Posts จาก PostgreSQL API แล้ว {posts.length} รายการ (จำกัดไม่เกิน 50 รายการ)
        </div>
      )}

      {/* Search & Filters Bar */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 shadow-2xs space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-3">
          {/* Search input */}
          <div className="xl:col-span-5 relative">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ค้นหาข้อความโพสต์ คำสำคัญ หรือ Post ID..."
              aria-label="ค้นหาข้อความโพสต์"
              className="w-full h-10 pl-9 pr-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            />
          </div>

          {/* Category Filter */}
          <div className="xl:col-span-3">
            <select
              value={selectedCategoryId}
              onChange={(e) => setSelectedCategoryId(e.target.value)}
              aria-label="กรองตามหมวดหมู่"
              className="w-full h-10 px-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            >
              <option value="all">ทุกหมวดหมู่</option>
              {categories.map((cat) => (
                <option key={cat.categoryId} value={cat.categoryId}>
                  {cat.categoryName}
                </option>
              ))}
            </select>
            {isCategoriesLoading && <p className="mt-1 text-[11px] text-slate-500">กำลังโหลดหมวดหมู่...</p>}
            {!isCategoriesLoading && categoriesError && (
              <div role="alert" className="mt-1 flex items-center justify-between gap-2 text-[11px] text-amber-800">
                <span>โหลดหมวดหมู่ไม่สำเร็จ: {categoriesError}</span>
                <button type="button" onClick={onRetryCategories} className="shrink-0 font-medium text-blue-700 hover:underline">ลองอีกครั้ง</button>
              </div>
            )}
          </div>

          {/* Post Type Filter */}
          <div className="xl:col-span-3">
            <select
              value={selectedPostType}
              onChange={(e) => setSelectedPostType(e.target.value as PostType | 'all')}
              aria-label="กรองตามประเภทโพสต์"
              className="w-full h-10 px-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            >
              <option value="all">ทุกประเภทโพสต์</option>
              {POST_TYPE_ORDER.map((type) => (
                <option key={type} value={type}>
                  {POST_TYPE_META[type].label}
                </option>
              ))}
            </select>
          </div>

          {/* Sort */}
          <div className="xl:col-span-1">
            <select
              value={sortOrder}
              onChange={(e) =>
                setSortOrder(e.target.value as SortOrder)
              }
              aria-label="เรียงลำดับโพสต์"
              className="w-full h-10 px-2.5 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            >
              <option value="newest">ล่าสุด</option>
              <option value="oldest">เก่าสุด</option>
              <option value="likes">Like สูง</option>
              <option value="shares">Share สูง</option>
              <option value="comments">Comment สูง</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end pt-1">
          <div className="lg:col-span-3">
            <label
              htmlFor="posts-start-date"
              className="block text-xs font-medium text-slate-600 mb-1"
            >
              ตั้งแต่วันที่
            </label>
            <input
              id="posts-start-date"
              type="date"
              value={startDate}
              max={endDate || undefined}
              onChange={(e) =>
                setStartDate(e.target.value)
              }
              className="w-full h-9 px-3 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 tabular-nums focus:outline-none focus:border-blue-600"
            />
          </div>
          <div className="lg:col-span-3">
            <label
              htmlFor="posts-end-date"
              className="block text-xs font-medium text-slate-600 mb-1"
            >
              ถึงวันที่
            </label>
            <input
              id="posts-end-date"
              type="date"
              value={endDate}
              min={startDate || undefined}
              onChange={(e) =>
                setEndDate(e.target.value)
              }
              className="w-full h-9 px-3 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 tabular-nums focus:outline-none focus:border-blue-600"
            />
          </div>

          <div className="lg:col-span-6 flex flex-wrap items-center justify-end gap-2">
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 pt-1 border-t border-slate-100">
          <div className="tabular-nums">
            {isPostsLoading || isFilterPending ? (
              'กำลังโหลดข้อมูล Posts...'
            ) : postsError ? (
              'ยังไม่สามารถระบุจำนวน Posts จาก Backend API ได้'
            ) : (
              <>
                แสดง <strong className="text-slate-900">{filteredPosts.length}</strong>{' '}
                จาก {uniquePosts.length} รายการในหน้าปัจจุบัน · ค้นหาและตัวกรองทำงานผ่าน API
                {' '}· เรียงลำดับเฉพาะหน้าปัจจุบัน
              </>
            )}
          </div>
          {(searchQuery ||
            selectedCategoryId !== 'all' ||
            selectedPostType !== 'all' ||
            startDate ||
            endDate) && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSelectedCategoryId('all');
                setSelectedPostType('all');
                setStartDate('');
                setEndDate('');
              }}
              className="text-blue-600 hover:text-blue-700 font-medium"
            >
              ล้างตัวกรองทั้งหมด
            </button>
          )}
        </div>
      </section>

      {/* Posts Table */}
      <section className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
        {isPostsLoading || isFilterPending ? (
          <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
            <RefreshCw className="h-6 w-6 animate-spin text-blue-600" />
            <p className="text-sm font-medium text-slate-700">
              {isFilterPending ? 'กำลังใช้ตัวกรอง...' : 'กำลังโหลดรายการโพสต์...'}
            </p>
          </div>
        ) : postsError ? (
          <div className="py-16 px-6 text-center space-y-2">
            <p className="text-base font-medium text-slate-800">
              ยังแสดงรายการไม่ได้จนกว่าจะโหลดข้อมูลจาก Backend API สำเร็จ
            </p>
            <p className="text-sm text-slate-500">ใช้ปุ่มลองโหลดอีกครั้งด้านบนเพื่อส่งคำขอ Posts ใหม่</p>
          </div>
        ) : paginatedPosts.length === 0 ? (
          <div className="py-16 px-6 text-center space-y-2">
            <p className="text-base font-medium text-slate-800">
              {isUsingLiveApi && posts.length === 0
                ? 'ไม่พบ Posts ใน PostgreSQL สำหรับเงื่อนไขนี้'
                : 'ไม่พบโพสต์ที่ตรงกับเงื่อนไขการค้นหา'}
            </p>
            <p className="text-sm text-slate-500">
              {isUsingLiveApi && posts.length === 0
                ? 'API โหลดสำเร็จแล้ว แต่ไม่มีโพสต์ที่ตรงกับตัวกรองปัจจุบัน'
                : 'ลองเปลี่ยนคำค้นหา หรือล้างตัวกรองที่เลือก'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-600">
                  <th className="py-3 pl-5 pr-3 whitespace-nowrap">สื่อประกอบ</th>
                  <th className="py-3 px-3 whitespace-nowrap">เพจ / เนื้อหาโพสต์</th>
                  <th className="py-3 px-3 whitespace-nowrap">หมวดหมู่</th>
                  <th className="py-3 px-3 whitespace-nowrap">วันที่และเวลา</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Like</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Share</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Comment</th>
                  <th className="py-3 pl-3 pr-5 text-right whitespace-nowrap">จัดการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {paginatedPosts.map((post) => (
                  <tr
                    key={post.id}
                    onClick={() => setActivePost(post)}
                    className="hover:bg-slate-50/80 transition-colors cursor-pointer align-top"
                  >
                    <td className="py-3.5 pl-5 pr-3">
                      <PostThumbnail post={post} />
                    </td>
                    <td className="py-3.5 px-3 max-w-md">
                      <div className="text-xs font-semibold text-blue-700">
                        {pageNameMap.get(post.pageId) ?? post.pageId}
                      </div>
                      <p className="mt-1 text-sm text-slate-900 line-clamp-2 leading-relaxed">
                        {post.message}
                      </p>
                      <div className="mt-1.5 text-xs text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span>{POST_TYPE_META[post.postType].label}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-[11px] text-slate-400">
                          ID: {post.postId}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className={AI_ANALYSIS_STATUS_META[post.analysisStatus].textClass}>
                          {AI_ANALYSIS_STATUS_META[post.analysisStatus].label}
                        </span>
                      </div>
                    </td>
                    <td className="py-3.5 px-3 whitespace-nowrap text-xs text-slate-700 font-medium">
                      {post.category}
                    </td>
                    <td className="py-3.5 px-3 whitespace-nowrap text-xs text-slate-600 tabular-nums">
                      {formatThaiDate(post.createdTime, true)}
                    </td>
                    <td className="py-3.5 px-3 text-right tabular-nums text-slate-800 font-medium whitespace-nowrap">
                      {formatNumber(post.likeCount)}
                    </td>
                    <td className="py-3.5 px-3 text-right tabular-nums text-slate-800 font-medium whitespace-nowrap">
                      {formatNumber(post.shareCount)}
                    </td>
                    <td className="py-3.5 px-3 text-right tabular-nums text-slate-800 font-medium whitespace-nowrap">
                      {formatNumber(post.commentCount)}
                    </td>
                    <td
                      className="py-3.5 pl-3 pr-5 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setActivePost(post)}
                          className="px-2.5 py-1.5 rounded-md border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors"
                        >
                          รายละเอียด
                        </button>
                        {post.permalinkUrl ? (
                          <a
                            href={post.permalinkUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs font-medium text-blue-600 hover:bg-blue-50 transition-colors"
                            title="เปิดดูโพสต์ต้นฉบับบน Facebook"
                          >
                            ต้นฉบับ
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        ) : (
                          <span className="text-xs text-slate-400">ไม่มีลิงก์ต้นฉบับ</span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination Footer */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-3.5 border-t border-slate-200 bg-slate-50/40 text-xs text-slate-600">
          <div className="tabular-nums">
            {isPostsLoading || isFilterPending
              ? 'กำลังโหลดรายการโพสต์...'
              : postsError
                ? 'จำนวนหน้าไม่พร้อมใช้งาน เนื่องจากโหลด Backend API ไม่สำเร็จ'
                : `หน้า ${pageNumber} · ${filteredPosts.length} รายการในหน้าปัจจุบัน · Cursor Pagination / Limit ${PAGE_SIZE}`}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={isPostsLoading || isFilterPending || Boolean(postsError) || !canGoPrevious}
              onClick={onPreviousPage}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              ก่อนหน้า
            </button>
            <button
              type="button"
              disabled={isPostsLoading || isFilterPending || Boolean(postsError) || !hasMorePosts}
              onClick={onNextPage}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              ถัดไป
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </section>

      {/* Post Detail Drawer / Modal */}
      {activePost && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setActivePost(null)}
            aria-hidden="true"
          />
          <div className="relative z-10 w-full max-w-xl bg-white h-full overflow-y-auto shadow-xl border-l border-slate-200 flex flex-col">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 sticky top-0 bg-white z-10">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  รายละเอียดโพสต์และการวิเคราะห์
                </h3>
                <p className="text-xs font-mono text-slate-500 mt-0.5">
                  Post ID: {activePost.postId}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActivePost(null)}
                className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                aria-label="ปิดหน้าต่าง"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-6 space-y-6 flex-1">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                <span className="font-semibold text-blue-700 text-sm">
                  {pageNameMap.get(activePost.pageId) ?? activePost.pageId}
                </span>
                <span className="font-mono text-[11px] text-slate-500">
                  Page ID: {activePost.pageId}
                </span>
                <span className="tabular-nums">
                  {formatThaiDate(activePost.createdTime, true)}
                </span>
              </div>

              {activePost.imageUrl && (
                <div className="rounded-xl overflow-hidden border border-slate-200 bg-slate-100">
                  <img
                    src={activePost.imageUrl}
                    alt="ภาพประกอบโพสต์"
                    referrerPolicy="no-referrer"
                    className="w-full max-h-72 object-cover"
                  />
                </div>
              )}

              <div>
                <h4 className="text-xs font-medium text-slate-500 mb-1.5">
                  ข้อความโพสต์ต้นฉบับ
                </h4>
                <p className="text-sm text-slate-900 leading-relaxed whitespace-pre-line">
                  {activePost.message}
                </p>
              </div>

              {/* Post Type & Deduplication Proof */}
              <div className="grid grid-cols-2 gap-4 py-4 border-y border-slate-200 text-sm">
                <div>
                  <span className="block text-xs text-slate-500">ประเภทโพสต์</span>
                  <span className="font-medium text-slate-900">
                    {POST_TYPE_META[activePost.postType].label} (
                    {POST_TYPE_META[activePost.postType].thaiLabel})
                  </span>
                </div>
                <div>
                  <span className="block text-xs text-slate-500">การนับจำนวน</span>
                  <span className="font-medium text-slate-900 tabular-nums">
                    {activePost.mediaCount > 0
                      ? 'มี URL สื่อประกอบ (API ไม่ได้ระบุจำนวนไฟล์แนบจริง)'
                      : 'ไม่มี URL สื่อประกอบ'}
                  </span>
                </div>
              </div>

              {/* Engagement Metrics */}
              <div className="grid grid-cols-3 gap-3">
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="flex items-center gap-1.5 text-xs text-slate-500">
                    <ThumbsUp className="h-3.5 w-3.5" />
                    ถูกใจ (Like)
                  </div>
                  <div className="mt-1 text-lg font-semibold text-slate-900 tabular-nums">
                    {formatNumber(activePost.likeCount)}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="flex items-center gap-1.5 text-xs text-slate-500">
                    <Share2 className="h-3.5 w-3.5" />
                    แชร์ (Share)
                  </div>
                  <div className="mt-1 text-lg font-semibold text-slate-900 tabular-nums">
                    {formatNumber(activePost.shareCount)}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="flex items-center gap-1.5 text-xs text-slate-500">
                    <MessageSquare className="h-3.5 w-3.5" />
                    ความคิดเห็น
                  </div>
                  <div className="mt-1 text-lg font-semibold text-slate-900 tabular-nums">
                    {formatNumber(activePost.commentCount)}
                  </div>
                </div>
              </div>

              {/* AI Summary & Keywords */}
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                    <Sparkles className="h-4 w-4 text-blue-600" />
                    ผลวิเคราะห์หมวดหมู่และสรุปเนื้อหา
                  </div>
                </div>

                <div className="text-sm space-y-1.5">
                  <div>
                    <span className="text-slate-500">สถานะ AI: </span>
                    <span className={`font-medium ${AI_ANALYSIS_STATUS_META[activePost.analysisStatus].textClass}`}>
                      {AI_ANALYSIS_STATUS_META[activePost.analysisStatus].label}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">หมวดหมู่: </span>
                    <span className="font-semibold text-slate-900">
                      {activePost.category}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">สรุปเนื้อหา: </span>
                    <span className="text-slate-800">{activePost.aiSummary}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">คำสำคัญ: </span>
                    <span className="text-slate-800">
                      {activePost.keywords.join(', ') || '-'}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
              {activePost.permalinkUrl ? (
                <a
                  href={activePost.permalinkUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 transition-colors"
                >
                  เปิดดูโพสต์ต้นฉบับบน Facebook
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              ) : <span className="text-xs text-slate-500">ไม่มีลิงก์ต้นฉบับ</span>}
              <button
                type="button"
                onClick={() => setActivePost(null)}
                className="px-4 py-2 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                ปิดหน้าต่าง
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

import { useMemo, useState } from 'react';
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
import {
  Category,
  CategoryName,
  FacebookPage,
  Post,
  PostType,
} from '../types/analytics';
import {
  AI_ANALYSIS_STATUS_META,
  analyzeThaiPostContent,
  CATEGORY_NAME_TO_ID,
  deduplicatePostsByPostId,
  formatNumber,
  formatThaiDate,
  getPendingPostsForAnalysis,
  POST_TYPE_META,
  POST_TYPE_ORDER,
} from '../services/postAnalyzer';

interface PostsViewProps {
  posts: Post[];
  pages: FacebookPage[];
  categories: Category[];
  isPostsLoading: boolean;
  postsError: string | null;
  isUsingLiveFirestore: boolean;
  isMockPreview: boolean;
  onRetryPosts: () => void;
  initialPostTypeFilter?: PostType | 'all';
  onUpdatePostAnalysis: (
    postId: string,
    updates: Pick<
      Post,
      'category' | 'categoryId' | 'aiSummary' | 'keywords' | 'analyzed' | 'analysisStatus' | 'updatedAt'
    >
  ) => void;
  onAnalyzePendingPosts: () => number;
}

type SortOrder = 'newest' | 'oldest' | 'likes' | 'shares' | 'comments';

const PAGE_SIZE = 20;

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
  isPostsLoading,
  postsError,
  isUsingLiveFirestore,
  isMockPreview,
  onRetryPosts,
  initialPostTypeFilter = 'all',
  onUpdatePostAnalysis,
  onAnalyzePendingPosts,
}: PostsViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedPageId, setSelectedPageId] = useState<string>('all');
  const [selectedCategory, setSelectedCategory] = useState<CategoryName | 'all'>(
    'all'
  );
  const [selectedPostType, setSelectedPostType] = useState<PostType | 'all'>(
    initialPostTypeFilter
  );
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [sortOrder, setSortOrder] = useState<SortOrder>('newest');
  const [currentPage, setCurrentPage] = useState(1);
  const [activePost, setActivePost] = useState<Post | null>(null);
  const [batchAiNotice, setBatchAiNotice] = useState<string | null>(null);

  const pageNameMap = useMemo(
    () => new Map(pages.map((p) => [p.pageId, p.pageName])),
    [pages]
  );

  const { uniquePosts, duplicateCount } = useMemo(
    () => deduplicatePostsByPostId(posts),
    [posts]
  );

  const pendingPostsCount = useMemo(
    () => getPendingPostsForAnalysis(uniquePosts).length,
    [uniquePosts]
  );

  const filteredPosts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    const list = uniquePosts.filter((post) => {
      const postDate = post.createdTime.slice(0, 10);
      if (startDate && postDate < startDate) {
        return false;
      }
      if (endDate && postDate > endDate) {
        return false;
      }
      if (selectedPageId !== 'all' && post.pageId !== selectedPageId) {
        return false;
      }
      if (selectedCategory !== 'all' && post.category !== selectedCategory) {
        return false;
      }
      if (selectedPostType !== 'all' && post.postType !== selectedPostType) {
        return false;
      }
      if (q) {
        const hay = [
          post.message,
          post.aiSummary,
          post.postId,
          pageNameMap.get(post.pageId) ?? '',
          ...post.keywords,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (sortOrder === 'newest') {
        return b.createdTime.localeCompare(a.createdTime);
      }
      if (sortOrder === 'oldest') {
        return a.createdTime.localeCompare(b.createdTime);
      }
      if (sortOrder === 'likes') {
        return b.likeCount - a.likeCount;
      }
      if (sortOrder === 'shares') {
        return b.shareCount - a.shareCount;
      }
      return b.commentCount - a.commentCount;
    });

    return list;
  }, [
    uniquePosts,
    searchQuery,
    selectedPageId,
    selectedCategory,
    selectedPostType,
    startDate,
    endDate,
    sortOrder,
    pageNameMap,
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredPosts.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedPosts = filteredPosts.slice(
    (safePage - 1) * PAGE_SIZE,
    safePage * PAGE_SIZE
  );
  const currentCursorId =
    paginatedPosts.length > 0
      ? paginatedPosts[paginatedPosts.length - 1].postId
      : null;

  const handleFilterChange = (fn: () => void) => {
    fn();
    setCurrentPage(1);
  };

  const handleRerunAi = (post: Post) => {
    const res = analyzeThaiPostContent(post.message);
    const nowIso = new Date().toISOString();
    const updates = {
      category: res.category,
      categoryId: CATEGORY_NAME_TO_ID[res.category] ?? 'cat-10',
      aiSummary: res.summary,
      keywords: res.keywords,
      analyzed: true,
      analysisStatus: 'completed' as const,
      updatedAt: nowIso,
    };
    onUpdatePostAnalysis(post.id, updates);
    setActivePost({
      ...post,
      ...updates,
    });
  };

  const handleRunPendingBatch = () => {
    const processed = onAnalyzePendingPosts();
    setBatchAiNotice(
      processed > 0
        ? `วิเคราะห์โพสต์ใหม่/ค้างตรวจสำเร็จ ${processed} โพสต์ (ข้ามโพสต์ที่วิเคราะห์แล้วเพื่อประหยัดทรัพยากร)`
        : 'ไม่มีโพสต์สถานะ pending หรือ failed ที่ต้องวิเคราะห์เพิ่ม'
    );
  };

  return (
    <div className="space-y-5">
      {isPostsLoading && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800"
        >
          <RefreshCw className="h-4 w-4 animate-spin shrink-0" />
          กำลังโหลด Posts จาก Firestore (สูงสุด 50 รายการ)...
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
                ไม่สามารถโหลด Posts จาก Firestore ได้ จึงยังไม่แสดงข้อมูลโพสต์
              </p>
              <p className="mt-1 break-words text-xs text-amber-800">{postsError}</p>
            </div>
            <button
              type="button"
              onClick={onRetryPosts}
              disabled={isPostsLoading}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              ลองโหลด Posts อีกครั้ง
            </button>
          </div>
        </div>
      )}
      {!isPostsLoading && !postsError && isUsingLiveFirestore && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          โหลด Posts จาก Firestore แล้ว {posts.length} รายการ (จำกัดไม่เกิน 50 รายการ)
        </div>
      )}
      {!isPostsLoading && !postsError && isMockPreview && (
        <div
          role="status"
          className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          <p className="font-semibold">Mock Preview · ข้อมูลตัวอย่าง ไม่ใช่ข้อมูลจาก Firestore</p>
          <p className="mt-1 text-xs text-amber-800">
            แสดง {uniquePosts.length} โพสต์ตัวอย่าง เพื่อดูหน้าตาและเครื่องมือของหน้า Posts
          </p>
        </div>
      )}

      {/* Search & Filters Bar */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 shadow-2xs space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-3">
          {/* Search input */}
          <div className="xl:col-span-4 relative">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) =>
                handleFilterChange(() => setSearchQuery(e.target.value))
              }
              placeholder="ค้นหาข้อความโพสต์ คำสำคัญ หรือ Post ID..."
              aria-label="ค้นหาข้อความโพสต์"
              className="w-full h-10 pl-9 pr-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            />
          </div>

          {/* Page Filter */}
          <div className="xl:col-span-3">
            <select
              value={selectedPageId}
              onChange={(e) =>
                handleFilterChange(() => setSelectedPageId(e.target.value))
              }
              aria-label="กรองตาม Facebook Page"
              className="w-full h-10 px-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            >
              <option value="all">ทุก Facebook Page</option>
              {pages.map((p) => (
                <option key={p.id} value={p.pageId}>
                  {p.pageName}
                </option>
              ))}
            </select>
          </div>

          {/* Category Filter */}
          <div className="xl:col-span-2">
            <select
              value={selectedCategory}
              onChange={(e) =>
                handleFilterChange(() =>
                  setSelectedCategory(e.target.value as CategoryName | 'all')
                )
              }
              aria-label="กรองตามหมวดหมู่"
              className="w-full h-10 px-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            >
              <option value="all">ทุกหมวดหมู่</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.categoryName}>
                  {cat.categoryName}
                </option>
              ))}
            </select>
          </div>

          {/* Post Type Filter */}
          <div className="xl:col-span-2">
            <select
              value={selectedPostType}
              onChange={(e) =>
                handleFilterChange(() =>
                  setSelectedPostType(e.target.value as PostType | 'all')
                )
              }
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
                handleFilterChange(() => setSortOrder(e.target.value as SortOrder))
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
                handleFilterChange(() => setStartDate(e.target.value))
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
                handleFilterChange(() => setEndDate(e.target.value))
              }
              className="w-full h-9 px-3 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 tabular-nums focus:outline-none focus:border-blue-600"
            />
          </div>

          <div className="lg:col-span-6 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={handleRunPendingBatch}
              disabled={isPostsLoading || pendingPostsCount === 0}
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-blue-200 bg-blue-50 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5" />
              วิเคราะห์เฉพาะโพสต์ที่ค้าง ({pendingPostsCount})
            </button>
          </div>
        </div>

        {batchAiNotice && (
          <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700">
            <span>{batchAiNotice}</span>
            <button
              type="button"
              onClick={() => setBatchAiNotice(null)}
              className="text-slate-500 hover:text-slate-900 font-medium"
            >
              ปิด
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 pt-1 border-t border-slate-100">
          <div className="tabular-nums">
            {isPostsLoading ? (
              'กำลังโหลดข้อมูล Posts...'
            ) : postsError ? (
              'ยังไม่สามารถระบุจำนวน Posts ใน Firestore ได้'
            ) : isMockPreview ? (
              <>
                Mock Preview: แสดง <strong className="text-slate-900">{filteredPosts.length}</strong>{' '}
                จาก {uniquePosts.length} โพสต์ตัวอย่าง (Limit {PAGE_SIZE} รายการ/หน้า)
              </>
            ) : (
              <>
                แสดงผล <strong className="text-slate-900">{filteredPosts.length}</strong>{' '}
                โพสต์ จากทั้งหมด {uniquePosts.length} โพสต์ (ตรวจ Post ID ซ้ำ: ข้าม{' '}
                {duplicateCount} · Limit {PAGE_SIZE} รายการ/หน้า)
              </>
            )}
          </div>
          {(searchQuery ||
            selectedPageId !== 'all' ||
            selectedCategory !== 'all' ||
            selectedPostType !== 'all' ||
            startDate ||
            endDate) && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSelectedPageId('all');
                setSelectedCategory('all');
                setSelectedPostType('all');
                setStartDate('');
                setEndDate('');
                setCurrentPage(1);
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
        {isPostsLoading ? (
          <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
            <RefreshCw className="h-6 w-6 animate-spin text-blue-600" />
            <p className="text-sm font-medium text-slate-700">กำลังโหลดรายการโพสต์...</p>
          </div>
        ) : postsError ? (
          <div className="py-16 px-6 text-center space-y-2">
            <p className="text-base font-medium text-slate-800">
              ยังแสดงรายการไม่ได้จนกว่าจะโหลดข้อมูล Firestore สำเร็จ
            </p>
            <p className="text-sm text-slate-500">ใช้ปุ่มลองโหลดอีกครั้งด้านบนเพื่อส่งคำขอ Posts ใหม่</p>
          </div>
        ) : paginatedPosts.length === 0 ? (
          <div className="py-16 px-6 text-center space-y-2">
            <p className="text-base font-medium text-slate-800">
              {isUsingLiveFirestore && posts.length === 0
                ? 'Firestore ยังไม่มี Posts ให้แสดง'
                : 'ไม่พบโพสต์ที่ตรงกับเงื่อนไขการค้นหา'}
            </p>
            <p className="text-sm text-slate-500">
              {isUsingLiveFirestore && posts.length === 0
                ? 'โหลดข้อมูลสำเร็จแล้ว แต่ไม่พบเอกสารใน Collection posts'
                : 'ลองเปลี่ยนคำค้นหา เลือกเพจอื่น หรือล้างตัวกรองประเภทโพสต์'}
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
                        {post.mediaCount > 1 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              {post.mediaCount} ไฟล์แนบ (นับ 1 โพสต์)
                            </span>
                          </>
                        )}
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
            {isPostsLoading
              ? 'กำลังโหลดรายการโพสต์...'
              : postsError
                ? 'จำนวนหน้าไม่พร้อมใช้งาน เนื่องจากโหลด Firestore ไม่สำเร็จ'
                : `${isMockPreview ? 'Mock Preview · ' : ''}หน้า ${safePage} จาก ${totalPages} (${filteredPosts.length} รายการ · Cursor Pagination / Limit ${PAGE_SIZE}${
                  currentCursorId ? ` · Cursor: ${currentCursorId.slice(-8)}` : ''
                })`}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={isPostsLoading || Boolean(postsError) || safePage <= 1}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              ก่อนหน้า
            </button>
            {Array.from({ length: totalPages }, (_, i) => i + 1).map((pageNum) => (
              <button
                key={pageNum}
                type="button"
                onClick={() => setCurrentPage(pageNum)}
                disabled={isPostsLoading || Boolean(postsError)}
                className={`h-8 min-w-8 px-2 rounded-md text-xs font-medium tabular-nums transition-colors ${
                  pageNum === safePage
                    ? 'bg-blue-600 text-white'
                    : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {pageNum}
              </button>
            ))}
            <button
              type="button"
              disabled={isPostsLoading || Boolean(postsError) || safePage >= totalPages}
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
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
                    นับเป็น 1 โพสต์ ({activePost.mediaCount} ไฟล์แนบ)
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
                  <button
                    type="button"
                    onClick={() => handleRerunAi(activePost)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700"
                  >
                    <RefreshCw className="h-3 w-3" />
                    วิเคราะห์ใหม่
                  </button>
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
              <a
                href={activePost.permalinkUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 transition-colors"
              >
                เปิดดูโพสต์ต้นฉบับบน Facebook
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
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

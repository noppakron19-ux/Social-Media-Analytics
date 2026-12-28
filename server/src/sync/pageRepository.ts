const PAGE_ID_PATTERN = /^\d+$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface ResolvedFacebookPage {
  id: string;
  externalPageId: string;
}

export interface PageRepositoryClient {
  query<Row = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: Row[]; rowCount: number | null }>;
}

export type PageResolutionErrorCode = 'INVALID_EXTERNAL_PAGE_ID' | 'PAGE_NOT_FOUND' | 'PAGE_INACTIVE' | 'INVALID_PAGE_RECORD';

export class PageResolutionError extends Error {
  readonly code: PageResolutionErrorCode;

  constructor(code: PageResolutionErrorCode) {
    super(code);
    this.code = code;
    this.name = 'PageResolutionError';
  }
}

/** Resolves one supplied external Page ID using a read-only parameterized query. */
export async function resolveFacebookPage(
  externalPageId: string,
  client?: PageRepositoryClient
): Promise<ResolvedFacebookPage> {
  if (!PAGE_ID_PATTERN.test(externalPageId)) {
    throw new PageResolutionError('INVALID_EXTERNAL_PAGE_ID');
  }

  const database = client ?? (await import('../db/pool.js')).pool;
  const result = await database.query<{
    id: string;
    external_page_id: string;
    is_active: boolean;
  }>(
    `SELECT id, external_page_id, is_active
     FROM public.facebook_pages
     WHERE external_page_id = $1
     LIMIT 1;`,
    [externalPageId]
  );

  const page = result.rows[0];
  if (!page) throw new PageResolutionError('PAGE_NOT_FOUND');
  if (!page.is_active) throw new PageResolutionError('PAGE_INACTIVE');
  if (!UUID_PATTERN.test(page.id) || page.external_page_id !== externalPageId) {
    throw new PageResolutionError('INVALID_PAGE_RECORD');
  }

  return { id: page.id, externalPageId: page.external_page_id };
}

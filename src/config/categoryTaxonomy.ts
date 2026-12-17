import { Category, CategoryName } from '../types/analytics';

/** Static application taxonomy; this is configuration, not user or Firestore data. */
export const CATEGORY_NAME_TO_ID: Record<CategoryName, string> = {
  ข่าวประชาสัมพันธ์: 'cat-1',
  กิจกรรมและโครงการ: 'cat-2',
  การประชุม: 'cat-3',
  การก่อสร้างและโครงสร้างพื้นฐาน: 'cat-4',
  การช่วยเหลือประชาชน: 'cat-5',
  ข่าวสารราชการ: 'cat-6',
  ประกาศแจ้งเตือน: 'cat-7',
  การศึกษา: 'cat-8',
  สาธารณสุข: 'cat-9',
  'อื่น ๆ': 'cat-10',
};

export const CATEGORY_TAXONOMY: Category[] = Object.entries(CATEGORY_NAME_TO_ID).map(
  ([categoryName, categoryId]) => ({
    id: categoryId,
    categoryId,
    categoryName: categoryName as CategoryName,
    description: '',
    color: '#64748B',
  })
);

export const CATEGORY_ID_TO_NAME = new Map<string, CategoryName>(
  Object.entries(CATEGORY_NAME_TO_ID).map(([name, id]) => [id, name as CategoryName])
);

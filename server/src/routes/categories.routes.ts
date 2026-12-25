import { Router } from 'express';
import { pool } from '../db/pool.js';

type CategoryRow = {
  id: string;
  name: string;
  is_active: boolean;
};

export const categoriesRouter = Router();

categoriesRouter.get('/', async (_req, res) => {
  try {
    const result = await pool.query<CategoryRow>(
      `SELECT id, name, is_active
       FROM public.categories
       WHERE is_active = true
       ORDER BY name ASC;`
    );

    res.status(200).json({
      success: true,
      data: result.rows.map(({ id, name, is_active }) => ({
        id,
        name,
        isActive: is_active,
      })),
    });
  } catch {
    // Keep database driver errors, schema details, and credentials private.
    res.status(503).json({
      success: false,
      error: {
        code: 'DATABASE_UNAVAILABLE',
        message: 'Categories are temporarily unavailable.',
      },
    });
  }
});

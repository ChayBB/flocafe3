import { Router, Request, Response } from 'express';
import { getDatabase } from '../db';
import { requirePermission } from '../services/authorization';
import {
  deleteMenuTranslation,
  isMenuEntity,
  listMenuTranslations,
  menuLanguageSettings,
  menuLocales,
  saveMenuLocales,
  saveMenuTranslation,
  type MenuEntity,
} from '../services/menu-translations';
import { canonicalMenuLocale } from '../../shared/menu-translations';

const router = Router();

function fail(res: Response, error: unknown) {
  res.locals.postHogError = error;
  console.error('[API] Menu translations failed:', error);
  res.status(500).json({ error: 'Internal server error' });
}

/** A route's entity and a locale the store has chosen as one of its menu languages. */
function target(req: Request, res: Response): { entity: MenuEntity; locale: string } | null {
  const { entity, locale: rawLocale } = req.params;
  const locale = canonicalMenuLocale(rawLocale);
  if (!isMenuEntity(entity)) {
    res.status(404).json({ error: 'Unknown menu item type' });
    return null;
  }
  if (!locale || !menuLocales().includes(locale)) {
    res.status(400).json({ error: 'Add this language to the menu languages first' });
    return null;
  }
  return { entity, locale };
}

router.get('/settings', requirePermission('catalog.view'), (_req: Request, res: Response) => {
  try {
    res.json(menuLanguageSettings());
  } catch (error) {
    fail(res, error);
  }
});

router.put('/settings', requirePermission('catalog.manage'), (req: Request, res: Response) => {
  try {
    const result = saveMenuLocales(req.body?.locales);
    if (!result.ok) return res.status(400).json({ error: result.error });
    res.json(menuLanguageSettings());
  } catch (error) {
    fail(res, error);
  }
});

router.get('/', requirePermission('catalog.view'), (req: Request, res: Response) => {
  try {
    const locale = canonicalMenuLocale(req.query.locale);
    if (!locale) return res.status(400).json({ error: 'A language is required' });
    res.json({
      ...menuLanguageSettings(),
      locale,
      entities: listMenuTranslations(getDatabase(), locale),
    });
  } catch (error) {
    fail(res, error);
  }
});

router.put(
  '/:entity/:id/:locale',
  requirePermission('catalog.manage'),
  (req: Request, res: Response) => {
    try {
      const found = target(req, res);
      if (!found) return;
      const result = saveMenuTranslation(
        getDatabase(),
        found.entity,
        String(req.params.id),
        found.locale,
        req.body ?? {},
      );
      if (!result.ok) return res.status(result.status).json({ error: result.error });
      res.json({ ok: true });
    } catch (error) {
      fail(res, error);
    }
  },
);

router.delete(
  '/:entity/:id/:locale',
  requirePermission('catalog.manage'),
  (req: Request, res: Response) => {
    try {
      const { entity, locale: rawLocale } = req.params;
      const locale = canonicalMenuLocale(rawLocale);
      if (!isMenuEntity(entity) || !locale) return res.status(404).json({ error: 'Not found' });
      deleteMenuTranslation(getDatabase(), entity, String(req.params.id), locale);
      res.json({ ok: true });
    } catch (error) {
      fail(res, error);
    }
  },
);

export const menuTranslationRoutes = router;

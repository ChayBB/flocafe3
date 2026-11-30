import { CsvImportError, parseCSV } from '../lib/menu-csv-parser';
import {
  decodeQuoteV1Field,
  FLO_CSV_ENCODING_COLUMN,
  FLO_CSV_ENCODING_QUOTE_V1,
  toQuoteV1CsvRow,
  withUtf8Bom,
} from '../lib/csv';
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

router.get(
  ['/export', '/template'],
  requirePermission('catalog.view'),
  (req: Request, res: Response) => {
    try {
      const locale = canonicalMenuLocale(req.query.locale);
      if (!locale || !menuLocales().includes(locale)) {
        return res.status(400).json({ error: 'Choose a configured menu language' });
      }
      const blank = req.path === '/template';
      const entities = listMenuTranslations(getDatabase(), locale);
      const baseLocale = menuLanguageSettings().base_locale;
      const lines = [
        'entity,id,parent_id,base_locale,locale,source_name,source_description,source_variant_group_name,name,description,variant_group_name,status,needs_review,' +
          FLO_CSV_ENCODING_COLUMN,
      ];
      for (const [entity, rows] of Object.entries(entities))
        for (const row of rows) {
          lines.push(
            toQuoteV1CsvRow([
              entity,
              row.id,
              row.parent_id,
              baseLocale,
              locale,
              row.source.name,
              row.source.description,
              row.source.variant_group_name,
              blank ? null : row.translation?.name,
              blank ? null : row.translation?.description,
              blank ? null : row.translation?.variant_group_name,
              blank ? 'draft' : row.translation?.status,
              !blank && row.translation?.stale ? 'true' : 'false',
              FLO_CSV_ENCODING_QUOTE_V1,
            ]),
          );
        }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="menu-translations-${locale}-${blank ? 'template' : 'export'}.csv"`,
      );
      res.send(withUtf8Bom(lines.join('\n')));
    } catch (error) {
      fail(res, error);
    }
  },
);

router.post('/import', requirePermission('catalog.manage'), (req: Request, res: Response) => {
  try {
    const locale = canonicalMenuLocale(req.query.locale);
    if (!locale || !menuLocales().includes(locale))
      return res.status(400).json({ error: 'Choose a configured menu language' });
    const parsed = parseCSV(req.body?.csv);
    const headers = (parsed[0] ?? []).map((header) => header.trim().toLowerCase());
    if (
      new Set(headers).size !== headers.length ||
      !['entity', 'id', 'locale', 'name'].every((key) => headers.includes(key))
    ) {
      return res
        .status(400)
        .json({ error: 'CSV requires unique entity, id, locale and name columns' });
    }
    const db = getDatabase();
    const sources = listMenuTranslations(db, locale);
    const errors: string[] = [];
    let created = 0;
    let skipped = 0;
    const seen = new Set<string>();
    db.transaction(() => {
      for (const [index, cells] of parsed.slice(1).entries()) {
        const row = Object.fromEntries(headers.map((header, i) => [header, cells[i] ?? '']));
        const reject = (message: string) => {
          skipped++;
          errors.push(`Row ${index + 2}: ${message}`);
        };
        if (cells.length > headers.length) {
          reject('Too many columns');
          continue;
        }
        const encoding = row[FLO_CSV_ENCODING_COLUMN];
        if (encoding && encoding !== FLO_CSV_ENCODING_QUOTE_V1) {
          reject('Unsupported CSV encoding');
          continue;
        }
        if (encoding)
          for (const field of Object.keys(row)) row[field] = decodeQuoteV1Field(row[field]);
        if (!row.name.trim()) {
          skipped++;
          continue;
        }
        if (!isMenuEntity(row.entity) || canonicalMenuLocale(row.locale) !== locale) {
          reject('Invalid entity or language');
          continue;
        }
        const source = sources[row.entity].find((entry) => entry.id === row.id);
        if (!source) {
          reject('Menu item not found');
          continue;
        }
        if (row.source_name && row.source_name !== source.source.name) {
          reject('Original menu name has changed');
          continue;
        }
        if (row.status && row.status !== 'published' && row.status !== 'draft') {
          reject('Status must be draft or published');
          continue;
        }
        const key = JSON.stringify([row.entity, row.id]);
        if (seen.has(key)) {
          reject('Duplicate menu item');
          continue;
        }
        seen.add(key);
        const result = saveMenuTranslation(db, row.entity, row.id, locale, row);
        if (!result.ok) {
          reject(result.error);
          continue;
        }
        created++;
      }
    })();
    res.json({ created, skipped, errors });
  } catch (error) {
    if (error instanceof CsvImportError) return res.status(400).json({ error: error.message });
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

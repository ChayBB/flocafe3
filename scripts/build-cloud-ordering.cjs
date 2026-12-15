const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const zlib = require('node:zlib');

const root = path.resolve(__dirname, '..');
const frontend = path.join(root, 'frontend');
const fromFrontend = createRequire(path.join(frontend, 'package.json'));
const out = process.env.FLO_CLOUD_OUTPUT_DIR
  ? path.resolve(process.env.FLO_CLOUD_OUTPUT_DIR)
  : path.join(root, 'dist', 'cloud-ordering');
const site = path.join(root, 'flocafe-ordering');
// The POS's own copy for the local QR gateway: no shop data is baked in, the gateway serves it live.
const offline = process.argv.includes('--offline');

function configuredStaffUrl() {
  const address = process.env.FLO_CLOUD_STAFF_URL?.trim();
  if (!address) return undefined;
  const url = new URL(address);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/server-standalone/'
  ) {
    throw new Error('FLO_CLOUD_STAFF_URL must be a Server App URL ending in /server-standalone/');
  }
  return url.href;
}

function exportPresentation() {
  const dbPath = process.env.FLO_E2E_DB_PATH
    ? path.resolve(process.env.FLO_E2E_DB_PATH)
    : path.join(root, 'flo.db');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const settingsValue = (key) =>
      db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
    const baseLocale = settingsValue('menu_base_locale') || settingsValue('language') || 'th';
    const published = (table, key, fields = ['name']) => {
      const map = new Map();
      const exists = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(table);
      if (!exists) return map;
      for (const row of db
        .prepare(
          `SELECT ${key} AS ref, locale, ${fields.join(', ')} FROM ${table} WHERE status = 'published'`,
        )
        .all()) {
        const text = Object.fromEntries(fields.map((field) => [field, row[field]]));
        map.set(row.ref, { ...map.get(row.ref), [row.locale]: text });
      }
      return map;
    };
    const categoryText = published('category_translations', 'category_id', ['name', 'description']);
    const productText = published('product_translations', 'product_id', [
      'name',
      'description',
      'variant_group_name',
    ]);
    const variantText = published('product_variant_translations', 'variant_id');
    const groupText = published('modifier_group_translations', 'addon_group_id', [
      'name',
      'description',
    ]);
    const addonText = published('modifier_option_translations', 'addon_id');
    const categories = db
      .prepare(`
      SELECT id, name, slug, description, parent_id, sort_order, color, icon
      FROM categories WHERE is_active = 1 AND deleted_at IS NULL ORDER BY sort_order, name
    `)
      .all()
      .map((row) => ({ ...row, is_active: true, translations: categoryText.get(row.id) }));
    const variants = db.prepare(`
      SELECT id, name, sort_order AS sortOrder FROM product_variants
      WHERE product_id = ? AND is_active = 1 ORDER BY sort_order, name, id
    `);
    const products = db
      .prepare(`
      SELECT id, name, description, variant_group_name, category_id AS categoryId, image_url, tags FROM products
      WHERE is_active = 1 AND deleted_at IS NULL ORDER BY sort_order, name
    `)
      .all()
      .map(({ image_url, tags, ...product }) => {
        const match = /^data:image\/(webp|png|jpeg|gif);base64,([A-Za-z0-9+/=]+)$/.exec(
          image_url ?? '',
        );
        let image;
        if (match) {
          const bytes = Buffer.from(match[2], 'base64');
          const hash = createHash('sha256').update(bytes).digest('hex');
          image = `menu-images/${hash}.${match[1]}`;
          fs.writeFileSync(path.join(out, image), bytes);
        }
        return {
          ...product,
          image,
          tags: tags ? JSON.parse(tags) : [],
          translations: productText.get(product.id),
          variants: variants
            .all(product.id)
            .map((variant) => ({ ...variant, translations: variantText.get(variant.id) })),
          addonGroups: db
            .prepare(`SELECT id, name FROM addon_groups WHERE is_active = 1 AND id IN (
            SELECT addon_group_id FROM addon_group_product WHERE product_id = ?
            UNION SELECT addon_group_id FROM category_addon_groups WHERE category_id = ?
          )`)
            .all(product.id, product.categoryId)
            .map((group) => ({
              name: group.name,
              translations: groupText.get(group.id),
              options: db
                .prepare('SELECT id FROM addons WHERE addon_group_id = ? AND is_active = 1')
                .all(group.id)
                .map((addon) => ({ id: addon.id, translations: addonText.get(addon.id) })),
            })),
        };
      });
    // The store's logo and cover, as the POS header shows them.
    const branding = {};
    const hasSettings = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'")
      .get();
    for (const [kind, key] of [
      ['logo', 'store_logo'],
      ['cover', 'store_cover'],
    ]) {
      const value = hasSettings
        ? db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value
        : undefined;
      const match = /^data:image\/(webp|png|jpeg|gif);base64,([A-Za-z0-9+/=]+)$/.exec(value ?? '');
      if (!match) continue;
      const bytes = Buffer.from(match[2], 'base64');
      const file = `branding/${createHash('sha256').update(bytes).digest('hex')}.${match[1]}`;
      fs.writeFileSync(path.join(out, file), bytes);
      branding[kind] = file;
    }
    fs.writeFileSync(path.join(out, 'branding.json'), JSON.stringify(branding));
    const popular = db
      .prepare(`
      SELECT i.product_id FROM order_items i JOIN orders o ON o.id = i.order_id
      JOIN products p ON p.id = i.product_id
      WHERE o.created_at >= datetime('now', '-30 days') AND o.status != 'cancelled'
        AND i.status NOT IN ('cancelled', 'voided', 'void_adjustment', 'refunded')
        AND p.is_active = 1 AND p.deleted_at IS NULL
      GROUP BY i.product_id ORDER BY SUM(i.quantity) DESC, i.product_id LIMIT 10
    `)
      .all()
      .map((row) => row.product_id);
    fs.writeFileSync(
      path.join(out, 'menu-presentation.json'),
      JSON.stringify({
        baseLocale,
        categories,
        products,
        popular,
        staffUrl: configuredStaffUrl(),
      }),
    );
    return {
      products: products.length,
      images: products.filter((product) => product.image).length,
      branding: Object.keys(branding),
    };
  } finally {
    db.close();
  }
}

function precompress(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      precompress(file);
      continue;
    }
    if (!/\.(?:js|css|html|json|ttf)$/.test(entry.name)) continue;
    const bytes = fs.readFileSync(file);
    fs.writeFileSync(
      `${file}.br`,
      zlib.brotliCompressSync(bytes, {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
          [zlib.constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
        },
      }),
    );
    fs.writeFileSync(`${file}.gz`, zlib.gzipSync(bytes, { level: 9 }));
  }
}

const GUEST_FONTS = [
  ['SukhumvitSet-Text.ttf', 400],
  ['SukhumvitSet-Medium.ttf', 500],
  ['SukhumvitSet-SemiBold.ttf', 600],
  ['SukhumvitSet-Bold.ttf', 700],
];

/** Ships Sukhumvit Set next to styles.css and makes it the guest page's face (font-src 'self'). */
function guestFontCss(css) {
  const fonts = path.join(frontend, 'public', 'fonts', 'sukhumvit-set');
  fs.mkdirSync(path.join(out, 'fonts'), { recursive: true });
  const faces = GUEST_FONTS.map(([file, weight]) => {
    fs.copyFileSync(path.join(fonts, file), path.join(out, 'fonts', file));
    return `@font-face{font-family:"Sukhumvit Set Guest";src:url("fonts/${file}") format("truetype");font-weight:${weight};font-style:normal;font-display:swap}`;
  }).join('\n');
  const relinked = css.replaceAll('../../public/fonts/sukhumvit-set/', 'fonts/');
  return `${relinked}\n${faces}\n:root{--font-sans:"Sukhumvit Set Guest","Tahoma",system-ui,sans-serif}\n`;
}

async function main() {
  fs.mkdirSync(path.join(out, 'menu-images'), { recursive: true });
  fs.mkdirSync(path.join(out, 'branding'), { recursive: true });
  fs.copyFileSync(
    path.join(frontend, 'public', 'images', 'server-app-cover-1920x1080.jpg'),
    path.join(out, 'server-app-cover.jpg'),
  );
  const entry = path.join(frontend, 'src', 'cloud-ordering.tsx');
  const bundle = spawnSync('bun', [path.join(__dirname, 'cloud-ordering-bundle.ts'), entry, out], {
    stdio: ['inherit', 'pipe', 'inherit'],
    cwd: frontend,
    encoding: 'utf8',
  });
  if (bundle.status !== 0) throw bundle.error ?? new Error('Browser build failed');
  const { sources, preload } = JSON.parse(bundle.stdout.trim().split('\n').pop());
  const cssPath = path.join(frontend, 'src', 'app', 'globals.css');
  const sourceRules = sources
    .map((file) => `@source "${path.relative(path.dirname(cssPath), file).replaceAll('\\', '/')}";`)
    .join('\n');
  // Scan only the guest bundle's files so the stylesheet omits utilities used by the rest of the POS.
  const cssInput = fs
    .readFileSync(cssPath, 'utf8')
    .replace(/^@import "tailwindcss";/m, `@import "tailwindcss" source(none);\n${sourceRules}`);
  const css = await fromFrontend('postcss')([
    fromFrontend('@tailwindcss/postcss')({ base: frontend, optimize: true }),
  ]).process(cssInput, { from: cssPath, to: path.join(out, 'styles.css') });
  fs.writeFileSync(path.join(out, 'styles.css'), offline ? guestFontCss(css.css) : css.css);
  const preloadLinks = preload
    .map((file) => `  <link rel="modulepreload" href="${file}">\n`)
    .join('');
  fs.writeFileSync(
    path.join(out, 'index.html'),
    fs
      .readFileSync(path.join(site, 'pos.html'), 'utf8')
      .replace(/^(\s*<script defer)/m, `${preloadLinks}$1`),
  );
  fs.copyFileSync(path.join(site, 'menu-loader.js'), path.join(out, 'menu-loader.js'));
  fs.copyFileSync(path.join(site, '_redirects'), path.join(out, '_redirects'));
  if (!offline) console.log(JSON.stringify(exportPresentation()));
  precompress(out);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

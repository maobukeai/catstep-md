import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

const PAGES_DIR = fileURLToPath(new URL('./src/pages', import.meta.url));

/**
 * Real `lastmod` per URL, taken from the last git commit that touched the
 * page's source file.
 *
 * Deliberately not `new Date()` — stamping every one of the ~90 URLs with the
 * build time is a uniform, obviously-synthetic freshness signal that crawlers
 * learn to ignore. If git history isn't available (shallow clone, no git in
 * the build image) we emit no lastmod at all rather than a fabricated one.
 */
let pageDates;

function sourceFileForUrl(url) {
  const pathname = new URL(url).pathname; // '/', '/blog/foo/'
  const slug = pathname.replace(/^\/|\/$/g, ''); // '', 'blog/foo'
  const base = slug === '' ? 'index' : slug;
  for (const candidate of [`${base}.astro`, `${base}/index.astro`]) {
    const abs = path.join(PAGES_DIR, candidate);
    if (existsSync(abs)) return abs;
  }
  return null;
}

function gitLastmod(url) {
  if (!pageDates) {
    pageDates = new Map();
    try {
      const history = execFileSync('git', [
        '-c', 'core.quotepath=false', 'log', '--relative', '--no-renames',
        '--format=date:%cI', '--name-only', '--', '.',
      ], { cwd: PAGES_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      let date;
      for (const line of history.split(/\r?\n/)) {
        if (line.startsWith('date:')) {
          date = new Date(line.slice(5));
        } else if (line.endsWith('.astro') && date && !pageDates.has(line)) {
          pageDates.set(line, date);
        }
      }
    } catch {
      // Source archives and build images without git have no commit dates.
    }
  }

  const file = sourceFileForUrl(url);
  return file && pageDates.get(path.relative(PAGES_DIR, file).split(path.sep).join('/'));
}

export default defineConfig({
  site: 'https://solomd.app',
  build: {
    inlineStylesheets: 'auto',
  },
  integrations: [
    sitemap({
      // /admin/ is a noindex stats dashboard. Listing a noindex page in the
      // sitemap is a contradictory signal and advertises the endpoint.
      filter: (page) => !new URL(page).pathname.startsWith('/admin'),
      i18n: {
        defaultLocale: 'en',
        locales: {
          en: 'en',
          zh: 'zh-CN',
          ja: 'ja',
          ko: 'ko',
          de: 'de',
          fr: 'fr',
          es: 'es',
          pt: 'pt',
          it: 'it',
          pl: 'pl',
          nl: 'nl',
          tr: 'tr',
          sv: 'sv',
          uk: 'uk',
        },
      },
      serialize: (item) => {
        const lastmod = gitLastmod(item.url);
        return lastmod ? { ...item, lastmod } : item;
      },
    }),
  ],
});

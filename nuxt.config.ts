// Nuxt 3 configuration for the static source site.
//
// The site is generated as fully static HTML (SSG): `nuxt generate` renders
// every route to an index.html file. Routes are read from the build-time
// snapshot the core generator writes to src/site/data/site-data.json; the
// cli populates `prerender.routes` from that file's `routes` list, covering
// the portal home plus every source-tree directory.
import fs from 'node:fs';
import path from 'node:path';

function readSiteData() {
  const file = path.resolve(import.meta.dirname, 'src/site/data/site-data.json');
  if (!fs.existsSync(file)) return { routes: ['/'], meta: { label: 'EwokOS', base: '' } };
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { routes: ['/'], meta: { label: 'EwokOS', base: '' } };
  }
}

const siteData = readSiteData();
const routes = Array.isArray(siteData.routes) && siteData.routes.length
  ? siteData.routes
  : ['/'];

export default defineNuxtConfig({
  compatibilityDate: '2025-12-01',
  ssr: true,
  devtools: { enabled: false },
  telemetry: false,
  srcDir: 'src/site/',
  css: ['~/assets/css/site.css'],
  app: {
    head: {
      htmlAttrs: { lang: 'en' },
    },
  },
  nitro: {
    preset: 'static',
    prerender: {
      // Route list from the core generator (home + every directory page).
      routes,
      crawlLinks: false,
      failOnError: false,
    },
  },
  hooks: {
    // Copy the snapshot next to the generated files so a static host can also
    // serve /site-data.json (used by `nuxt dev`); build-time pages embed it.
    'nitro:build:public-assets': (nitro) => {
      const src = path.resolve(import.meta.dirname, 'src/site/data/site-data.json');
      if (!fs.existsSync(src)) return;
      const dest = path.join(nitro.options.output.publicDir, 'site-data.json');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
    },
  },
});
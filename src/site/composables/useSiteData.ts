// Loads the build-time snapshot produced by the core generator. During
// `nuxt generate` the file is read from disk; the same data is published to
// /site-data.json so a `nuxt dev` run can fetch it.
import siteData from '../data/site-data.json';

export interface DirEntry {
  name: string;
  is_dir: boolean;
  size: number | null;
  mtime: number | null;
}

export interface PkgRow {
  name: string;
  version: string;
  component: string;
  channel: string;
  description: string;
  arches: string[];
  sizes: number[];
  shas: string[];
  size: number;
}

export interface SiteMeta {
  base: string;
  label: string;
  origin: string;
  version: string;
  channels: string[];
  components: string[];
  arches: string[];
}

export interface TreeData {
  prefix: string;
  dirs: Record<string, DirEntry[]>;
}

export interface SiteData {
  meta: SiteMeta;
  packages: PkgRow[];
  trees: Record<string, TreeData>;
  routes: string[];
}

export function useSiteData(): SiteData {
  return siteData as SiteData;
}

export function humanSize(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  let v = Number(n);
  if (!Number.isFinite(v) || v < 0) return '—';
  if (v < 1024) return `${Math.trunc(v)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  for (const unit of units) {
    v /= 1024;
    if (v < 1024 || unit === 'TB') {
      const s = v.toFixed(1).replace(/0+$/, '').replace(/\.$/, '');
      return `${s} ${unit}`;
    }
  }
  return '—';
}

export function formatListingTime(t: number | null | undefined): string {
  if (!t && t !== 0) return '';
  const d = new Date(t * 1000);
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ` +
    `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
}

export function humanDateTime(t: number | null | undefined): string {
  if (!t && t !== 0) return '';
  return new Date(t * 1000).toUTCString();
}
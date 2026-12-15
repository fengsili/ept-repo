<script setup lang="ts">
// Catch-all directory page. Every route comes from the core generator's tree
// walk and is pre-rendered by `nuxt generate`, so this renders one static
// index.html per directory. Data is read from the build-time snapshot.
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { useSiteData } from '../composables/useSiteData';
import Breadcrumbs from '../components/Breadcrumbs.vue';
import DirListing from '../components/DirListing.vue';

definePageMeta({ layout: 'dir' });

const { meta, trees } = useSiteData();
const route = useRoute();

const relpath = computed(() => {
  const p = route.path.replace(/^\/+|\/+$/g, '');
  return p;
});

const resolved = computed(() => {
  const rel = relpath.value;
  const firstSeg = rel.split('/')[0];
  for (const key of Object.keys(trees)) {
    const tree = trees[key];
    const prefix = tree.prefix; // "" for flat layout
    if (prefix && (rel === prefix || rel.startsWith(`${prefix}/`))) {
      const inner = rel === prefix ? '' : rel.slice(prefix.length + 1);
      return { tree, inner };
    }
    if (!prefix && key === 'root') return { tree, inner: rel };
    void firstSeg;
  }
  return { tree: null, inner: rel };
});

const entries = computed(() => {
  const r = resolved.value;
  if (!r.tree) return [];
  return r.tree.dirs[r.inner] ?? [];
});

const title = computed(() => `Index of /${relpath.value} · ${meta.label}`);
const countText = computed(() => {
  const n = entries.value.length;
  return `${n} entr${n === 1 ? 'y' : 'ies'} · click a name to open or download.`;
});

useHead(() => ({
  title: title.value,
  meta: [{ name: 'robots', content: 'noindex' }],
}));
</script>

<template>
  <div>
    <p class="dir-kicker">Package source</p>
    <h1>Index of <span class="mono">/{{ relpath }}</span></h1>
    <p class="sub">{{ countText }}</p>
    <Breadcrumbs :relpath="relpath" home-href="/" :source-href="`/${(relpath.split('/')[0])}`" />
    <DirListing :relpath="relpath" :entries="entries" />
  </div>
</template>
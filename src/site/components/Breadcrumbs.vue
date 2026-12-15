<script setup lang="ts">
// Breadcrumb trail from the site root down to the current directory. The
// first segment anchors to the source root (e.g. /eworkos); its parent link
// is the site home. Hrefs end with "/" so a server returning a directory
// index answers them directly.
import { computed } from 'vue';

const props = defineProps<{
  relpath: string;   // e.g. "eworkos/dists/stable"
  homeHref?: string; // "/"
  sourceHref?: string; // "/eworkos"
}>();

interface Crumb {
  label: string;
  href: string | null; // null = current (not linked)
  sep: boolean;
}

const crumbs = computed<Crumb[]>(() => {
  const parts = (props.relpath || '').split('/').filter(Boolean);
  const base = (props.sourceHref || '').replace(/\/+$/, '');
  const out: Crumb[] = [];
  let cum = '';
  parts.forEach((seg, i) => {
    let href;
    if (i === 0 && base) {
      cum = `${base}/`;
      href = cum;
    } else {
      cum = (cum.endsWith('/') ? cum : `${cum}/`) + seg + '/';
      href = cum;
    }
    const last = i === parts.length - 1;
    out.push({ label: seg, href: last ? null : href, sep: true });
  });
  return out;
});
</script>

<template>
  <p class="crumbs">
    <a :href="homeHref || '/'">&#8962;</a>
    <template v-for="(c, i) in crumbs" :key="i">
      <span class="sep">/</span>
      <a v-if="c.href" :href="c.href">{{ c.label }}</a>
      <span v-else>{{ c.label }}</span>
    </template>
  </p>
</template>
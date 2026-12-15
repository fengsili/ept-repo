<script setup lang="ts">
// Compact layout for source-tree directory pages: brand header, then the
// breadcrumb + listing in the page itself. Reuses the same palette.
import { useSiteData } from '../composables/useSiteData';
const { meta } = useSiteData();
</script>

<template>
  <div class="site-dir">
    <header class="site-header">
      <div class="wrap nav">
        <a class="brand" href="/">
          <svg class="mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
            <path d="M12 2.5 21 7v10l-9 4.5L3 17V7z" /><path d="M3 7l9 4.5L21 7" /><path d="M12 11.5v10" />
          </svg>
          <span>{{ meta.label }}</span>
        </a>
        <span class="dim mono" style="font-size:.9rem">package source</span>
      </div>
    </header>
    <main class="dir-main">
      <div class="wrap">
        <slot />
      </div>
    </main>
    <footer class="footer site-footer">
      <div class="wrap">{{ meta.label }} &mdash; signed package repository for EwokOS.</div>
    </footer>
  </div>
</template>
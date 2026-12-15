<script setup lang="ts">
import { useSiteData } from '../composables/useSiteData';
const { meta } = useSiteData();
</script>

<template>
  <div class="site-dir" style="min-height:100vh;display:flex;flex-direction:column">
    <header class="site-header">
      <div class="wrap nav" style="max-width:640px">
        <span class="brand">
          <svg class="mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
            <path d="M12 2.5 21 7v10l-9 4.5L3 17V7z" /><path d="M3 7l9 4.5L21 7" /><path d="M12 11.5v10" />
          </svg>
          <span>{{ meta.label }}</span>
        </span>
      </div>
    </header>
    <main class="err-main" style="flex:1">
      <div class="wrap" style="max-width:640px">
        <p class="err-kicker">Error 404</p>
        <h1>Page not found.</h1>
        <p class="lede">The path you requested does not exist on this package
          repository. Repository indexes live under <code>/dists/</code> and package
          files under <code>/pool/</code>.</p>
        <a class="back" href="/">&larr; Back to the package index</a>
      </div>
    </main>
    <footer class="footer site-footer" style="margin-top:0">
      <div class="wrap" style="max-width:640px">{{ meta.label }} — signed package repository for EwokOS.</div>
    </footer>
  </div>
</template>
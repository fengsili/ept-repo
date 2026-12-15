<script setup lang="ts">
import { useSiteData } from '../composables/useSiteData';
const { meta } = useSiteData();
</script>

<template>
  <div class="shell">
    <header class="site-header">
      <div class="wrap nav">
        <a class="brand" href="/">
          <svg class="mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
            <path d="M12 2.5 21 7v10l-9 4.5L3 17V7z" /><path d="M3 7l9 4.5L21 7" /><path d="M12 11.5v10" />
          </svg>
          <span>{{ meta.label }}</span>
        </a>
        <nav class="navlinks" aria-label="Sections">
          <a href="/#install">Install</a>
          <a href="/#packages">Packages</a>
          <a href="/#about">About</a>
        </nav>
      </div>
    </header>
    <main id="top">
      <slot />
    </main>
    <footer class="footer" id="about">
      <div class="wrap">
        <div class="foot-grid">
          <div>
            <h2>Signed index</h2>
            <p>Each channel publishes a signed <code>Release</code>
              (<code>InRelease</code> and <code>Release.gpg</code>). Verify the
              signature before trusting a downloaded package.</p>
            <p class="keylink"><a :href="`${meta.base}/repo.pub`">repo.pub</a> &mdash; OpenPGP public key</p>
          </div>
          <div>
            <h2>This repository</h2>
            <p><code>{{ meta.base }}</code></p>
            <p>Channels <span class="mono">{{ meta.channels.join(', ') }}</span></p>
            <p>Components <span class="mono">{{ meta.components.join(', ') }}</span></p>
            <p>Architectures <span class="mono">{{ meta.arches.join(', ') }}</span></p>
          </div>
          <div>
            <h2>About</h2>
            <p>{{ meta.label }} is an apt-like binary package archive for EwokOS, consumed by
              the <code>ept</code> client and installed with <code>epkg</code>.</p>
          </div>
        </div>
        <p class="fineprint">Statically generated index. No tracking, no analytics.</p>
      </div>
    </footer>
  </div>
</template>
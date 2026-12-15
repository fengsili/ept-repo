<script setup lang="ts">
import { computed } from 'vue';
import { useSiteData } from '../composables/useSiteData';
import PackageTable from '../components/PackageTable.vue';
import CopyButton from '../components/CopyButton.vue';

const { meta, packages } = useSiteData();

const facts = computed(() => {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  return [
    { n: plural(packages.length, 'package', 'packages') },
    { n: plural(meta.arches.length, 'architecture', 'architectures') },
    { n: plural(meta.channels.length, 'channel', 'channels') },
    { n: plural(meta.components.length, 'component', 'components') },
  ];
});

const count = computed(() => `${packages.length} ${packages.length === 1 ? 'package' : 'packages'}`);

useHead({
  title: `${meta.label} — package repository`,
  meta: [{ name: 'description', content: `${meta.label} — a signed package repository for EwokOS.` }],
});
</script>

<template>
  <div>
    <section class="hero wrap">
      <h1>Packages for EwokOS.</h1>
      <p class="lede">A signed, apt-like binary repository. Add this source to a
        device, sync the indexes, and install any package below by name.</p>
      <ul class="facts">
        <li v-for="(f, i) in facts" :key="i" :class="{ first: i === 0 }">
          <span class="num">{{ f.n.split(' ')[0] }}</span> {{ f.n.split(' ').slice(1).join(' ') }}
        </li>
      </ul>
    </section>

    <section id="install" class="wrap">
      <h2>Install</h2>
      <p class="section-sub">Two steps on a device with the <code>ept</code> client.</p>
      <div class="install">
        <div class="card">
          <div class="card-head">
            <span class="step" aria-hidden="true">1</span>
            <div>
              <h3>Add the repository</h3>
              <p class="card-sub">Write this line into <code>/etc/epkg/repo.conf</code></p>
            </div>
            <CopyButton :text="meta.base" aria-extra="repository URL" />
          </div>
          <pre class="code"><code>{{ meta.base }}</code></pre>
        </div>
        <div class="card">
          <div class="card-head">
            <span class="step" aria-hidden="true">2</span>
            <div>
              <h3>Update and install</h3>
              <p class="card-sub">Sync the signed indexes, then install by name</p>
            </div>
            <CopyButton :text="'ept update\nept install <name>'" label="Copy" />
          </div>
          <pre class="code"><code>ept update
ept install &lt;name&gt;</code></pre>
        </div>
      </div>
      <p class="hint">Replace <code>&lt;name&gt;</code> with any package below, for example <code>ept install lua</code>.</p>
    </section>

    <section id="packages" class="wrap">
      <div class="pkg-head">
        <h2>Packages</h2>
        <span class="count">{{ count }}</span>
      </div>
      <PackageTable :packages="packages" :arches="meta.arches" />
    </section>

    <noscript><p class="wrap hint">JavaScript is off &mdash; the full package list is
      shown below. Filtering and copy buttons are unavailable.</p></noscript>
  </div>
</template>
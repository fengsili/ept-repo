<script setup lang="ts">
// Rendered, searchable table of aggregated package rows: one row per
// (channel, component, name, version), with an arch badge, a size range and
// the synopsis plus extended description. Filtering/arch tabs are client-side
// progressive enhancement; the full list is in the HTML for no-JS readers.
import { computed, ref } from 'vue';
import { humanSize } from '../composables/useSiteData';
import type { PkgRow } from '../composables/useSiteData';

const props = defineProps<{
  packages: PkgRow[];
  arches: string[];
}>();

const query = ref('');
const arch = ref('');

function archLabel(arches: string[]): string {
  if (!arches.length) return 'all';
  if (arches.length === 1) return arches[0];
  if (arches.every((a) => a === 'all')) return 'all';
  if (arches.length === 2) return arches.join(' + ');
  return `${arches.length} arches`;
}

function rowArch(p: PkgRow): string {
  return p.arches.length === 1 && p.arches[0] === 'all' ? 'all' : p.arches.join(' ');
}

function rowSearch(p: PkgRow): string {
  return [p.name, p.version, p.component, p.channel, p.description, ...p.arches]
    .join(' ')
    .toLowerCase();
}

function sizeLabel(p: PkgRow): string {
  const sizes = [...new Set(p.sizes)].sort((a, b) => a - b);
  if (!sizes.length) return humanSize(p.size);
  if (sizes.length === 1) return humanSize(sizes[0]);
  return `${humanSize(sizes[0])}–${humanSize(sizes[sizes.length - 1])}`;
}

function descCells(desc: string) {
  const lines = (desc || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!lines.length) return { main: '', ext: '', empty: true };
  return { main: lines[0], ext: lines.slice(1).join(' '), empty: false };
}

const visible = computed(() => {
  const q = query.value.trim().toLowerCase();
  return props.packages.filter((p) => {
    const a = rowArch(p);
    const okA = !arch.value || a === 'all' || ` ${a} `.includes(` ${arch.value} `);
    const okQ = !q || rowSearch(p).includes(q);
    return okA && okQ;
  });
});

const shown = computed(() => `${visible.value.length} of ${props.packages.length}`);
</script>

<template>
  <div>
    <div class="toolbar js-only" role="group" aria-label="Filter packages">
      <div class="search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
        </svg>
        <label class="sr-only" for="filter">Filter packages</label>
        <input
          id="filter"
          v-model="query"
          class="filter"
          type="search"
          placeholder="Filter by name, description, component…"
          autocomplete="off"
          spellcheck="false"
        >
      </div>
      <div class="tabs" role="group" aria-label="Architecture">
        <button type="button" class="tab" :aria-pressed="arch === '' ? 'true' : 'false'" @click="arch = ''">All</button>
        <button
          v-for="a in arches"
          :key="a"
          type="button"
          class="tab"
          :aria-pressed="arch === a ? 'true' : 'false'"
          @click="arch = a"
        >{{ a }}</button>
      </div>
    </div>
    <div class="table-wrap">
      <table class="pkgs">
        <caption class="sr-only">Package list: name, version, architecture, component, channel, download size and description.</caption>
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Version</th>
            <th scope="col">Arch</th>
            <th scope="col">Component</th>
            <th scope="col">Channel</th>
            <th scope="col" style="text-align:right">Size</th>
            <th scope="col">Description</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="p in visible" :key="`${p.channel}|${p.component}|${p.name}|${p.version}`" class="pkg">
            <td class="c-name" data-label="Package"><span class="pname">{{ p.name }}</span></td>
            <td class="c-ver" data-label="Version"><span class="mono">{{ p.version }}</span></td>
            <td class="c-arch" data-label="Arch"><span class="badge">{{ archLabel(p.arches) }}</span></td>
            <td class="c-comp" data-label="Component">{{ p.component }}</td>
            <td class="c-channel" data-label="Channel">{{ p.channel }}</td>
            <td class="c-size" data-label="Size">
              <span class="mono num" :title="p.shas.length === 1 ? `sha256: ${p.shas[0]}` : (p.shas.length ? 'multiple artifacts' : '')">{{ sizeLabel(p) }}</span>
            </td>
            <td class="c-desc" data-label="Description">
              <template v-if="descCells(p.description).empty"><span class="dim">No description.</span></template>
              <template v-else>
                <span class="desc-main">{{ descCells(p.description).main }}</span>
                <span v-if="descCells(p.description).ext" class="desc-ext">{{ descCells(p.description).ext }}</span>
              </template>
            </td>
          </tr>
          <tr v-if="!visible.length"><td colspan="7" class="empty">No packages match your filter.</td></tr>
        </tbody>
      </table>
    </div>
    <span class="sr-only" aria-live="polite">{{ shown }}</span>
  </div>
</template>
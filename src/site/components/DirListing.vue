<script setup lang="ts">
// Apache/nginx-style directory index: direct children only, directories
// before files then by case-insensitive name, a synthetic "Parent directory"
// row except at a source root. Sizes are humanized; timestamps are UTC.
import { computed } from 'vue';
import { humanSize, formatListingTime } from '../composables/useSiteData';
import type { DirEntry } from '../composables/useSiteData';

const props = defineProps<{
  relpath: string;
  entries: DirEntry[];
}>();

const sorted = computed(() =>
  props.entries
    .filter((e) => e.name !== 'index.html')
    .slice()
    .sort((a, b) => {
      const ga = a.is_dir ? 0 : 1;
      const gb = b.is_dir ? 0 : 1;
      if (ga !== gb) return ga - gb;
      const na = a.name.toLowerCase();
      const nb = b.name.toLowerCase();
      return na < nb ? -1 : na > nb ? 1 : 0;
    }),
);

const parts = computed(() => (props.relpath || '').split('/').filter(Boolean));
const showParent = computed(() => parts.value.length > 1);
</script>

<template>
  <div>
    <table class="dir">
      <thead>
        <tr>
          <th scope="col">Name</th>
          <th scope="col" style="text-align:right">Size</th>
          <th scope="col" style="padding-left:1rem">Modified (UTC)</th>
        </tr>
      </thead>
      <tbody>
        <tr v-if="showParent">
          <td class="n" data-label="Name"><span class="dir-ico">&#8629;</span><a href="../">Parent directory</a></td>
          <td class="s" data-label="Size">&mdash;</td>
          <td class="t" data-label="Modified" />
        </tr>
        <tr v-for="e in sorted" :key="e.name">
          <td class="n" data-label="Name">
            <template v-if="e.is_dir"><span class="dir-ico">&#128193;</span><a :href="`${e.name}/`">{{ e.name }}/</a></template>
            <template v-else><a :href="`${e.name}`">{{ e.name }}</a></template>
          </td>
          <td class="s" data-label="Size">{{ e.is_dir ? '—' : humanSize(e.size) }}</td>
          <td class="t" data-label="Modified">{{ formatListingTime(e.mtime) }}</td>
        </tr>
        <tr v-if="!sorted.length"><td colspan="3" class="empty">This directory is empty.</td></tr>
      </tbody>
    </table>
  </div>
</template>
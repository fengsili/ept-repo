<script setup lang="ts">
// Copy-to-clipboard control. Progressive enhancement gated on the `js` class
// the inline bootstrap adds to <html>; a hidden live region announces success.
import { ref } from 'vue';

const props = defineProps<{ text: string; label?: string }>();
const copied = ref(false);
const label = ref(props.label || 'Copy');

async function fallbackCopy(text: string): Promise<boolean> {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'absolute';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

async function copy() {
  let ok = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(props.text);
      ok = true;
    }
  } catch {
    ok = await fallbackCopy(props.text);
  }
  if (!ok) ok = await fallbackCopy(props.text);
  if (!ok) return;
  copied.value = true;
  label.value = 'Copied';
  setTimeout(() => {
    copied.value = false;
    label.value = props.label || 'Copy';
  }, 1800);
}
</script>

<template>
  <button
    type="button"
    class="copy js-only"
    :data-copied="copied ? 'true' : undefined"
    :data-copy="text"
    :aria-label="`Copy ${label}`"
    @click="copy"
  >
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></svg>
    <span class="label">{{ label }}</span>
  </button>
</template>
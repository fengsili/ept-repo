<script setup lang="ts">
useHead({
  meta: [
    { charset: 'utf-8' },
    { name: 'viewport', content: 'width=device-width, initial-scale=1' },
    { name: 'color-scheme', content: 'light dark' },
    { name: 'theme-color', content: '#fafbfa', media: '(prefers-color-scheme: light)' },
    { name: 'theme-color', content: '#0f1211', media: '(prefers-color-scheme: dark)' },
    { name: 'generator', content: 'ept-repo' },
  ],
  link: [{ rel: 'icon', href: 'data:,' }],
  script: [
    { innerHTML: "document.documentElement.classList.add('js');", tagPriority: 'critical' },
  ],
});
</script>

<template>
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
</template>
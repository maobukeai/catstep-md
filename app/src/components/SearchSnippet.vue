<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{ text: string; pattern: RegExp | null; markClass?: string }>();
const parts = computed(() => {
  const segments: { text: string; match: boolean }[] = [];
  let end = 0;
  if (props.pattern) {
    for (const match of props.text.matchAll(props.pattern)) {
      if (!match[0]) continue;
      const start = match.index!;
      if (start > end) segments.push({ text: props.text.slice(end, start), match: false });
      segments.push({ text: match[0], match: true });
      end = start + match[0].length;
    }
  }
  if (end < props.text.length) segments.push({ text: props.text.slice(end), match: false });
  return segments;
});
</script>

<template>
  <span><template v-for="(part, i) in parts" :key="i"><mark v-if="part.match" :class="markClass">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></span>
</template>

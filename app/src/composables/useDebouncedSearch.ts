import { ref, shallowRef, watch } from 'vue';

/** Keep the displayed result tied to the current query, options and workspace. */
export function useDebouncedSearch<T>(getRequest: () => (() => Promise<T>) | null) {
  const result = shallowRef<T | null>(null);
  const loading = ref(false);
  const error = ref<string | null>(null);
  const revision = ref(0);

  watch([getRequest, revision], ([request], _previous, onCleanup) => {
    result.value = null;
    error.value = null;
    loading.value = !!request;
    if (!request) return;

    let current = true;
    const timer = setTimeout(async () => {
      try {
        const response = await request();
        if (current) result.value = response;
      } catch (cause) {
        if (current) error.value = String(cause);
      } finally {
        if (current) loading.value = false;
      }
    }, 220);
    onCleanup(() => {
      current = false;
      clearTimeout(timer);
    });
  }, { immediate: true, flush: 'sync' });

  return { result, loading, error, refresh: () => { revision.value++; } };
}

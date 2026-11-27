import { createApp, watch, type Component } from 'vue';
import { createPinia } from 'pinia';
import { useSettingsStore } from './stores/settings';
import { loadLanguage, type Lang } from './i18n';
import { vJellyGlider } from './directives/vJellyGlider';
import { installGlobalSelectEnhancer } from './lib/globalSelectEnhancer';
import './styles/tokens.css';
import './styles/cjk-font.css';
import './styles/main.css';
import './styles/markdown-layout.css';
import './styles/hljs-theme.css';
import 'katex/dist/katex.min.css';

const params = new URLSearchParams(window.location.search);
const isSlideshow = params.get('slideshow') === '1';
// The quick-capture box is a second webview on the same bundle rather than a
// separate entry point: it needs the settings and workspace stores (theme,
// language, current folder) and gets them from the shared localStorage for
// free this way.
const isQuickCapture = params.get('quickCapture') === '1';
const isPipTimer = params.get('pipTimer') === '1';

if (isPipTimer) {
  document.documentElement.classList.add('is-pip-timer');
  document.documentElement.style.background = 'transparent';
  if (document.body) {
    document.body.style.background = 'transparent';
  }
}

async function getRootComponent(): Promise<Component> {
  if (isSlideshow) {
    return (await import('./components/Slideshow.vue')).default;
  }
  if (isQuickCapture) {
    return (await import('./components/QuickCapture.vue')).default;
  }
  if (isPipTimer) {
    return (await import('./components/PomodoroPiP.vue')).default;
  }
  return (await import('./App.vue')).default;
}

async function bootstrap() {
  const rootPromise = getRootComponent();
  const pinia = createPinia();
  const settings = useSettingsStore(pinia);
  const currentLang = (settings.language as Lang) || 'en';

  // Safety-net persistence. Settings actions call persist() explicitly for
  // immediate durability, but any state change that bypasses them — a new
  // action written without its persist() call, a component assigning state
  // directly — used to be silently lost on close. The debounced
  // subscription catches every mutation instead; persist() only reads
  // $state, so it can't re-trigger the subscription.
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  settings.$subscribe(
    () => {
      if (persistTimer) clearTimeout(persistTimer);
      persistTimer = setTimeout(() => {
        persistTimer = null;
        settings.persist();
      }, 300);
    },
    { detached: true, deep: true },
  );

  const [rootComponent] = await Promise.all([
    rootPromise,
    loadLanguage(currentLang),
  ]);

  if (currentLang !== 'en') {
    void loadLanguage('en');
  }

  const app = createApp(rootComponent);
  app.use(pinia);
  app.directive('jelly-glider', vJellyGlider);
  installGlobalSelectEnhancer();

  watch(
    () => settings.language,
    (newLang) => {
      if (newLang) {
        void loadLanguage(newLang as Lang);
      }
    },
    { flush: 'sync' }
  );

  app.mount('#app');
}

bootstrap();

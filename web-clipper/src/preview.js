// Standalone preview fallback shim
if (!window.browser?.runtime?.id && !window.chrome?.runtime?.id) {
  window.chrome = window.chrome || {};
  window.chrome.runtime = window.chrome.runtime || {};
  window.chrome.runtime.id = 'catstep-preview';
  window.chrome.runtime.getManifest = () => ({});
  if (!window.chrome.storage || !window.chrome.storage.local) {
    const _mockStore = {
      'solomd-clipper-settings': { accentColor: 'blue', locale: 'zh', endpoint: 'http://127.0.0.1:7777', token: '', subfolder: '', notifyOnSuccess: true }
    };
    const mockArea = {
      get: (keys, cb) => {
        const res = {};
        (Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys || {})).forEach(k => {
          res[k] = k in _mockStore ? _mockStore[k] : (keys && typeof keys === 'object' && !Array.isArray(keys) ? keys[k] : undefined);
        });
        if (cb) cb(res);
        return Promise.resolve(res);
      },
      set: (items, cb) => {
        Object.assign(_mockStore, items);
        if (cb) cb();
        return Promise.resolve();
      }
    };
    window.chrome.storage = { local: mockArea, sync: mockArea };
  }
}

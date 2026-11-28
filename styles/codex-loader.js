(() => {
  const CSS_HREF = __CODEX_CSS_HREF__;
  const MODE = __CODEX_MODE__;
  const STORAGE_KEY = 'orca.pluginAppTheme.lastApplied';
  const WEB_TOGGLE_KEY = 'orca.themeCodex.webEnabled';
  const LINK_ID = 'orca-theme-codex-stylesheet';
  const CODEX_THEME_RE = /^plugin:[^/]+\.theme-codex\/codex-(?:light|dark)$/;

  function readLastAppliedThemeId() {
    try {
      const raw = window.localStorage?.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return typeof parsed?.id === 'string' ? parsed.id : null;
    } catch {
      return null;
    }
  }

  function shouldEnable() {
    const activeId = readLastAppliedThemeId();
    if (MODE === 'desktop') {
      return Boolean(activeId && CODEX_THEME_RE.test(activeId));
    }
    try {
      if (window.localStorage?.getItem(WEB_TOGGLE_KEY) === '0') {
        return false;
      }
    } catch {
      // ignore unavailable storage
    }
    if (activeId) {
      return CODEX_THEME_RE.test(activeId);
    }
    return true;
  }

  function sync() {
    const enabled = shouldEnable();
    const existing = document.getElementById(LINK_ID);
    if (enabled) {
      if (!existing) {
        const link = document.createElement('link');
        link.id = LINK_ID;
        link.rel = 'stylesheet';
        link.href = CSS_HREF;
        link.setAttribute('data-orca-theme-codex-css', '1');
        (document.head || document.documentElement).appendChild(link);
      } else {
        if (existing.getAttribute('href') !== CSS_HREF) {
          existing.setAttribute('href', CSS_HREF);
        }
        existing.disabled = false;
      }
    } else if (existing) {
      existing.disabled = true;
      existing.remove();
    }
  }

  let queued = false;
  function scheduleSync() {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      sync();
    });
  }

  const prev = window.__orcaThemeCodex;
  if (prev && typeof prev.dispose === 'function') {
    prev.dispose();
  }

  const observer = new MutationObserver(scheduleSync);
  if (document.documentElement) {
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'class']
    });
  }

  const onStorage = (ev) => {
    if (!ev.key || ev.key === STORAGE_KEY || ev.key === WEB_TOGGLE_KEY) {
      sync();
    }
  };
  window.addEventListener('storage', onStorage);

  window.__orcaThemeCodex = {
    mode: MODE,
    cssHref: CSS_HREF,
    isEnabled: shouldEnable,
    sync,
    setWebEnabled(enabled) {
      try {
        window.localStorage?.setItem(WEB_TOGGLE_KEY, enabled ? '1' : '0');
      } catch {
        // ignore
      }
      sync();
    },
    dispose() {
      observer.disconnect();
      window.removeEventListener('storage', onStorage);
    }
  };

  sync();
})();

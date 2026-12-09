/* ECDECO consent-first analytics layer. No visitor identifiers or lead PII may enter this file's event payloads.
 * Keep existing page_view ownership: GTM config stays in GTM; direct GA4 keeps its default config page_view.
 * Cookie controller is bundled here so the original hashed build needs no extra script/global initialisation.
 */
(() => {
  'use strict';
  if (window.__ECDECO_ANALYTICS__) return;
  window.__ECDECO_ANALYTICS__ = true;

  const CONSENT_KEY = 'ecdeco_cookie_consent_v1';
  const CONFIG_ENDPOINT = '/api/analytics-config';
  const TIMEOUT_MS = 5000;
  const MAX_PENDING = 100;
  const allowedParameterKeys = new Set([
    'locale', 'page_type', 'project_slug', 'project_type', 'service_scope',
    'content_id', 'depth_percent', 'cta_id', 'cta_location', 'destination_type',
    'contact_context', 'form_name', 'form_version', 'field_key', 'error_type',
    'upload_count_band', 'file_type_group', 'total_size_band', 'property_type',
    'size_band', 'budget_band', 'timeline_band', 'lead_stage', 'lead_status',
    'consultation_mode', 'disqualified_reason', 'qualification_route',
  ]);
  const state = {
    started: false, analytics: false, epoch: 0, transport: 'idle', mode: '',
    pending: [], configJob: null, scriptJob: null, configured: false,
    measurementId: '', flushing: false, routeKey: '', intentKey: '',
    forms: new WeakSet(), depth: new Set(), depthFrame: null,
  };

  window.dataLayer = window.dataLayer || [];
  function gtag() { window.dataLayer.push(arguments); }
  window.gtag = window.gtag || gtag;
  const deniedAds = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' };
  window.gtag('consent', 'default', { analytics_storage: 'denied', ...deniedAds, wait_for_update: 500 });

  const locale = () => document.documentElement.lang.toLowerCase().startsWith('en') ? 'en' : 'zh_hk';
  const copy = () => locale() === 'en' ? {
    title: 'Your website preferences',
    body: 'ECDECO uses essential storage to keep the website and enquiry form secure. With your permission, analytics helps us understand which project and service information is most useful.',
    privacy: 'Privacy Policy', reject: 'Use essential only', accept: 'Accept analytics',
    settings: 'Cookie settings', analytics: 'Allow analytics', save: 'Save preferences',
    withdraw: 'Withdraw analytics consent', close: 'Close without saving',
    storageFailed: 'This preference applies to this page, but could not be saved. You may be asked again after reloading.',
  } : {
    title: '網站使用偏好',
    body: '迪高使用必要儲存功能以維持網站與諮詢表單安全。經你的同意後，我們會使用分析資料，了解哪些案例及服務資訊最有幫助。',
    privacy: '私隱政策', reject: '只使用必要功能', accept: '接受分析功能',
    settings: 'Cookie 設定', analytics: '允許分析功能', save: '保存偏好',
    withdraw: '撤回分析同意', close: '關閉（不保存）',
    storageFailed: '本頁已套用偏好，但未能保存；重新載入後可能會再次詢問。',
  };

  // Derived from the 7/12 controller; non-modal, in-flow on ALL widths, with explicit save/withdraw.
  function createConsentController() {
    const ui = { started: false, consent: null, onChange: null, open: false, panel: null,
      trigger: null, fallback: null, returnFocus: null, renderedLocale: '', frame: 0,
      bodyObserver: null, languageObserver: null, storageSaved: null };
    function parseConsent(raw) {
      try {
        const value = JSON.parse(raw || 'null');
        return value && value.version === 1 && typeof value.analytics === 'boolean'
          ? { version: 1, analytics: value.analytics, updated_at: typeof value.updated_at === 'string' ? value.updated_at : '' } : null;
      } catch { return null; }
    }
    function readConsent() {
      try { return parseConsent(window.localStorage.getItem(CONSENT_KEY)); } catch { return null; }
    }
    function notify(value, source, storageSaved = null) {
      const detail = { analytics: value === true, source, storageSaved };
      ui.onChange(detail.analytics, detail);
      window.dispatchEvent(new CustomEvent('ecdeco:consent-change', { detail }));
    }
    function element(tag, className, text) {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    }
    function buildPanel() {
      const previousChoice = ui.panel?.querySelector('#ecdeco-consent-analytics')?.checked;
      ui.panel?.remove();
      const text = copy();
      const panel = element('section', 'ecdeco-consent-banner');
      panel.id = 'ecdeco-consent-banner';
      panel.setAttribute('role', 'region');
      panel.setAttribute('aria-labelledby', 'ecdeco-consent-title');
      const card = element('div', 'ecdeco-consent-banner__card');
      const title = element('h2', '', text.title);
      title.id = 'ecdeco-consent-title'; title.tabIndex = -1;
      const description = element('p', '', `${text.body} `);
      const privacy = element('a', '', text.privacy);
      privacy.href = `/${locale() === 'en' ? 'en' : 'zh-hk'}/privacy/`;
      description.append(privacy, document.createTextNode(locale() === 'en' ? '.' : '。'));
      const label = element('label', 'ecdeco-consent-banner__option');
      const checkbox = element('input');
      checkbox.type = 'checkbox'; checkbox.id = 'ecdeco-consent-analytics';
      checkbox.checked = previousChoice ?? ui.consent?.analytics ?? false;
      label.append(checkbox, document.createTextNode(text.analytics));
      const actions = element('div', 'ecdeco-consent-banner__actions');
      for (const [action, textKey, primary] of [
        ['reject', 'reject', false], ['accept', 'accept', true], ['save', 'save', false],
        ...(ui.consent?.analytics ? [['withdraw', 'withdraw', false]] : []), ['close', 'close', false],
      ]) {
        const button = element('button', `ecdeco-consent-banner__${primary ? 'primary' : 'secondary'}`, text[textKey]);
        button.type = 'button'; button.dataset.ecdecoConsent = action;
        actions.append(button);
      }
      card.append(title, description, label, actions);
      panel.append(card);
      panel.addEventListener('click', (event) => {
        const action = event.target.closest?.('[data-ecdeco-consent]')?.dataset.ecdecoConsent;
        if (action === 'close') closePanel(true);
        else if (action === 'accept') choose(true);
        else if (action === 'reject' || action === 'withdraw') choose(false);
        else if (action === 'save') choose(checkbox.checked);
      });
      panel.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') { event.preventDefault(); closePanel(true); }
      });
      ui.panel = panel; ui.renderedLocale = locale();
    }
    function ensureTrigger() {
      if (!ui.trigger) {
        document.getElementById('ecdeco-consent-trigger')?.remove();
        ui.trigger = element('button', 'ecdeco-consent-trigger');
        ui.trigger.id = 'ecdeco-consent-trigger'; ui.trigger.type = 'button';
        ui.trigger.addEventListener('click', () => openPreferences(true));
      }
      if (ui.trigger.textContent !== copy().settings) ui.trigger.textContent = copy().settings;
      const footer = document.querySelector('.site-footer, footer:not(#ecdeco-consent-footer)');
      if (footer) {
        if (ui.trigger.parentNode !== footer) footer.append(ui.trigger);
        ui.fallback?.remove(); ui.fallback = null;
      } else {
        // Late React footer: a normal document-end fallback, NEVER a body-floating button.
        if (!ui.fallback) {
          ui.fallback = element('footer', 'ecdeco-consent-footer');
          ui.fallback.id = 'ecdeco-consent-footer';
        }
        if (!ui.fallback.isConnected) document.body.append(ui.fallback);
        if (ui.trigger.parentNode !== ui.fallback) ui.fallback.append(ui.trigger);
      }
      if (ui.storageSaved === false && !document.getElementById('ecdeco-consent-storage-status')) {
        const status = element('p', 'ecdeco-consent-storage-status', copy().storageFailed);
        status.id = 'ecdeco-consent-storage-status'; status.setAttribute('role', 'status');
        ui.trigger.parentNode.append(status);
      } else if (ui.storageSaved !== false) document.getElementById('ecdeco-consent-storage-status')?.remove();
      const status = document.getElementById('ecdeco-consent-storage-status');
      if (status && status.textContent !== copy().storageFailed) status.textContent = copy().storageFailed;
    }
    function refresh() {
      if (!ui.started) return;
      ensureTrigger();
      if (!ui.open) return;
      const focusInside = ui.panel?.contains(document.activeElement);
      const rebuilt = !ui.panel || ui.renderedLocale !== locale();
      if (rebuilt) buildPanel();
      const header = document.querySelector('.site-header');
      if (header) {
        if (header.nextElementSibling !== ui.panel) header.after(ui.panel);
        ui.panel.style.scrollMarginTop = `${Math.ceil(header.getBoundingClientRect().height) + 12}px`;
      } else if (document.body.firstElementChild !== ui.panel) document.body.prepend(ui.panel);
      if (rebuilt && focusInside) ui.panel.querySelector('h2')?.focus({ preventScroll: true });
    }
    function scheduleRefresh() {
      if (!ui.started || ui.frame) return;
      ui.frame = window.requestAnimationFrame(() => { ui.frame = 0; refresh(); });
    }
    function closePanel(restoreFocus) {
      ui.open = false; ui.panel?.remove(); ui.panel = null;
      const target = ui.returnFocus; ui.returnFocus = null;
      if (restoreFocus && target?.isConnected) target.focus({ preventScroll: true });
    }
    function choose(analytics) {
      ui.consent = { version: 1, analytics: analytics === true, updated_at: new Date().toISOString() };
      try { window.localStorage.setItem(CONSENT_KEY, JSON.stringify(ui.consent)); ui.storageSaved = true; }
      catch { ui.storageSaved = false; }
      notify(ui.consent.analytics, 'choice', ui.storageSaved);
      closePanel(true); ensureTrigger();
    }
    function openPreferences(userInitiated = true) {
      if (!ui.started) return;
      ui.returnFocus = userInitiated ? document.activeElement : null;
      ui.open = true; refresh();
      if (userInitiated && ui.panel?.isConnected) {
        ui.panel.querySelector('h2')?.focus({ preventScroll: true });
        ui.panel.scrollIntoView({ block: 'start', behavior: 'auto' });
      }
    }
    function onStorage(event) {
      if (event.key !== CONSENT_KEY && event.key !== null) return;
      ui.consent = event.key === null ? readConsent() : parseConsent(event.newValue);
      ui.storageSaved = null;
      notify(ui.consent?.analytics ?? false, 'storage');
      if (ui.consent) closePanel(true); else openPreferences(false);
      ensureTrigger();
    }
    function init(options = {}) {
      if (ui.started) return api;
      if (typeof options.onChange !== 'function') throw new TypeError('ECDECOConsent.init requires onChange');
      ui.started = true; ui.onChange = options.onChange; ui.consent = readConsent();
      notify(ui.consent?.analytics ?? false, 'initial');
      ui.open = ui.consent === null;
      ui.bodyObserver = new MutationObserver(scheduleRefresh);
      ui.bodyObserver.observe(document.body, { childList: true, subtree: true });
      ui.languageObserver = new MutationObserver(scheduleRefresh);
      ui.languageObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
      window.addEventListener('storage', onStorage);
      window.addEventListener('popstate', scheduleRefresh);
      window.addEventListener('pageshow', scheduleRefresh);
      refresh(); return api;
    }
    function destroy() {
      if (!ui.started) return;
      notify(false, 'destroy'); ui.started = false;
      ui.bodyObserver?.disconnect(); ui.languageObserver?.disconnect();
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('popstate', scheduleRefresh);
      window.removeEventListener('pageshow', scheduleRefresh);
      if (ui.frame) window.cancelAnimationFrame(ui.frame);
      ui.frame = 0; closePanel(false); ui.trigger?.remove(); ui.trigger = null;
      ui.fallback?.remove(); ui.fallback = null;
      document.getElementById('ecdeco-consent-storage-status')?.remove();
    }
    const api = Object.freeze({ init, openPreferences, destroy, getConsent: () => ui.consent ? { ...ui.consent } : null });
    return api;
  }
  window.ECDECOConsent = window.ECDECOConsent || createConsentController();

  function removeAnalyticsCookies() {
    const expires = 'expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; SameSite=Lax';
    const parts = location.hostname.split('.');
    const domains = parts.map((_, index) => parts.slice(index).join('.')).filter((domain) => domain.includes('.'));
    document.cookie.split(';').map((item) => item.trim().split('=')[0]).filter((name) => /^_ga(?:_|$)/.test(name)).forEach((name) => {
      document.cookie = `${name}=; ${expires}`;
      domains.forEach((domain) => { document.cookie = `${name}=; ${expires}; domain=.${domain}`; });
    });
  }
  function safeValue(value) {
    return String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80);
  }
  function safeParameters(parameters = {}) {
    return Object.fromEntries(Object.entries(parameters || {})
      .filter(([key]) => allowedParameterKeys.has(key))
      .map(([key, value]) => [key, typeof value === 'number' ? (Number.isFinite(value) ? value : '') : safeValue(value)])
      .filter(([, value]) => value !== ''));
  }
  function getPageType() {
    const path = location.pathname.replace(/^\/(zh-hk|en)(?:\/|$)/, '/').replace(/\/$/, '') || '/';
    if (path === '/') return 'home';
    if (path.startsWith('/projects/')) return 'project';
    if (path === '/projects') return 'projects';
    if (path === '/services') return 'service';
    if (path === '/our-approach') return 'approach';
    if (path === '/process') return 'process';
    if (path === '/consultation') return 'consultation';
    if (path === '/contact') return 'contact';
    if (path === '/journal') return 'journal';
    if (path === '/privacy') return 'privacy';
    return 'other';
  }
  function projectSlug() {
    const match = location.pathname.match(/^\/(?:zh-hk|en)\/projects\/([^/?#]+)\/?$/);
    return match ? safeValue(match[1]) : '';
  }
  function ctaLocation(element) {
    if (element.closest('header,.mobile-menu')) return 'navigation';
    if (element.closest('footer,.site-footer')) return 'footer';
    if (element.closest('.project-hero,.project-story,.project-gallery,.next-project')) return 'project_body';
    if (element.closest('.hero,.consultation-hero')) return 'hero';
    if (element.closest('.service-cta,.service-detail,.services-strip')) return 'service_body';
    return 'body';
  }
  function ctaId(element) {
    const text = safeValue(element.getAttribute('aria-label') || element.textContent || 'consultation');
    return `${ctaLocation(element)}_${text || 'consultation'}`.slice(0, 80);
  }
  function resetInteractions() {
    state.forms = new WeakSet(); state.depth = new Set(); state.depthFrame = null; state.intentKey = '';
  }
  function failTransport() { state.transport = 'failed'; state.pending.length = 0; resetInteractions(); }
  function transportReady() { return state.transport === 'ready' && (state.mode === 'gtm' || state.configured); }
  function flushPending() {
    if (state.flushing || !state.analytics || !transportReady()) return;
    state.flushing = true;
    try {
      while (state.analytics && transportReady() && state.pending.length) {
        const item = state.pending.shift();
        if (item.epoch !== state.epoch) continue;
        if (state.mode === 'gtm') window.dataLayer.push({ event: item.name, ...item.parameters });
        else window.gtag('event', item.name, item.parameters);
      }
    } catch { failTransport(); }
    finally { state.flushing = false; }
  }
  function track(name, parameters = {}) {
    if (!state.analytics || state.transport === 'failed' || state.pending.length >= MAX_PENDING ||
        typeof name !== 'string' || !/^[a-z][a-z0-9_]{0,79}$/.test(name)) return false;
    const epoch = state.epoch;
    const payload = safeParameters({ locale: locale(), page_type: getPageType(), ...parameters });
    state.pending.push({ epoch, name, parameters: payload });
    flushPending();
    return state.analytics && state.epoch === epoch && state.transport !== 'failed';
  }
  window.ecdecoTrack = track; // true = accepted to the consented queue, not a GA4 delivery receipt.
  function validMeasurementId(value) { return /^G-[A-Z0-9]{6,}$/i.test(String(value || '').trim()); }
  function validContainerId(value) { return /^GTM-[A-Z0-9]{4,}$/i.test(String(value || '').trim()); }

  function configureGa4() {
    if (!state.analytics || state.transport !== 'ready' || state.mode !== 'ga4' || state.configured) return;
    const epoch = state.epoch;
    window.gtag('js', new Date());
    if (!state.analytics || state.epoch !== epoch) return;
    state.configured = true; // Set before a possible synchronous gtag hook; never configure twice.
    window.gtag('config', state.measurementId, {
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
    }); // Deliberately keep the existing automatic config page_view. No GTM-only contract here.
  }
  function activateReadyTransport() {
    if (!state.analytics || state.transport !== 'ready') return;
    try { configureGa4(); flushPending(); } catch { failTransport(); }
  }
  function loadScript(mode, id) {
    if (!state.analytics || state.scriptJob) return;
    state.mode = mode; state.transport = 'loading';
    if (mode === 'ga4') { state.measurementId = id; window[`ga-disable-${id}`] = false; }
    const script = document.createElement('script');
    const job = { script, settled: false, timer: null };
    state.scriptJob = job;
    function finish(ok) {
      if (job.settled || state.scriptJob !== job) return;
      job.settled = true; clearTimeout(job.timer);
      if (!ok) { script.remove(); failTransport(); return; }
      state.transport = 'ready';
      // A download begun under an older consent can finish while denied. NO config/flush then.
      // Regrant reuses this ONE script and only the current epoch queue; no duplicate GTM bootstrap.
      if (state.analytics) activateReadyTransport();
    }
    script.async = true;
    script.src = mode === 'gtm'
      ? `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(id)}`
      : `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`;
    script.addEventListener('load', () => finish(true), { once: true });
    script.addEventListener('error', () => finish(false), { once: true });
    job.timer = setTimeout(() => finish(false), TIMEOUT_MS);
    try {
      if (mode === 'gtm') window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });
      // A synchronous bootstrap hook can withdraw. Do not append afterwards in that case.
      if (!state.analytics) {
        clearTimeout(job.timer); job.settled = true; state.scriptJob = null;
        state.mode = ''; state.transport = 'idle'; return;
      }
      document.head.append(script);
    } catch { finish(false); }
  }
  async function loadAnalytics() {
    if (!state.analytics || state.configJob || state.scriptJob || state.transport === 'failed') return;
    const job = { epoch: state.epoch, abort: new AbortController(), timer: null };
    state.configJob = job; state.transport = 'config';
    const current = () => state.analytics && state.epoch === job.epoch && state.configJob === job;
    try {
      const endpoint = window.ECDECOApi ? window.ECDECOApi.endpoint(CONFIG_ENDPOINT) : CONFIG_ENDPOINT;
      const config = await Promise.race([
        fetch(endpoint, { credentials: 'omit', cache: 'no-store', redirect: 'error', headers: { Accept: 'application/json' }, signal: job.abort.signal })
          .then(async (response) => {
            if (!current()) return null;
            if (!response.ok) throw new Error('Analytics config status');
            const value = await response.json();
            return current() ? value : null;
          }),
        new Promise((_, reject) => {
          job.timer = setTimeout(() => { job.abort.abort(); reject(new Error('Analytics config timeout')); }, TIMEOUT_MS);
        }),
      ]);
      if (!current()) return;
      if (validContainerId(config?.containerId)) loadScript('gtm', String(config.containerId).trim().toUpperCase());
      else if (validMeasurementId(config?.measurementId)) loadScript('ga4', String(config.measurementId).trim().toUpperCase());
      else failTransport();
    } catch { if (current()) failTransport(); }
    finally {
      clearTimeout(job.timer);
      if (state.configJob === job) state.configJob = null;
    }
  }
  function applyConsent(value) {
    const analytics = value === true;
    if (analytics === state.analytics) {
      if (!analytics) removeAnalyticsCookies(); // Also clean accessible GA cookies on an initially saved rejection.
      return; // Repeated save/grant must not invalidate a live request.
    }
    state.analytics = analytics; state.epoch += 1;
    state.pending.length = 0; resetInteractions();
    if (state.measurementId) window[`ga-disable-${state.measurementId}`] = !analytics;
    window.gtag('consent', 'update', { analytics_storage: analytics ? 'granted' : 'denied', ...deniedAds });
    // Reentrant consent updates must not continue the superseded branch.
    if (state.analytics !== analytics) return;
    if (!analytics) {
      if (state.configJob) {
        state.configJob.abort.abort(); clearTimeout(state.configJob.timer); state.configJob = null;
        if (!state.scriptJob) state.transport = 'idle';
      }
      removeAnalyticsCookies();
      return; // Already-executed GTM cannot be unloaded; external tags still require container consent checks.
    }
    if (state.transport === 'failed' && !state.scriptJob) state.transport = 'idle';
    trackRouteIntent(); reportDepth();
    if (state.transport === 'ready') activateReadyTransport();
    else loadAnalytics();
  }
  function currentRouteKey() { return `${location.pathname.replace(/\/$/, '') || '/'}|${locale()}`; }
  function syncRoute() {
    const key = currentRouteKey();
    if (key !== state.routeKey) { state.routeKey = key; resetInteractions(); }
  }
  function trackRouteIntent() {
    syncRoute();
    if (!state.analytics || state.intentKey === state.routeKey) return;
    const epoch = state.epoch, key = state.routeKey;
    const type = getPageType(); let accepted = false;
    if (type === 'project' && projectSlug()) accepted = track('view_project', { project_slug: projectSlug(), project_type: 'residential' });
    else if (type === 'service') accepted = track('view_service', { service_scope: 'overview' });
    else if (type === 'consultation') accepted = track('view_consultation', { form_name: 'project_consultation' });
    if (accepted && state.epoch === epoch && state.routeKey === key) state.intentKey = key;
  }
  function reportDepth(token) {
    if (token && (token !== state.depthFrame || token.epoch !== state.epoch || token.route !== currentRouteKey())) return;
    state.depthFrame = null;
    if (!state.analytics || state.transport === 'failed') return;
    syncRoute();
    const epoch = state.epoch, key = state.routeKey;
    const height = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight) - window.innerHeight;
    const depth = height <= 0 ? 100 : Math.round(window.scrollY / height * 100);
    for (const threshold of [50, 75]) {
      if (state.epoch !== epoch || state.routeKey !== key) break;
      if (depth >= threshold && !state.depth.has(threshold) && track('content_depth', {
        depth_percent: threshold, content_id: projectSlug() || getPageType(),
      })) state.depth.add(threshold);
    }
  }
  function initialiseInteractionTracking() {
    document.addEventListener('click', (event) => {
      if (!state.analytics) return;
      const link = event.target.closest?.('a[href]');
      if (!link) return;
      const href = link.getAttribute('href') || '';
      if (href.startsWith('mailto:')) track('email_click', { contact_context: ctaLocation(link) });
      else if (/\/(?:zh-hk|en)\/consultation\/?(?:$|[?#])/.test(href)) track('cta_click', {
        cta_id: ctaId(link), cta_location: ctaLocation(link), destination_type: 'consultation',
      });
    }, true);
    const formInteraction = (event) => {
      if (!state.analytics) return;
      syncRoute(); trackRouteIntent();
      const epoch = state.epoch, key = state.routeKey;
      const form = event.target.closest?.('form.inquiry-form');
      if (form && !state.forms.has(form) && track('form_start', { form_name: 'project_consultation', form_version: 'v1' }) &&
          state.epoch === epoch && state.routeKey === key) state.forms.add(form);
    };
    document.addEventListener('focusin', formInteraction, true);
    document.addEventListener('input', formInteraction, true); // Fresh input after denied focus is a real start.
    document.addEventListener('invalid', (event) => {
      if (!state.analytics) return;
      const field = event.target;
      if (field instanceof HTMLElement && field.closest('form.inquiry-form')) track('form_field_error', {
        form_name: 'project_consultation', field_key: safeValue(field.getAttribute('name') || 'unknown'), error_type: 'invalid',
      });
    }, true);
    document.addEventListener('ecdeco:lead-error', (event) => {
      if (!state.analytics) return;
      const detail = safeParameters(event.detail || {});
      if (detail.form_name && detail.form_name !== 'project_consultation') return;
      track('form_field_error', { form_name: 'project_consultation', field_key: detail.field_key || 'server', error_type: detail.error_type || 'submission_rejected' });
    });
    document.addEventListener('ecdeco:lead-submitted', (event) => {
      if (!state.analytics) return;
      const detail = safeParameters(event.detail || {});
      // Existing build emits this only after inquiry API success with an ID; never infer success from submit/click/signup.
      if (detail.form_name !== 'project_consultation') return;
      const epoch = state.epoch;
      const base = { form_name: 'project_consultation', form_version: 'v1', ...detail };
      track('form_submit', base);
      if (!state.analytics || state.epoch !== epoch) return;
      if (detail.upload_count_band && detail.upload_count_band !== '0') track('file_upload_success', {
        form_name: 'project_consultation', upload_count_band: detail.upload_count_band, file_type_group: detail.file_type_group || 'mixed',
      });
      if (state.analytics && state.epoch === epoch) track('generate_lead', base);
    });
    window.addEventListener('scroll', () => {
      if (!state.analytics || state.depthFrame) return;
      const token = { epoch: state.epoch, route: currentRouteKey() };
      state.depthFrame = token; requestAnimationFrame(() => reportDepth(token));
    }, { passive: true });
    // Optional intent-only route notification, never a page_view or a replacement GTM trigger.
    document.addEventListener('ecdeco:route-ready', () => { trackRouteIntent(); reportDepth(); });
    window.addEventListener('popstate', () => {
      const epoch = state.epoch;
      requestAnimationFrame(() => { if (state.epoch === epoch) { trackRouteIntent(); reportDepth(); } });
    });
  }
  function start() {
    if (state.started) return;
    state.started = true; syncRoute(); initialiseInteractionTracking();
    try { window.ECDECOConsent.init({ onChange: applyConsent }); }
    catch { applyConsent(false); console.warn('ECDECO: Cookie initialisation failed; analytics stays denied.'); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();

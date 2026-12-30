(function () {
  const $ = function (s, el) { return (el || document).querySelector(s); };
  let content = null;
  let tab = 'article';
  let deferredPrompt = null;
  // 预览模式：由后台后台 iframe 注入草稿内容（不注册 SW、不联网拉取）
  const PREVIEW = new URLSearchParams(location.search).get('preview') === '1';

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    setTimeout(function () { t.classList.remove('show'); }, 1800);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  // 动态加载脚本（非阻塞）：用于把体积大的 qrcode.js / 按需的 tools.js 从首屏关键路径中剥离
  function ensureScript(src) {
    return new Promise(function (resolve, reject) {
      const s = document.createElement('script');
      s.src = src;
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error('load failed: ' + src)); };
      document.head.appendChild(s);
    });
  }
  // tools.js 仅在点开工具时才需要；首屏后后台预载，打开工具时若已就绪则零等待
  let _toolsLoading = null;
  function ensureTools() {
    if (window.CBTools) return Promise.resolve();
    if (!_toolsLoading) _toolsLoading = ensureScript('js/tools.js?sharecode=LXZ6WX2ERL');
    return _toolsLoading;
  }
  // qrcode.js 同样从首屏剥离（约 56KB），仅当关于页/二维码工具真正需要时才加载；
  // 关于页的二维码之前用「if (window.qrcode)」判断，未打开过二维码工具时 window.qrcode 为空导致不显示，这里改为按需加载后渲染
  let _qrcodeLoading = null;
  function ensureQrcode() {
    if (window.qrcode) return Promise.resolve();
    if (!_qrcodeLoading) _qrcodeLoading = ensureScript('js/qrcode.js?sharecode=LXZ6WX2ERL');
    return _qrcodeLoading;
  }
  function fmtDate(s) {
    if (!s) return '';
    const d = new Date(s);
    if (isNaN(d)) return '';
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  // ===== 内容「新 / 更新」红点提醒 =====
  // 规则：帖子带 updatedAt；公开端记录「已读标记 = 该帖 updatedAt」。
  // 当 已读标记 !== 帖子 updatedAt 时显示红点（新帖 / 被修改过的帖）。点开后标记更新，红点消失；
  // 下次该帖 updatedAt 变化（再次修改并发布）红点再次出现。
  const SEEN_KEY = 'cb_seen_posts';
  function getSeen() {
    try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}'); } catch (e) { return {}; }
  }
  function isPostNew(p) {
    if (!p || !p.updatedAt) return false;
    return getSeen()[p.id] !== p.updatedAt;
  }
  function markPostSeen(p) {
    if (!p || !p.updatedAt) return;
    const seen = getSeen();
    seen[p.id] = p.updatedAt; // 用帖子自身的 updatedAt 作为已读标记，杜绝时钟误差
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch (e) {}
  }
  // 红点基线：以 deployMeta.ts 为基准，每次发布都会重新应用一次（可自愈旧版本异常记录）。
  // - unchangedIds：与上次发布完全相同的帖子 → 标记为已读，不显示红点（含「欢迎/关于/工具栏」等老帖）
  // - changedIds  ：本次新增 / 被修改的帖子 → 强制清掉已读标记，必显示红点；点开后标记更新，红点消失；下次再改再出现
  function ensureSeenBaseline() {
    if (!content || !content.deployMeta || !content.deployMeta.ts) return;
    let seen;
    try { seen = JSON.parse(localStorage.getItem(SEEN_KEY) || 'null'); } catch (e) { seen = null; }
    if (!seen || typeof seen !== 'object') seen = {};
    let baseTs = null;
    try { baseTs = localStorage.getItem('cb_seen_baseline_ts'); } catch (e) {}
    if (baseTs === content.deployMeta.ts) return; // 本次发布的基线已应用过
    (content.deployMeta.changedIds || []).forEach(function (id) { delete seen[id]; }); // 改动帖强制未读 → 标红
    (content.deployMeta.unchangedIds || []).forEach(function (id) {
      const p = (content.posts || []).find(function (x) { return x.id === id; });
      if (p && p.updatedAt) seen[id] = p.updatedAt; // 未改动帖标记已读 → 不标红
    });
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch (e) {}
    try { localStorage.setItem('cb_seen_baseline_ts', content.deployMeta.ts); } catch (e) {}
  }

  // ===== v121 顶部下拉刷新：同步内容与界面（网页版 / APK 通用，APK 无需重装）=====
  // 原理：页面用 window 自然滚动、header sticky。仅在滚动到顶部且手势向下时接管，
  // 松手超过阈值 → CBStore.pullRefresh 强制拉线上 content.json 并重绘内容；
  // 同时 reg.update() 检查 SW 外壳更新，若有新版本由 controllerchange 自动 reload 同步界面。
  // 只在主界面（非浮层 / 非工具弹窗 / 非预览）生效，避免与详情滚动、工具弹窗冲突。
  function bindPullRefresh() {
    if (PREVIEW) return;
    const THRESHOLD = 66;   // 松手触发刷新的下拉距离
    const MAX = 92;         // 指示器最大跟手位移
    let startY = 0, startX = 0, dragging = false, dist = 0, busy = false;
    let ind = null;

    function indicator() {
      if (ind) return ind;
      ind = document.createElement('div');
      ind.id = 'pullRefresh';
      ind.innerHTML = '<span class="pr-spin"></span><span class="pr-label">下拉刷新</span>';
      document.body.appendChild(ind);
      return ind;
    }
    function setIndicator(d, label, spinning) {
      const el = indicator();
      el.style.setProperty('--pr-y', d + 'px');
      el.classList.add('show');
      el.classList.toggle('spinning', !!spinning);
      const lab = el.querySelector('.pr-label');
      if (lab && label) lab.textContent = label;
    }
    function hideIndicator(delay) {
      const el = ind;
      if (!el) return;
      clearTimeout(el.__hideT);
      el.__hideT = setTimeout(function () {
        el.classList.remove('show', 'spinning');
        el.style.setProperty('--pr-y', '0px');
        const lab = el.querySelector('.pr-label');
        if (lab) lab.textContent = '下拉刷新';
      }, delay || 0);
    }
    function blocked() {
      if (busy) return true;
      if ($('#overlay') && $('#overlay').classList.contains('show')) return true;
      if ($('#toolPop') && $('#toolPop').classList.contains('show')) return true;
      return false;
    }
    function atTop() {
      return (window.pageYOffset || document.documentElement.scrollTop || document.body.scrollTop || 0) <= 2;
    }
    // v122：只有按住顶部 header 那块开始下滑才触发，页面其它位置下拉不刷新
    function inTopZone(y) {
      const h = $('.header');
      if (!h) return y <= 96;
      const r = h.getBoundingClientRect();
      return y >= r.top - 8 && y <= r.bottom + 16;
    }
    // v122：让首页模块依次跳动一次，直观看到「已刷新」（内容没变也跳，给出明确反馈）
    // 真实列表包在 #main > div 里，直接取可见的业务模块（区块标题 / 置顶栏 / 卡片 / 工具 / 站点分组）
    // 逐个跳，比只跳外层大容器更醒目；取不到时退回到外层子元素。
    function bumpModules() {
      const main = $('#main');
      if (!main) return;
      // v139：跳动尚未结束时再次触发刷新，不叠加重播，只顺延清理，避免连续刷新晃眼
      if (main.__bumping) {
        clearTimeout(main.__bumpT);
        const running = Array.prototype.slice.call(main.querySelectorAll('.pr-bump-item'));
        main.__bumpT = setTimeout(function () {
          running.forEach(function (k) { k.classList.remove('pr-bump-item'); k.style.animationDelay = ''; });
          main.__bumping = false;
        }, 900);
        return;
      }
      let kids = Array.prototype.slice.call(
        main.querySelectorAll('.section-title, .pin-bar, .card, .tool, .tool-tile, .link-group, .install-card, .author-card')
      );
      if (!kids.length) kids = Array.prototype.slice.call(main.children);
      main.__bumping = true;
      kids.forEach(function (k, i) {
        k.classList.remove('pr-bump-item');
        k.style.animationDelay = (i * 0.03) + 's';
        void k.offsetWidth;               // 强制回流，保证每次刷新都重播动画
        k.classList.add('pr-bump-item');
      });
      clearTimeout(main.__bumpT);
      main.__bumpT = setTimeout(function () {
        kids.forEach(function (k) { k.classList.remove('pr-bump-item'); k.style.animationDelay = ''; });
        main.__bumping = false;
      }, 1000);
    }

    async function doRefresh() {
      busy = true;
      setIndicator(52, '正在刷新…', true);
      const t0 = Date.now();
      let res = { ok: false, changed: false };
      try {
        if (window.CBStore && CBStore.pullRefresh) {
          res = await CBStore.pullRefresh({
            onUpdate: function (fresh) { content = fresh; paint(); syncUpdateNotice(); }
          });
        }
      } catch (e) {}
      // 顺带检查 SW 外壳更新：有新版本会由 controllerchange 自动 reload（同步界面）
      if ('serviceWorker' in navigator) {
        try {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg && reg.update) { try { reg.update(); } catch (e) {} }
        } catch (e) {}
      }
      // v122：模块跳动一次，让用户直观看到页面被刷新了（重绘后 DOM 是新节点，这里重新取）
      bumpModules();
      // 至少展示 700ms，避免一闪而过让用户以为没反应
      const wait = Math.max(0, 700 - (Date.now() - t0));
      setTimeout(function () {
        busy = false;
        hideIndicator(120);
        toast(res.ok ? (res.changed ? '内容已更新' : '已是最新') : '刷新失败，请检查网络');
      }, wait);
    }

    window.addEventListener('touchstart', function (e) {
      if (blocked() || !atTop() || e.touches.length !== 1) return;
      // v122：起点必须落在顶部 header 区域，其它位置下拉一律不触发刷新
      if (!inTopZone(e.touches[0].clientY)) return;
      startY = e.touches[0].clientY;
      startX = e.touches[0].clientX;
      dragging = true;
      dist = 0;
    }, { passive: true });

    window.addEventListener('touchmove', function (e) {
      if (!dragging || busy || e.touches.length !== 1) return;
      const dy = e.touches[0].clientY - startY;
      const dx = e.touches[0].clientX - startX;
      // 横向意图明显 / 向上滑 / 不在顶部 → 交还浏览器正常滚动
      if (dy <= 0 || Math.abs(dx) > Math.abs(dy) || !atTop()) {
        if (dist > 0) hideIndicator(0);
        dragging = false; dist = 0;
        return;
      }
      dist = Math.min(MAX, dy * 0.5); // 阻尼：跟手位移减半
      e.preventDefault();             // 阻止橡皮筋回弹
      setIndicator(dist, dist >= THRESHOLD ? '松开刷新' : '下拉刷新', false);
    }, { passive: false });

    window.addEventListener('touchend', function () {
      if (!dragging) return;
      dragging = false;
      if (dist >= THRESHOLD) doRefresh();
      else hideIndicator(0);
      dist = 0;
    }, { passive: true });

    window.addEventListener('touchcancel', function () {
      dragging = false; dist = 0; hideIndicator(0);
    }, { passive: true });
  }

  // ===== 更新后「已更新最新版本」小气泡（仅刷新那一次出现一次，之后不再出现）=====
  function showVersionToast(msg) {
    let el = $('#versionToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'versionToast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    void el.offsetWidth; // 强制回流，确保动画重新触发
    el.classList.add('show');
    clearTimeout(el.__vt);
    el.__vt = setTimeout(function () { el.classList.remove('show'); }, 2600);
  }
  function getSwVersion() {
    return new Promise(function (resolve) {
      if (!('serviceWorker' in navigator) || !navigator.serviceWorker || !navigator.serviceWorker.controller) { resolve(null); return; }
      let done = false;
      const onMsg = function (e) {
        if (e.data && e.data.type === 'SW_VERSION' && !done) { done = true; resolve(e.data.version); }
      };
      navigator.serviceWorker.addEventListener('message', onMsg);
      navigator.serviceWorker.controller.postMessage({ type: 'GET_VERSION' });
      setTimeout(function () {
        if (!done) { done = true; navigator.serviceWorker.removeEventListener('message', onMsg); resolve(null); }
      }, 1500);
    });
  }
  // 主动读线上 sw.js 的 CACHE 版本：pv=1 让 SW 放行直接走网络，时间戳破 HTTP 缓存。
  // 旧版靠 getSwVersion() 的 postMessage 往返拿版本号，reload 后 controller 未就绪时
  // 会拿到空值、甚至整窗漏弹，这就是「更新后不再弹 vXX 提示」的根因。
  function fetchSwVer() {
    return fetch('./sw.js?sharecode=LXZ6WX2ERL&pv=1&_v=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { return r.text(); })
      .then(function (t) {
        const m = t.match(/const\s+CACHE\s*=\s*['"]([^'"]+)['"]/);
        return m ? m[1] : null;
      })
      .catch(function () { return null; });
  }
  function fireUpdateToast(v) {
    const num = swVersionNum(v);
    showVersionToast(num ? ('✓ 已更新到最新版本 v' + num) : '✓ 已更新到最新版本');
  }
  // 更新提示（v99 重写）：触发路径不再依赖「本地旧记录存在」这一前提
  // ① 经历过 SW 接管触发的 reload（sessionStorage 有标记）→ 无条件弹，不比对本地记录；
  //    旧版「首次只记录不弹」会让从旧机制升级上来的那一版永远看不到气泡，这是本次漏弹主因。
  // ② 冷启动 / 后台静默更新（本页没经历 reload）→ 线上版本与本地记录不同才弹。
  const SW_VER_KEY = 'cb_last_sw_ver';
  function checkUpdateToast(force) {
    fetchSwVer().then(function (v) {
      if (!v) return;
      let seen = null;
      try { seen = localStorage.getItem(SW_VER_KEY); } catch (e) {}
      try { localStorage.setItem(SW_VER_KEY, v); } catch (e) {}
      if (force || (seen && seen !== v)) fireUpdateToast(v);
    });
  }
  function maybeShowUpdateToast() {
    let pending = null;
    try { pending = sessionStorage.getItem('cb_updated_toast'); } catch (e) {}
    try { sessionStorage.removeItem('cb_updated_toast'); } catch (e) {}
    if (pending) checkUpdateToast(true);                       // SW 更新触发的刷新：无条件弹
    else setTimeout(function () { checkUpdateToast(false); }, 1500); // 冷启动兜底：版本变化才弹
  }

  // 解析当前部署的 SW 版本号（取「内容盒子-Vxx」里的数字），用于公开端「关于」页底部显示。
  // 优先用正在控制页面的 SW 回报的版本；非 PWA / 尚无 SW 控制时，直接读取线上 sw.js 的 CACHE，确保与最新部署同步。
  function resolveAppVersion() {
    return getSwVersion().then(function (v) {
      if (v) return v;
      return fetch('./sw.js?sharecode=LXZ6WX2ERL&pv=1').then(function (r) { return r.text(); }).then(function (t) {
        const m = t.match(/const\s+CACHE\s*=\s*['"]([^'"]+)['"]/);
        return m ? m[1] : null;
      }).catch(function () { return null; });
    });
  }
  function swVersionNum(v) {
    if (!v) return '';
    const s = (v.split('-v')[1] || v).replace(/^v/i, '');
    return s;
  }

  // 公开端用户自行选择的外观主题：'1'=暗调，'0'=浅色，null=跟随站点后台默认
  function userDimChoice() {
    try {
      const v = localStorage.getItem('cb_user_dim');
      if (v === '1') return true;
      if (v === '0') return false;
    } catch (e) {}
    return null;
  }
  // 计算实际要应用的主题：叠加用户开关选择后交给 store 渲染（暗调即套用后台调好的暗调参数）
  function applyEffectiveTheme() {
    const base = (content.config && content.config.theme) || {};
    const th = Object.assign({}, base);
    const u = userDimChoice();
    if (u === true) th.dimMode = true;
    else if (u === false) th.dimMode = false;
    CBStore.applyTheme(th);
  }

  let painted = false;
  // 首屏绘制（缓存命中时同步执行，壁纸与内容立即出现，消除白屏）
  function paint() {
    if (!content) return;
    ensureSeenBaseline(); // 按 deployMeta 基线精准标记：未改动帖不标红、改动帖必标红（可自愈）
    $('#siteTitle').textContent = (content.config && content.config.siteTitle) || '内容盒子';
    $('#siteDesc').textContent = (content.config && content.config.siteDesc) || '';
    applyEffectiveTheme();
    if (content.config && content.config.icon) CBStore.applyIcon(content.config.icon);
    if (!painted) {
      bindTabs(); bindGlobalSearch(); painted = true;
      // 首屏 DOM 布局完成后再量一次水滴位置（首次同步 paint 时 nav 可能还没布局）
      if (window.requestAnimationFrame) requestAnimationFrame(function () { moveNavThumb(false); });
    }
    syncTabs();
    render();
    window.__cbHomeReady = true;   // v111：供启动动画确认首页已绘制，揭幕不露空白
  }

  // ===== 强制提示更新弹窗：公开端冷启动 / 后台预览 iframe 共用 =====
  // 预览模式每次 postMessage 都强制重绘，方便边改边看；正常模式同一份配置只弹一次，
  // 配置变化（后台改了文案/模式）才会重新挂载。
  let noticeSig = '';
  function syncUpdateNotice(force) {
    if (!window.CBNotice) return;
    const cfg = (content && content.config && content.config.updateNotice) || null;
    const c = window.CBNotice.norm(cfg);
    const sig = c.enabled ? JSON.stringify(c) : '';
    if (!PREVIEW && !force && sig === noticeSig) return;
    noticeSig = sig;
    if (!c.enabled) { window.CBNotice.unmount(); return; }
    if (!PREVIEW && !c.everyTime) {
      try { if (localStorage.getItem('cb_notice_seen') === sig) return; } catch (e) {}
    }
    if (!window.CBNotice.mount(c)) return;
    if (!PREVIEW && !c.everyTime) {
      try { localStorage.setItem('cb_notice_seen', sig); } catch (e) {}
    }
  }

  async function init() {
    // 预览模式：后台 iframe 通过 postMessage 注入当前草稿，实时预览公开端效果
    if (PREVIEW) {
      window.addEventListener('message', function (e) {
        if (e.data && e.data.type === 'cb-preview' && e.data.content) {
          content = e.data.content;
          paint();
          syncUpdateNotice(true);
        }
      });
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'cb-preview-ready' }, '*');
      }
      return;
    }
    // 恢复上次停留的栏目（同一使用会话内有效：从外部快捷网站返回 / 更新刷新后会停在原处；
    // 全新进入 App 则没有记录，默认落在「文章」首页）
    try {
      const savedTab = sessionStorage.getItem('cb_active_tab');
      if (savedTab === 'article' || savedTab === 'tech' || savedTab === 'about') tab = savedTab;
    } catch (e) {}
    // 扫码「下载引导」链接进入时，强制切到「关于」页并聚焦安装区（优先于上面的恢复）
    try { if (new URLSearchParams(location.search).get('to') === 'install') tab = 'about'; } catch (e) {}

    // 注册 SW（不 await，避免阻塞首屏）+ 自动更新：新版本就绪即接管并刷新一次，安卓/桌面皆适用
    if ('serviceWorker' in navigator) {
      let refreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', function () {
        if (refreshing) return;        // 防止 reload 循环
        refreshing = true;
        try { sessionStorage.setItem('cb_updated_toast', '1'); } catch (e) {} // 标记：本次刷新来自更新
        location.reload();
      });
      // 注册 URL 带 &v= 版本号：每次部署脚本地址都不同，浏览器必须重新下载 SW，
      // 不再依赖对 sw.js 的 HTTP 缓存复用，从而「一次刷新就生效」，杜绝反复刷新才更新的卡顿。
      navigator.serviceWorker.register('sw.js?sharecode=LXZ6WX2ERL&v=140').then(function (reg) {
        if (!reg) return;
        // 主动触发一次更新检查（register 本身也会检查，这里再兜一层，缩短检测时延）
        if (reg.update) { try { reg.update(); } catch (e) {} }
        // 若已有一个 waiting 的新版本，立即让它接管
        if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        // 监听后续新版本安装完成
        reg.addEventListener('updatefound', function () {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', function () {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              installing.postMessage({ type: 'SKIP_WAITING' });
            }
          });
        });
      }).catch(function () {});
      // 更新部署后刷新时，弹一次「已更新最新版本」小气泡。
      // v99：直接调用，不再挂在 serviceWorker.ready 上——安卓 standalone/WebView 下
      // ready 可能迟迟不 resolve，导致刷新标记写了却永远读不到、气泡漏弹。
      // fetchSwVer() 自己走网络（pv=1 已被 SW 放行），无需等 SW 就绪。
      maybeShowUpdateToast();
    }
    const cached = CBStore.getCached();
    if (cached) { content = cached; paint(); }            // 缓存优先：即时渲染
    CBStore.fetchContent({
      onUpdate: function (fresh) { content = fresh; paint(); syncUpdateNotice(); }
    }).then(function (fresh) {
      if (!cached) { content = fresh; paint(); }          // 首访无缓存才在此首次绘制
      syncUpdateNotice();
    });
    // 首屏绘制后，后台静默预载工具引擎（不阻塞首屏）；这样点开小工具时通常已就绪、零等待
    ensureTools();
    handleInstall();
    bindPullRefresh();   // v121：顶部下拉刷新（内容 + 界面同步）
  }

  // v102：底部导航水滴高亮——把 .nav-thumb 滑到选中项并做水滴形变
  function moveNavThumb(animate) {
    const nav = $('#bottomNav'), thumb = $('#navThumb');
    if (!nav || !thumb) return;
    const active = nav.querySelector('.nav-item.active');
    if (!active) return;
    const oldLeft = parseFloat(thumb.style.getPropertyValue('--nx')) || 0;
    const newLeft = active.offsetLeft;
    // v104：记录形变方向——向右切时水滴右侧先伸出、左侧拖尾，向左切反之
    thumb.classList.toggle('to-right', newLeft >= oldLeft);
    thumb.classList.toggle('to-left', newLeft < oldLeft);
    thumb.style.width = active.offsetWidth + 'px';
    thumb.style.setProperty('--nx', newLeft + 'px');
    if (animate) { thumb.classList.remove('drop'); void thumb.offsetWidth; thumb.classList.add('drop'); }
  }

  // v115：预览端已换成与公开端一致的底部玻璃导航（.nav-item），两套页面统一走这里。
  // 保留 #previewTabs .tab 兼容旧缓存的预览页，不影响新 UI。
  function allNavButtons() {
    const a = Array.prototype.slice.call(document.querySelectorAll('.nav-item'));
    const b = Array.prototype.slice.call(document.querySelectorAll('#previewTabs .tab[data-tab]'));
    return a.concat(b);
  }
  let sameTabBusy = false;
  function bindTabs() {
    allNavButtons().forEach(function (b) {
      b.addEventListener('click', function () {
        const sameTab = (tab === b.dataset.tab);
        allNavButtons().forEach(function (x) { x.classList.remove('active'); });
        b.classList.add('active');
        tab = b.dataset.tab;
        try { sessionStorage.setItem('cb_active_tab', tab); } catch (e) {}
        moveNavThumb(!sameTab);       // 水滴移动到点击的导航键（同栏目不播形变）
        if (!sameTab) { b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop'); }
        clearGlobalSearch();      // 切栏目退出搜索态
        // v139：重复点当前栏目不重建 DOM，杜绝卡片入场动画与展开态置顶栏反复重播；
        // 只平滑回顶并静默同步内容，有变化才以「无动画」方式重绘。
        if (sameTab) {
          window.scrollTo({ top: 0, behavior: 'smooth' });
          if (window.CBStore && CBStore.pullRefresh && !sameTabBusy) {
            sameTabBusy = true;
            CBStore.pullRefresh({ onUpdate: function (fresh) { content = fresh; } })
              .then(function (res) {
                if (res && res.changed) {
                  const m = $('#main');
                  if (m) m.classList.add('no-enter-anim');
                  paint();
                  if (m) requestAnimationFrame(function () { m.classList.remove('no-enter-anim'); });
                  toast('内容已更新');
                }
              })
              .catch(function () {})
              .finally(function () { sameTabBusy = false; });
          }
          return;
        }
        render();
      });
    });
    window.addEventListener('resize', function () { moveNavThumb(false); });
  }

  // 让底部栏「选中态」与当前 tab 同步（用于刷新 / 恢复会话后高亮正确栏目）
  function syncTabs() {
    allNavButtons().forEach(function (x) {
      x.classList.toggle('active', x.dataset.tab === tab);
    });
    moveNavThumb(false);
  }

  function render() {
    const main = $('#main');
    syncSearchVisibility();   // v102：关于页隐藏搜索框
    if (gSearchKw) { renderGlobalSearch(main); return; }  // 全局搜索态：覆盖当前栏目
    if (tab === 'article') renderList(main, 'article', '最新文章');
    else if (tab === 'tech') renderTech(main);
    else renderAbout(main);
  }

  // ==================== v102 全局搜索 ====================
  // 顶部固定搜索框：检索文章（全部栏目）+ 快捷站点 + 黑科技小工具，命中关键词高亮。
  let gSearchKw = '';
  function syncSearchVisibility() {
    const box = $('#topSearch');
    if (box) box.style.display = (tab === 'about') ? 'none' : '';
  }
  function clearGlobalSearch() {
    gSearchKw = '';
    const inp = $('#globalSearch');
    if (inp) inp.value = '';
    const clr = $('#globalSearchClear');
    if (clr) clr.style.display = 'none';
  }
  function bindGlobalSearch() {
    const inp = $('#globalSearch'), clr = $('#globalSearchClear');
    if (!inp) return;
    inp.addEventListener('input', function () {
      gSearchKw = inp.value.trim();
      if (clr) clr.style.display = inp.value ? '' : 'none';
      if (tab === 'about') { tab = 'article'; syncTabs(); }
      render();
    });
    if (clr) clr.addEventListener('click', function () { clearGlobalSearch(); render(); });
  }
  // 关键词高亮：先转义文本，再把命中的关键词包进 <mark>（大小写不敏感）
  function hlKw(text, kw) {
    const s = esc(text == null ? '' : String(text));
    if (!kw) return s;
    const ek = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    try { return s.replace(new RegExp('(' + ek + ')', 'ig'), '<mark class="hl">$1</mark>'); }
    catch (e) { return s; }
  }
  function gLinkHit(kw, groups) {
    const cfgLinks = (content.config && content.config.links) || [];
    const all = cfgLinks.concat(localLinks().map(function (l) { const o = Object.assign({}, l); o.__local = true; return o; }));
    return all.filter(function (l) {
      const g = groups.find(function (x) { return x.id === l.groupId; });
      // v103：不检索网址，只匹配名称/介绍/分组名。私密网址不因关键词命中而暴露。
      const hay = [l.title, l.description, g && g.name].join(' ').toLowerCase();
      return hay.indexOf(kw) !== -1;
    });
  }
  function gToolHit(kw) {
    let cfg = (content.config && content.config.tools);
    if (!Array.isArray(cfg) || !cfg.length) cfg = (window.CBTools ? CBTools.engines() : []).map(function (e) { return { id: 't_' + e.id, name: e.name, engine: e.id, enabled: true }; });
    return cfg.filter(function (t) { return t.enabled !== false && String(t.name || '').toLowerCase().indexOf(kw) !== -1; });
  }
  function renderGlobalSearch(main) {
    const kw = gSearchKw.toLowerCase();
    const groups = ((content.config && content.config.linkGroups) || []).concat(localGroups());
    const posts = (content.posts || []).concat(localPosts()).filter(function (p) { return matchPost(p, kw); });
    const links = gLinkHit(kw, groups);
    const tools = gToolHit(kw);
    const total = posts.length + links.length + tools.length;
    let html = '<div class="search-sum">找到 <b>' + total + '</b> 条与「' + esc(gSearchKw) + '」相关的内容</div>';
    if (!total) {
      html += '<div class="empty">没有匹配的内容，换个关键词试试</div>';
      main.innerHTML = html;
      return;
    }
    if (posts.length) {
      html += '<div class="section-title">文章 · ' + posts.length + '</div>';
      html += posts.map(function (p) {
        return '<div class="card sr-item" data-srpost="' + esc(p.id) + '"><div class="card-body">'
          + '<div class="card-title">' + hlKw(p.title, kw) + '</div>'
          + '<p class="card-desc">' + hlKw(p.summary || '', kw) + '</p></div></div>';
      }).join('');
    }
    if (links.length) {
      html += '<div class="section-title">快捷站点 · ' + links.length + '</div>';
      html += links.map(function (l) {
        const g = groups.find(function (x) { return x.id === l.groupId; });
        // v103：复刻公开端卡片样式（带图标），网址遵循后台 showUrl 开关，未勾选展示的一律不外泄
        const ic = l.icon ? '<div class="link-ic-wrap"><img class="link-ic" src="' + esc(l.icon) + '" alt=""/></div>' : '';
        return '<div class="card sr-item" data-srlink="' + esc(l.id) + '">'
          + ic
          + '<div class="card-body">'
          + '<div class="card-title">' + hlKw(l.title, kw) + '</div>'
          + '<p class="card-desc">' + hlKw(l.description || '', kw) + '</p>'
          + (g ? '<p class="card-desc">' + hlKw(g.name, kw) + '</p>' : '')
          + (l.showUrl !== false ? '<p class="card-desc sr-url">' + hlKw(l.url || '', kw) + '</p>' : '')
          + '</div></div>';
      }).join('');
    }
    if (tools.length) {
      html += '<div class="section-title">黑科技小工具 · ' + tools.length + '</div>';
      html += '<div class="tools-tiles">' + tools.map(function (t) {
        return '<div class="tool-tile" data-srtool="' + esc(t.id) + '">' + hlKw(t.name, kw) + '</div>';
      }).join('') + '</div>';
    }
    main.innerHTML = html;
    bindSearchResults(main, groups, tools);
  }
  function bindSearchResults(main, groups, tools) {
    main.querySelectorAll('[data-srpost]').forEach(function (c) {
      c.addEventListener('click', function () { openDetail(c.dataset.srpost); });
    });
    main.querySelectorAll('[data-srlink]').forEach(function (c) {
      c.addEventListener('click', function () {
        const l = gLinkHit(gSearchKw.toLowerCase(), groups).find(function (x) { return x.id === c.dataset.srlink; });
        if (!l) return;
        const safeUrl = /^https?:\/\//i.test(l.url || '') ? l.url : '#';
        const g = groups.find(function (x) { return x.id === l.groupId; });
        const inWatch = !!g && /影视|视频|tv|电影|追剧|影视合集|影音/i.test(g.name || '');
        if (inWatch) location.href = 'watch.html?url=' + encodeURIComponent(safeUrl) + '&name=' + encodeURIComponent(l.title || '影视');
        else window.open(safeUrl, '_blank', 'noopener,noreferrer');
      });
    });
    main.querySelectorAll('[data-srtool]').forEach(function (c) {
      c.addEventListener('click', function () {
        const t = tools.find(function (x) { return x.id === c.dataset.srtool; });
        if (t) openTool(t);
      });
    });
  }

  // === 列表搜索 / 置顶折叠：状态与辅助 ===
  const searchState = {};   // 各分类的搜索关键词
  // v118：置顶展开状态按栏目独立记忆；默认展开由后台 config.pinDefaultOpen 决定
  // （文章栏默认收起为单行，黑科技栏默认展开，与用户习惯一致）。用户点击后仅在本会话记住。
  const pinnedOpenState = {};
  function pinDefaultOpen(category) {
    const d = ((content && content.config) || {}).pinDefaultOpen || {};
    if (typeof d[category] === 'boolean') return d[category];
    return category === 'tech';   // 未配置：文章收起、黑科技展开
  }
  function getPinnedOpen(category) {
    return typeof pinnedOpenState[category] === 'boolean'
      ? pinnedOpenState[category] : pinDefaultOpen(category);
  }

  // 按关键词匹配：主题(分类)/标题/摘要/正文/标签
  function matchPost(p, kw) {
    const hay = [p.title, p.summary, p.content, p.category, (p.tags || []).join(' ')].join(' ').toLowerCase();
    return hay.indexOf(kw) !== -1;
  }
  // 将一大段正文自动分段为气泡数组（用于文章「聊天界面模式」）：
  // 先按空行/换行切成段落，再对长段落按句末标点切句，避免单气泡过长。
  function segmentToBubbles(text) {
    text = String(text == null ? '' : text);
    if (!text.trim()) return [];
    const out = [];
    const paras = text.split(/\n\s*\n/).map(function (s) { return s.trim(); }).filter(Boolean);
    (paras.length ? paras : [text.trim()]).forEach(function (para) {
      let buf = '';
      for (let i = 0; i < para.length; i++) {
        const ch = para[i];
        buf += ch;
        if ('。！？!?；;…'.indexOf(ch) >= 0) { out.push(buf.trim()); buf = ''; }
      }
      if (buf.trim()) out.push(buf.trim());
    });
    return out.length ? out : [text.trim()];
  }
  // ===== 社区式信息流卡片（参考图1）=====
  function postAuthor(p) {
    const cfg = content.config || {};
    const au = cfg.author || {};
    const ad = cfg.articleDisplay || {};
    return {
      name: p.authorName || au.name || '内容盒子',
      avatar: p.authorAvatar || cfg.icon || '',
      badge: p.authorBadge || ad.badge || '资深成员',
      level: p.authorLevel || '6',
      sub: p.authorSub || ad.sub || '楼主 · PC端',
      source: p.source || ad.source || '来自内容盒子'
    };
  }
  function postImages(p) {
    if (Array.isArray(p.images) && p.images.length) return p.images.filter(Boolean);
    return p.cover ? [p.cover] : [];
  }
  function fmtShortDate(s) {
    const d = new Date(s);
    if (isNaN(+d)) return String(s || '').slice(5, 10);
    return String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function postExcerpt(p, len) {
    let t = p.summary || CBStore.stripRich(p.contentHtml || '') || p.content || '';
    t = String(t).replace(/\s+/g, ' ').trim();
    len = len || 66;
    return t.length > len ? t.slice(0, len) + '…' : t;
  }
  function feedCardHtml(p) {
    const a = postAuthor(p);
    const imgs = postImages(p);
    const land = p.coverShape === 'landscape';
    const newFlag = isPostNew(p) ? '<span class="post-new-flag">新</span>' : '';
    const del = p.__local ? '<button class="link-del" data-pdel="' + esc(p.id) + '">删除</button>' : '';
    const avatar = a.avatar
      ? '<img class="feed-avatar" src="' + esc(a.avatar) + '" alt=""/>'
      : '<div class="feed-avatar feed-avatar-def">' + esc(String(a.name).slice(0, 1)) + '</div>';
    const top = '<div class="feed-top">' + avatar
      + '<div class="feed-who"><div class="feed-name">' + esc(a.name)
      + '<span class="feed-badge">' + esc(a.badge) + '</span>'
      + '<span class="feed-level">' + esc(a.level) + '</span>'
      + (p.__local ? '<span class="link-local-badge">本地</span>' : '') + '</div>'
      + '<div class="feed-sub">' + esc(a.sub) + '</div></div>'
      + '<button class="feed-more" aria-label="更多">···</button></div>';
    const excerpt = postExcerpt(p);
    const copy = '<div class="feed-copy"><div class="feed-title">' + esc(p.title) + newFlag + del + '</div>'
      + (excerpt ? '<div class="feed-text">' + esc(excerpt) + '</div>' : '') + '</div>';
    let media = '';
    if (imgs.length) {
      if (land && imgs.length === 1) {
        media = '<div class="feed-media wide"><img src="' + esc(imgs[0]) + '" alt="" loading="lazy"/></div>';
      } else if (imgs.length === 1) {
        media = '<div class="feed-media side"><img src="' + esc(imgs[0]) + '" alt="" loading="lazy"/></div>';
      } else {
        media = '<div class="feed-imgs g' + Math.min(imgs.length, 4) + '">'
          + imgs.slice(0, 4).map(function (u) { return '<img src="' + esc(u) + '" alt="" loading="lazy"/>'; }).join('')
          + (imgs.length > 4 ? '<span class="feed-more-img">+' + (imgs.length - 4) + '</span>' : '') + '</div>';
      }
    }
    const side = media.indexOf('feed-media side') >= 0;
    const main = '<div class="feed-main' + (side ? ' side' : '') + '">' + copy + media + '</div>';
    const foot = '<div class="feed-foot"><span class="feed-date">' + esc(fmtShortDate(p.updatedAt)) + ' · ' + esc(a.source) + '</span></div>';
    return '<div class="card feed-card" data-id="' + esc(p.id) + '">' + top + main + foot + '</div>';
  }
  function cardsHtml(list, category) {
    return list.map(function (p) { return feedCardHtml(p); }).join('');
  }
  // 列表主体（不含搜索栏与本地发帖入口）：有搜索词则过滤，否则分置顶折叠卡 + 普通列表
  function listInnerHtml(category, all, title) {
    const kw = (searchState[category] || '').trim().toLowerCase();
    let html = '<div class="section-title">' + title + '</div>';
    if (kw) {
      const matched = all.filter(function (p) { return matchPost(p, kw); });
      html += matched.length ? cardsHtml(matched, category) : '<div class="empty">没有匹配的内容</div>';
      return html;
    }
    const pinned = all.filter(function (p) { return p.pinned; });
    const others = all.filter(function (p) { return !p.pinned; });
    const pinOpen = getPinnedOpen(category);
    if (pinned.length) {
      const multi = pinned.length > 1;
      // v119：置顶更新提示与其他内容统一为「新」字胶囊，不再用小红点
      const anyNew = pinned.some(isPostNew);
      html += '<div class="pin-bar' + (pinOpen ? ' open' : '') + '" id="pinBar">'
        + '<div class="pin-bar-main" id="pinBarMain" data-id="' + esc(pinned[0].id) + '"' + (multi ? ' data-multi="1"' : '') + '>'
        + '<span class="pin-tag">置顶</span><span class="pin-title">' + esc(pinned[0].title) + '</span>'
        + (anyNew ? '<span class="post-new-flag pin-new" id="pinDotBar">新</span>' : '')
        + (multi ? '<span class="pin-caret-btn" data-pin-toggle aria-label="展开或收起置顶"><span class="pin-caret"></span></span>' : '') + '</div>'
        // v139：展开面板只列其余置顶，首条已是顶部主条，不再重复；顶部主条可直接点进内容
        + (multi ? '<div class="pin-panel" id="pinPanel">' + pinned.slice(1).map(function (p) {
          return '<div class="pin-row" data-id="' + esc(p.id) + '"><span class="pin-tag">置顶</span>'
            + '<span class="pin-row-title">' + esc(p.title) + '</span>'
            + (isPostNew(p) ? '<span class="post-new-flag pin-new">新</span>' : '') + '</div>';
        }).join('') + '</div>' : '')
        + '</div>';
    }
    // v118：有置顶栏时下方不再显示「还没有内容」空状态——置顶帖本身就是内容，
    // 全收起后直接把下面的工具模块贴上来，不要再空出一大块提示。
    html += others.length ? cardsHtml(others, category)
      : (pinned.length ? '' : '<div class="empty">还没有内容，去后台添加吧</div>');
    return html;
  }
  function refreshListBody(main, category) {
    const wrap = main.querySelector('#postListWrap');
    if (!wrap) return;
    const all = CBStore.publicPosts(content, category).concat(localPostsAll());
    const title = category === 'article' ? '最新文章' : '黑科技 · 文章';
    wrap.innerHTML = listInnerHtml(category, all, title);
    bindCards(main);
    bindPinnedToggle(main, category);
  }
  function bindSearch(main, category) {
    const input = main.querySelector('#postSearch');
    if (!input) return;
    input.addEventListener('input', function () {
      searchState[category] = input.value;
      refreshListBody(main, category);
    });
  }
  function bindPinnedToggle(main, category) {
    const bar = main.querySelector('#pinBar');
    if (!bar) return;
    const head = main.querySelector('#pinBarMain');
    const panel = bar.querySelector('#pinPanel');
    // v113：展开/收起只切样式 + 改 panel 高度，不重建列表 DOM——
    // 下方卡片被 panel 高度变化平滑推开（弹动），且不会重播入场动画、不闪一下。
    // v139：instant=true 时先禁过渡再设高度，避免重绘后「已展开」状态还从 0 弹开一次。
    function applyOpen(open, instant) {
      pinnedOpenState[category] = open;
      if (instant) bar.classList.add('no-anim');
      bar.classList.toggle('open', open);
      if (panel) {
        if (open) panel.style.maxHeight = panel.scrollHeight + 'px';
        else panel.style.maxHeight = '0px';
      }
      if (instant) {
        if (panel) void panel.offsetHeight;
        bar.classList.remove('no-anim');
      }
    }
    if (getPinnedOpen(category) && panel) applyOpen(true, true);
    // 小三角独立热区负责展开/收起；顶部主条点击直接进入首条置顶内容
    const toggle = bar.querySelector('[data-pin-toggle]');
    if (toggle) toggle.addEventListener('click', function (e) {
      e.stopPropagation();
      applyOpen(!getPinnedOpen(category));
    });
    if (head) head.addEventListener('click', function () { openDetail(head.dataset.id); });
    bar.querySelectorAll('.pin-row').forEach(function (row) {
      row.addEventListener('click', function () { openDetail(row.dataset.id); });
    });
  }
  function bindCards(main) {
    main.querySelectorAll('.card[data-id]').forEach(function (c) {
      c.addEventListener('click', function () { openDetail(c.dataset.id); });
    });
    main.querySelectorAll('.feed-more').forEach(function (b) {
      b.addEventListener('click', function (e) { e.stopPropagation(); toast('更多操作即将开放'); });
    });
    main.querySelectorAll('[data-pdel]').forEach(function (b) {
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        dropLocalPost(b.dataset.pdel);
        toast('已删除本机内容');
        render();
      });
    });
  }

  function renderList(main, category, title, extraHtml, bannerAboveHtml) {
    const all = CBStore.publicPosts(content, category).concat(localPostsAll());
    const kw = (searchState[category] || '').trim().toLowerCase();
    // v102：列表内局部搜索框已移除，统一用顶部全局搜索（覆盖文章/工具/快捷站点）
    // v113：横幅可置于置顶栏上方（bannerAboveHtml）——放在 #postListWrap 之前，
    //       置顶栏是列表内第一块，所以横幅会出现在它上面；下方模式仍走 extraHtml。
    let html = ((!kw && bannerAboveHtml) || '') + '<div id="postListWrap">' + listInnerHtml(category, all, title) + '</div>';
    // 非文章分类（黑科技）在无搜索词时追加工具/链接区；有搜索词则只显示匹配文章
    if (extraHtml && !kw) html += extraHtml;
    if (category === 'article') html += localPostComposerHtml();
    main.innerHTML = html;
    bindSearch(main, category);
    bindCards(main);
    bindPinnedToggle(main, category);
    bindLocalPostComposer();   // 修复：该函数此前已定义却未调用，导致文章列表底部「＋ 本地」点不开
  }

  // 隐蔽的本地发帖表单（与后台发帖字段一致：标题/分类/摘要/正文/封面/置顶）
  function localPostComposerHtml() {
    let open = false;
    try { open = localStorage.getItem('cb_local_post_open') === '1'; } catch (e) {}
    return '<div class="local-post-box" id="localPostBox">'
      + '<button class="local-post-trigger' + (open ? '' : ' closed') + '" id="localPostTrigger">＋ 本地</button>'
      + '<div class="local-post-body" id="localPostBody"' + (open ? '' : ' style="display:none"') + '>'
      + '<div class="field"><label>标题</label><input type="text" id="po_title" placeholder="文章标题"/></div>'
      + '<div class="field"><label>分类</label><select id="po_cat" class="link-group-sel"><option value="article">文章</option><option value="tech">黑科技</option></select></div>'
      + '<div class="field"><label>摘要</label><input type="text" id="po_sum" placeholder="一句话摘要（可选）"/></div>'
      + '<div class="field"><label>正文（支持换行）</label><textarea id="po_content" placeholder="正文内容…"></textarea></div>'
      + '<div class="field"><label>封面图（可选）</label><input type="file" id="po_cover" accept="image/*"/><img class="cover-preview" id="po_cover_prev" style="display:none"/></div>'
      + '<div class="field"><label>封面展示方式</label><div class="seg" id="po_shape">'
      + '<button type="button" data-v="square" class="active">⬜ 正方形</button>'
      + '<button type="button" data-v="landscape">▭ 横屏宽幅（红框）</button></div></div>'
      + '<div class="checkbox-row"><input type="checkbox" id="po_pinned"/><label for="po_pinned">置顶（显示在该分类顶部）</label></div>'
      + '<div class="row"><button class="btn" id="po_save">保存到本机</button></div>'
      + '<p class="local-tip">仅保存在这台设备的浏览器里，以后更新发布内容不会覆盖；换设备/清缓存会丢失。</p>'
      + '</div></div>';
  }

  function bindLocalPostComposer() {
    const box = $('#localPostBox');
    if (!box) return;
    const trigger = $('#localPostTrigger'), body = $('#localPostBody');
    trigger.addEventListener('click', function () {
      const willOpen = body.style.display === 'none';
      body.style.display = willOpen ? '' : 'none';
      trigger.classList.toggle('closed', !willOpen);
      try { localStorage.setItem('cb_local_post_open', willOpen ? '1' : '0'); } catch (e) {}
    });
    const ipt = $('#po_cover'), prev = $('#po_cover_prev');
    let coverData = '';
    let shapeData = 'square';
    const shapeSeg = $('#po_shape');
    if (shapeSeg) {
      shapeSeg.querySelectorAll('button').forEach(function (b) {
        b.addEventListener('click', function () {
          shapeData = b.dataset.v;
          shapeSeg.querySelectorAll('button').forEach(function (x) { x.classList.remove('active'); });
          b.classList.add('active');
        });
      });
    }
    ipt.addEventListener('change', async function () {
      const f = ipt.files && ipt.files[0];
      if (!f) return;
      try {
        coverData = await CBStore.fileToResizedDataURL(f);
        prev.src = coverData; prev.style.display = '';
      } catch (e) {}
    });
    $('#po_save').addEventListener('click', function () {
      const title = $('#po_title').value.trim();
      if (!title) { toast('标题不能为空'); return; }
      const now = new Date().toISOString();
      const arr = localPosts();
      arr.push({
        id: 'lp_' + CBStore.uid(),
        title: title,
        category: $('#po_cat').value,
        summary: $('#po_sum').value.trim(),
        content: $('#po_content').value,
        cover: coverData,
        coverShape: shapeData,
        pinned: $('#po_pinned').checked,
        createdAt: now, updatedAt: now
      });
      setLocalPosts(arr);
      toast('已保存到本机');
      try { localStorage.setItem('cb_local_post_open', '1'); } catch (e) {}
      render();
    });
  }

  // ===== 本地快捷方式：只存本机 localStorage，后台发布更新不会覆盖 =====
  const LK_KEY = 'cb_local_links';
  const LG_KEY = 'cb_local_groups';
  const LO_KEY = 'cb_local_open';
  const LP_KEY = 'cb_local_posts';
  function localLinks() {
    try { return JSON.parse(localStorage.getItem(LK_KEY) || '[]') || []; } catch (e) { return []; }
  }
  function localGroups() {
    try { return JSON.parse(localStorage.getItem(LG_KEY) || '[]') || []; } catch (e) { return []; }
  }
  function setLocalLinks(a) { try { localStorage.setItem(LK_KEY, JSON.stringify(a)); } catch (e) {} }
  function setLocalGroups(a) { try { localStorage.setItem(LG_KEY, JSON.stringify(a)); } catch (e) {} }
  function dropLocalLink(id) { setLocalLinks(localLinks().filter(function (x) { return x.id !== id; })); }
  // 本地文章：仅存本机，后台发布/覆盖 content.json 不影响
  function localPosts() {
    try { return JSON.parse(localStorage.getItem(LP_KEY) || '[]') || []; } catch (e) { return []; }
  }
  function localPostsAll() {
    return localPosts().map(function (p) { const o = Object.assign({}, p); o.__local = true; return o; });
  }
  function setLocalPosts(a) { try { localStorage.setItem(LP_KEY, JSON.stringify(a)); } catch (e) {} }
  function dropLocalPost(id) { setLocalPosts(localPosts().filter(function (x) { return x.id !== id; })); }

  // ===== 顶部横幅轮播：自动循环播放的横版卡片，点击跳转链接（黑科技栏顶部）=====
  let _bannerTimer = null;        // 自动播放定时器（重绘前统一清理，避免多次 render 叠加多个定时器）
  let _bannerIdx = 0;             // 当前显示的卡片下标

  function bannerHtml() {
    const b = (content.config && content.config.banner) || {};
    if (b.enabled === false) return '';
    const items = (b.items || []).filter(function (it) { return it && it.image; });
    if (!items.length) return '';
    const slides = items.map(function (it, i) {
      const url = /^https?:\/\//i.test(it.url || '') ? it.url : '';
      const tag = url ? 'a' : 'div';
      const href = url ? ' href="' + esc(url) + '" target="_blank" rel="noopener noreferrer"' : '';
      const cap = (it.title || it.desc)
        ? '<div class="bn-cap"><div class="bn-cap-t">' + esc(it.title || '') + '</div>'
          + (it.desc ? '<div class="bn-cap-d">' + esc(it.desc) + '</div>' : '') + '</div>'
        : '';
      return '<' + tag + ' class="bn-slide' + (i === 0 ? ' active' : '') + '"' + href + ' data-bn="' + i + '">'
        + '<img class="bn-img" src="' + esc(it.image) + '" alt="' + esc(it.title || '') + '"/>' + cap
        + '</' + tag + '>';
    }).join('');
    const dots = items.length > 1
      ? '<div class="bn-dots">' + items.map(function (_, i) { return '<span class="bn-dot' + (i === 0 ? ' active' : '') + '" data-bdot="' + i + '"></span>'; }).join('') + '</div>'
      : '';
    return '<div class="bn-wrap" id="bnWrap"><div class="bn-viewport"><div class="bn-track" id="bnTrack">' + slides + '</div>'
      + dots + '</div></div>';
  }

  function bindBanner(main) {
    if (_bannerTimer) { clearInterval(_bannerTimer); _bannerTimer = null; }
    const wrap = $('#bnWrap', main);
    if (!wrap) return;
    const track = $('#bnTrack', wrap);
    const slides = track ? track.querySelectorAll('.bn-slide') : [];
    const total = slides.length;
    if (!track || total < 1) return;
    const b = (content.config && content.config.banner) || {};
    const interval = Math.max(1200, parseInt(b.interval, 10) || 3500);
    _bannerIdx = 0;

    function go(i) {
      _bannerIdx = ((i % total) + total) % total;
      track.classList.remove('dragging'); // 恢复过渡，平滑吸附到目标卡片
      track.style.transform = 'translateX(-' + (_bannerIdx * 100) + '%)';
      slides.forEach(function (s, k) { s.classList.toggle('active', k === _bannerIdx); });
      wrap.querySelectorAll('.bn-dot').forEach(function (d, k) { d.classList.toggle('active', k === _bannerIdx); });
    }
    function play() { if (total > 1 && !_bannerTimer) _bannerTimer = setInterval(function () { go(_bannerIdx + 1); }, interval); }
    function stop() { if (_bannerTimer) { clearInterval(_bannerTimer); _bannerTimer = null; } }

    wrap.querySelectorAll('.bn-dot').forEach(function (d) {
      d.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); stop(); go(parseInt(d.dataset.bdot, 10) || 0); play(); });
    });

    // 手机左右手势：手指移动时卡片实时跟手，松手按位移/速度吸附到相邻卡片
    let sx = 0, sy = 0, lx = 0, lt = 0, vx = 0;
    let dragging = false, horizontal = false, moved = false, suppressClick = false, basePx = 0, W = 0;

    wrap.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1 || total < 2) return;
      const t = e.touches[0];
      sx = lx = t.clientX; sy = t.clientY; lt = Date.now(); vx = 0;
      dragging = true; horizontal = false; moved = false;
      W = wrap.clientWidth || 1;
      basePx = -_bannerIdx * W; // 当前卡片在像素坐标下的位置，与百分比 transform 等价
      stop();
    }, { passive: true });

    wrap.addEventListener('touchmove', function (e) {
      if (!dragging || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - sx, dy = t.clientY - sy;
      if (!horizontal) {
        if (Math.abs(dx) < 8 || Math.abs(dx) <= Math.abs(dy)) return; // 纵向滚动交给页面
        horizontal = true;
        track.classList.add('dragging'); // 关掉过渡，让卡片跟着手指走
      }
      e.preventDefault();
      moved = true;
      const now = Date.now();
      if (now > lt) { vx = (t.clientX - lx) / (now - lt); lx = t.clientX; lt = now; }
      let off = dx;
      if ((_bannerIdx === 0 && dx > 0) || (_bannerIdx === total - 1 && dx < 0)) off = dx * 0.32; // 首尾橡皮筋阻尼
      track.style.transform = 'translate3d(' + (basePx + off) + 'px,0,0)';
    }, { passive: false });

    function finish(e) {
      if (!dragging) return;
      dragging = false;
      const wasHorizontal = horizontal;
      horizontal = false;
      if (!wasHorizontal) { play(); return; }
      const endX = e.changedTouches && e.changedTouches[0] ? e.changedTouches[0].clientX : sx;
      const dx = endX - sx;
      const far = Math.abs(dx) > W * 0.18 || Math.abs(dx) > 55;
      const fast = Math.abs(vx) > 0.35 && Math.abs(dx) > 18; // 快速轻扫也算切换
      suppressClick = moved; // 拖过就吞掉随后的 click，避免误跳链接
      go((far || fast) ? _bannerIdx + (dx < 0 ? 1 : -1) : _bannerIdx);
      play();
    }
    wrap.addEventListener('touchend', finish, { passive: true });
    wrap.addEventListener('touchcancel', function () {
      if (!dragging) return;
      dragging = false; horizontal = false;
      go(_bannerIdx);
      play();
    }, { passive: true });
    wrap.addEventListener('click', function (e) {
      if (suppressClick) { suppressClick = false; e.preventDefault(); e.stopPropagation(); }
    }, true);

    // 卡片被点跳走前先停掉定时器，避免后台空转
    wrap.querySelectorAll('a.bn-slide').forEach(function (a) {
      a.addEventListener('click', function () { stop(); });
    });
    play();
  }

  let techToolsCfg = [];   // 供 bindTechExtra 的磁贴点击查找工具配置

  // 黑科技栏的「工具集合 / 链接分组 / 小工具 / 本地快捷方式」区（不含文章列表），供搜索栏接入
  function techExtraHtml() {
    const showTools = (content.config && content.config.showTools !== false);
    let toolsCfg = (content.config && content.config.tools);
    if (!Array.isArray(toolsCfg) || !toolsCfg.length) {
      // 兜底：配置文件缺 tools 时，默认展示全部内置工具，避免误隐藏
      toolsCfg = (window.CBTools ? CBTools.engines() : []).map(function (e, i) {
        return { id: 't_' + e.id, name: e.name, engine: e.id, enabled: true, order: i + 1 };
      });
    }
    techToolsCfg = toolsCfg;
    // 公开配置里的链接 + 本机自己添加的链接，合并后一起展示
    const cfgLinks = (content.config && content.config.links) || [];
    const cfgGroups = (content.config && content.config.linkGroups) || [];
    const myGroups = localGroups();
    const myLinks = localLinks().map(function (l) { const o = Object.assign({}, l); o.__local = true; return o; });
    const links = cfgLinks.concat(myLinks);
    const groups = cfgGroups.concat(myGroups);
    let html = '';
    function linkCard(lk, grid) {
      const safeUrl = /^https?:\/\//i.test(lk.url || '') ? lk.url : '#';
      const ic = lk.icon
        ? '<img class="link-ic" src="' + esc(lk.icon) + '" alt=""/>'
        : (grid ? '<span class="link-ic-ph">🔗</span>' : '');
      const badge = lk.__local ? '<span class="link-local-badge">本地</span>' : '';
      const del = lk.__local ? '<button class="link-del" data-lid="' + esc(lk.id) + '">删除</button>' : '';
      // 影视类分组（影视/视频/TV 等）：走应用内观看页，支持横屏全屏，避免跳外部后无法控制全屏方向
      const inWatch = (function () {
        const g = groups.find(function (x) { return x.id === lk.groupId; });
        return !!g && /影视|视频|tv|电影|追剧|影视合集|影音/i.test(g.name || '');
      })();
      const href = inWatch ? ('watch.html?url=' + encodeURIComponent(safeUrl) + '&name=' + encodeURIComponent(lk.title || '影视')) : safeUrl;
      const linkAttr = inWatch ? '' : ' target="_blank" rel="noopener noreferrer"';
      const openFlag = grid ? '' : '<span class="pin-flag">打开 ↗</span>';
      return '<a class="card link-item' + (grid ? ' link-tile' : '') + '" href="' + esc(href) + '"' + linkAttr + '>'
        + (ic ? '<div class="link-ic-wrap">' + ic + '</div>' : '')
        + '<div class="card-body">'
        + '<div class="card-title">' + esc(lk.title) + badge + '</div>'
        + (lk.description ? '<p class="card-desc">' + esc(lk.description) + '</p>' : '')
        + (lk.showUrl !== false ? '<p class="card-desc' + (grid ? ' link-tile-url' : '') + '">' + esc(lk.url) + '</p>' : '') + '</div>'
        + '<div class="row link-tile-row" style="flex:none;align-items:center;gap:8px">' + del + openFlag + '</div></a>';
    }
    // 合集折叠块：默认展开；点击标题头展开/收拢，状态存 localStorage 记忆
    // v140：站点分组改为两列网格卡片 + emoji/副标题分组头，折叠与本地/影视逻辑保持不变
    function groupBlock(gid, gname, items, g) {
      let collapsed = false;
      try { collapsed = localStorage.getItem('cb_grp_' + gid) === '1'; } catch (e) {}
      const emo = (g && g.emoji) || '🔗';
      const sub = (g && g.subtitle) || '';
      return '<div class="link-group link-group-grid" data-gid="' + esc(gid) + '">'
        + '<div class="link-group-head' + (collapsed ? ' closed' : '') + '">'
        + '<span class="lg-emoji">' + esc(emo) + '</span>'
        + '<span class="link-group-title">' + esc(gname) + '</span>'
        + (sub ? '<span class="lg-sub">' + esc(sub) + '</span>' : '')
        + '<span class="link-group-count">' + items.length + '</span>'
        + '<span class="link-group-arrow">▼</span></div>'
        + '<div class="link-group-body"' + (collapsed ? ' style="display:none"' : '') + '>'
        + '<div class="link-tiles">' + items.map(function (l) { return linkCard(l, true); }).join('') + '</div>'
        + '</div></div>';
    }
    if (links.length) {
      html += '<div class="section-title">🔥 热门工具集合</div>';
      if (groups.length) {
        const sorted = groups.slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
        sorted.forEach(function (g) {
          const gl = links.filter(function (l) { return l.groupId === g.id; })
            .sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
          if (gl.length) html += groupBlock(g.id, g.name, gl, g);
        });
        const ungr = links.filter(function (l) {
          return !l.groupId || !groups.some(function (g) { return g.id === l.groupId; });
        }).sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
        if (ungr.length) html += groupBlock('other', '其他站点', ungr, { emoji: '🔗', subtitle: '更多常用入口' });
      } else {
        const flat = links.slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0); })
          .map(function (l) { return linkCard(l, true); }).join('');
        html += '<div class="link-tiles">' + flat + '</div>';
      }
    }
    // 小工具区块：移到黑科技栏底部，默认收起；展开为两列磁贴网格（点磁贴弹窗打开工具，保持页面整洁）
    if (showTools && toolsCfg.length) {
      let tc = true;
      try { tc = localStorage.getItem('cb_grp_tools') !== '0'; } catch (e) {}
      const enabledTools = toolsCfg.filter(function (t) { return t.enabled !== false; });
      const tiles = enabledTools.map(function (t) {
        return '<div class="tool-tile" data-tool="' + esc(t.id) + '">' + esc(t.name) + '</div>';
      }).join('');
      html += '<div class="link-group" data-gid="tools">'
        + '<div class="link-group-head' + (tc ? ' closed' : '') + '">'
        + '<span class="link-group-title">黑科技 · 小工具</span>'
        + '<span class="link-group-count">' + enabledTools.length + '</span>'
        + '<span class="link-group-arrow">▼</span></div>'
        + '<div class="link-group-body"' + (tc ? ' style="display:none"' : '') + '>'
        + '<div id="toolsRoot" class="tools-tiles">' + tiles + '</div>'
        + '</div></div>';
    }
    // 黑科技栏最底部：本地快捷方式入口（默认折叠，点标题展开）
    html += localEntryHtml(groups);
    return html;
  }

  function bindTechExtra(main) {
    bindLocalBox();
    // 合集折叠交互
    main.querySelectorAll('.link-group-head').forEach(function (h) {
      h.addEventListener('click', function () {
        const grp = h.closest('.link-group');
        const body = grp.querySelector('.link-group-body');
        const willOpen = body.style.display === 'none';
        body.style.display = willOpen ? '' : 'none';
        h.classList.toggle('closed', !willOpen);
        try { localStorage.setItem('cb_grp_' + grp.dataset.gid, willOpen ? '0' : '1'); } catch (e) {}
      });
    });
    // 小工具磁贴：点击在弹窗里打开该工具（保持黑科技栏整洁，避免长列表扎堆）
    main.querySelectorAll('.tool-tile').forEach(function (tile) {
      tile.addEventListener('click', function () {
        const cfg = techToolsCfg.find(function (t) { return t.id === tile.dataset.tool; });
        if (cfg) openTool(cfg);
      });
    });
    // 本地链接卡片上的「删除」按钮（阻止默认导航与冒泡，避免同时打开网址）
    main.querySelectorAll('.link-del').forEach(function (b) {
      b.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        dropLocalLink(b.dataset.lid);
        render();
      });
    });
  }

  // 【v100】影视站点点击前预热：进入黑科技栏时提前解析 DNS + 建立 TLS 连接，
  // 用户点开 watch.html 后 iframe 直接取数据，省掉「点击后才建连」的几百毫秒空等。
  // 只预热影视类分组的站点（走 watch.html 的那些），普通外链不预热、不浪费资源。
  let watchPreconnected = false;
  function preconnectWatchSites() {
    if (watchPreconnected) return;
    watchPreconnected = true;
    try {
      const groups = (content.config && content.config.linkGroups) || [];
      const links = (content.config && content.config.links) || [];
      const origins = new Set();
      links.forEach(function (l) {
        const g = groups.find(function (x) { return x.id === l.groupId; });
        if (!g || !/影视|视频|tv|电影|追剧|影视合集|影音/i.test(g.name || '')) return;
        if (!/^https?:\/\//i.test(l.url || '')) return;
        try { origins.add(new URL(l.url).origin); } catch (e) {}
      });
      origins.forEach(function (o) {
        const pre = document.createElement('link');
        pre.rel = 'preconnect';
        pre.href = o;
        document.head.appendChild(pre);
        const dns = document.createElement('link');
        dns.rel = 'dns-prefetch';
        dns.href = o;
        document.head.appendChild(dns);
      });
    } catch (e) {}
  }

  function renderTech(main) {
    preconnectWatchSites(); // v100：影视站点域名提前建连，点击后秒进
    // v113：横幅位置由后台 banner.position 控制——
    //   above（默认，新样式）：横幅在置顶栏上方；below（原位置）：横幅在文章列表下方、工具区上方。
    const bp = (content.config && content.config.banner && content.config.banner.position) || 'above';
    const banner = bannerHtml();
    if (bp === 'below') {
      renderList(main, 'tech', '黑科技 · 文章', banner + techExtraHtml());
    } else {
      renderList(main, 'tech', '黑科技 · 文章', techExtraHtml(), banner);
    }
    bindTechExtra(main);
    bindBanner(main); // 顶部横幅轮播：自动播放 / 圆点 / 跟手手势
  }

  // 本地快捷方式入口块：低调的小字入口 + 折叠面板（后台「网址快捷方式」同款字段：名称/网址/介绍/图标/合集）
  function localEntryHtml(allGroups) {
    let open = false;
    try { open = localStorage.getItem(LO_KEY) === '1'; } catch (e) {}
    const opts = (allGroups || []).map(function (g) {
      return '<option value="' + esc(g.id) + '">' + esc(g.name) + '</option>';
    }).join('');
    const mine = localLinks();
    let rows = mine.length ? '' : '<div class="empty">还没有本地快捷方式</div>';
    mine.forEach(function (l) {
      rows += '<div class="local-row">'
        + (l.icon ? '<img class="local-row-ic" src="' + esc(l.icon) + '" alt=""/>' : '<div class="local-row-ic"></div>')
        + '<div class="local-row-main"><div class="local-row-title">' + esc(l.title) + '</div>'
        + '<div class="local-row-url">' + esc(l.url) + '</div></div>'
        + '<button class="mini-btn" data-ldel="' + esc(l.id) + '">删除</button></div>';
    });
    return '<div class="local-box" id="localBox">'
      + '<div class="local-head' + (open ? '' : ' closed') + '" id="localHead">'
      + '<span>＋ 本地快捷方式</span>'
      + '<span class="local-count">' + mine.length + '</span>'
      + '<span class="local-arrow">▼</span></div>'
      + '<div class="local-body" id="localBody"' + (open ? '' : ' style="display:none"') + '>'
      + '<p class="local-tip">仅保存在这台设备上（不上传、不进后台），以后更新发布内容也不会被覆盖；换设备/清缓存会丢失。</p>'
      + '<div class="field"><label>名称</label><input type="text" id="lo_title" placeholder="如：我的博客"/></div>'
      + '<div class="field"><label>网址（需以 http:// 或 https:// 开头）</label><input type="text" id="lo_url" placeholder="https://..."/></div>'
      + '<div class="field"><label>链接介绍（可选）</label><input type="text" id="lo_desc" placeholder="一句话描述这个链接"/></div>'
      + '<div class="field"><label>图标（可选，建议 256×256）</label><input type="file" id="lo_icon" accept="image/*"/>'
      + '<img class="cover-preview" id="lo_icon_prev" style="display:none"/></div>'
      + '<div class="field"><label>加入合集</label><select id="lo_group" class="link-group-sel">'
      + '<option value="">（不分组）</option>' + opts + '<option value="__new">＋ 新建合集…</option></select>'
      + '<input type="text" id="lo_gname" placeholder="新合集名称" style="display:none;margin-top:8px"/></div>'
      + '<div class="row"><button class="btn" id="lo_add">添加到本机</button></div>'
      + '<div class="local-list">' + rows + '</div>'
      + '</div></div>';
  }

  function bindLocalBox() {
    const head = $('#localHead');
    if (!head) return;
    const body = $('#localBody');
    head.addEventListener('click', function () {
      const willOpen = body.style.display === 'none';
      body.style.display = willOpen ? '' : 'none';
      head.classList.toggle('closed', !willOpen);
      try { localStorage.setItem(LO_KEY, willOpen ? '1' : '0'); } catch (e) {}
    });
    const gsel = $('#lo_group'), gname = $('#lo_gname');
    gsel.addEventListener('change', function () {
      gname.style.display = (gsel.value === '__new') ? '' : 'none';
    });
    const ipt = $('#lo_icon'), prev = $('#lo_icon_prev');
    let iconData = '';
    ipt.addEventListener('change', async function () {
      const f = ipt.files && ipt.files[0];
      if (!f) return;
      try {
        iconData = await CBStore.fileToResizedDataURL(f, 256, 0.9);
        prev.src = iconData;
        prev.style.display = '';
      } catch (e) {}
    });
    $('#lo_add').addEventListener('click', function () {
      const title = $('#lo_title').value.trim();
      const url = $('#lo_url').value.trim();
      if (!title || !/^https?:\/\//i.test(url)) { toast('请填写名称，且网址以 http:// 或 https:// 开头'); return; }
      let gid = gsel.value;
      if (gid === '__new') {
        const nm = gname.value.trim();
        if (!nm) { toast('请填写新合集名称'); return; }
        const gs = localGroups();
        const g = { id: 'lg_' + CBStore.uid(), name: nm, order: gs.length + 1 };
        gs.push(g);
        setLocalGroups(gs);
        gid = g.id;
      }
      const arr = localLinks();
      arr.push({
        id: 'll_' + CBStore.uid(), title: title, url: url,
        description: $('#lo_desc').value.trim(), icon: iconData, groupId: gid || ''
      });
      setLocalLinks(arr);
      toast('已添加到本机');
      try { localStorage.setItem(LO_KEY, '1'); } catch (e) {}
      render();
    });
    document.querySelectorAll('[data-ldel]').forEach(function (b) {
      b.addEventListener('click', function () {
        dropLocalLink(b.dataset.ldel);
        toast('已删除');
        render();
      });
    });
  }

  function renderAbout(main) {
    const author = (content.config && content.config.author) || { name: '作者', intro: '这里是关于作者的介绍，可在后台「站点设置」里编辑。' };
    // 「关于本应用」说明：后台可自定义，未填则用默认文案
    const aboutAppText = (content.config && content.config.aboutApp)
      ? escNl(content.config.aboutApp)
      : '这是一个可安装到手机的 PWA 内容 App。联网更新内容并重新打开即可同步，无需云端账号。';
    // 说明全文展示（.card-desc 只显示两行，这里用 .about-text 完整换行显示）
    // 公开端外观主题切换开关（放在「关于」页最上方）：读取用户本机选择，未选则跟随后台默认
    const baseTheme = (content.config && content.config.theme) || {};
    const swDark = (userDimChoice() === null) ? !!baseTheme.dimMode : userDimChoice();
    const themeSwHtml = '<div class="theme-sw-card">'
      + '<div class="ts-row">'
      + '<span class="ts-ic">🎨</span>'
      + '<span class="ts-label">外观主题</span>'
      + '<span class="ts-mode" id="tsMode">' + (swDark ? '暗调' : '浅色') + '</span>'
      + '<label class="switch"><input type="checkbox" id="themeToggle"' + (swDark ? ' checked' : '') + '><span class="slider"></span></label>'
      + '</div>'
      + '<p class="ts-tip">选「暗调」即套用后台已调好的暗调参数；选择会记住在本机</p>'
      + '</div>';
    main.innerHTML = themeSwHtml
      + '<div class="tool"><h3>关于本应用</h3>'
      + '<div class="about-text">' + aboutAppText + '</div></div>'
      + '<button class="author-entry" id="authorEntry">作者：' + esc(author.name || '酷白.Abai') + '</button>'
      + '<div class="author-panel" id="authorPanel" style="display:none">'
      + '<div class="author-card">'
      + '<div class="author-name">' + esc(author.name || '作者') + '</div>'
      + '<div class="author-intro">' + escNl(author.intro || '') + '</div>'
      + '<a class="admin-mini" href="admin.html?key=nebadmin2026">Hi</a>'
      + '</div></div>';
    $('#authorEntry').addEventListener('click', function () {
      const p = $('#authorPanel');
      p.style.display = (p.style.display === 'none') ? 'block' : 'none';
    });

    // 安装 APP 区块（关于页底部）：美化布局 + 文案可后台自定义
    const apkUrl = (content.config && content.config.apkUrl) || '';
    const isWx = /micromessenger/i.test(navigator.userAgent);   // 微信内置浏览器无法直下 apk
    const isIOS = !isWx && /iphone|ipad|ipod/i.test(navigator.userAgent);  // iOS 不支持直下 apk，需「添加到主屏幕」
    // 是否运行在原生 App 内嵌的 WebView 中（如 ToAPP 打包的 APK、微信/QQ 内置浏览器等）。
    // 依据：标准 Android WebView 的 UA 必含 "; wv)" 标记，而普通手机浏览器（Chrome/Safari）无此标记。
    // 在 WebView 内隐藏「下载 APK」入口，消除「APK 内诱导下载 APK」的闭环，降低应用商店安全扫描误报。
    const isWebView = /;\s*wv\)/.test(navigator.userAgent);
    const installText = (content.config && content.config.installText)
      ? escNl(content.config.installText)
      : '手机浏览器打开本页，点上方按钮即可安装到主屏；若已配置 APK 链接，可直接下载安装包，离线也能用。';
    const subText = isWebView
      ? '你正在 App 内使用本应用，内容已自动同步，无需再次安装。'
      : (isIOS
        ? '苹果设备无需下载安装包，用 Safari 打开本页后「添加到主屏幕」，即可像 App 一样使用。'
        : installText);
    const wxTip = isWx
      ? '<div class="wx-tip">⚠️ 微信内不支持直接下载安装包，请点击右上角 <b>···</b> → <b>在浏览器中打开</b>，再点「一键安装」即可下载。</div>'
      : '';
    const iosTip = isIOS
      ? '<div class="ios-tip">🍎 苹果设备暂不支持下载安装包。请用 <b>Safari</b> 打开本页 → 点底部「分享」图标 → <b>添加到主屏幕</b>，即可像 App 一样使用。</div>'
      : '';
    // WebView 内不渲染「下载 APK」按钮与二维码（避免被应用商店判定为 APK 内诱导下载），改为提示已安装
    const installBtnLabel = isIOS ? '➕ 添加到主屏幕' : '📲 一键安装';
    const installActions = isWebView
      ? '<div class="install-actions"><div class="inapp-tip">✅ 你已在 App 内打开，无需重复安装</div></div>'
      : '<div class="install-actions"><button class="btn install-app-btn" id="installAppBtn">' + installBtnLabel + '</button></div>'
        + '<div class="qr-wrap"><div class="qr" id="aboutQr"></div>'
        + '<p class="card-desc" style="text-align:center;font-size:12px;margin:8px 0 0">手机扫码在浏览器打开下载页</p></div>';
    let installHtml = '<div class="section-title">📲 安装 APP</div>'
      + '<div class="install-mini' + (isWx ? ' wx' : (isIOS ? ' ios' : '')) + '">'
      + '<div class="install-top"><div class="install-icon">📱</div>'
      + '<div class="install-head"><div class="install-name">安装到手机</div>'
      + '<div class="install-sub">' + subText + '</div></div></div>'
      + wxTip + iosTip
      + installActions
      + '</div>';
    main.insertAdjacentHTML('beforeend', installHtml);

    // 关于页底部：显示与部署 SW 同步的版本号（V + 数字，无多余文字）
    main.insertAdjacentHTML('beforeend', '<div class="app-version" id="appVersion">V…</div>');

    resolveAppVersion().then(function (v) {
      const el = $('#appVersion');
      if (el) el.textContent = 'V' + (swVersionNum(v) || '?');
    });

    if (!isWebView) {
      $('#installAppBtn').addEventListener('click', function () {
        // 51.la 埋点：一键安装意图（放在所有 return 分支之前，各端点击都记一次）
        try { if (window.LA && LA.track) LA.track('install_intent'); } catch (e) {}
        // 微信 / 苹果优先给对应引导；其余网页端一律跳后台配置的 apkUrl（现为引导页）。
        // 不能让 beforeinstallprompt 抢先触发 PWA 安装，否则点「一键安装」不会跳引导页。
        if (isWx) { toast('请点右上角 ··· 在浏览器中打开本页后再下载'); return; }
        if (isIOS) { showAddHomeGuide(); return; }
        // 【v79】跳引导页时直接「替换」当前内容界面（location.replace），不再把内容页
        // 留在历史栈里，按返回键回不到内容界面；已装到桌面的 PWA 则用系统浏览器新开
        // 独立下载页，避免引导页被套在内容 App 的界面里显示。
        if (apkUrl) {
          const standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
            || window.navigator.standalone === true;
          if (standalone) {
            const w = window.open(apkUrl, '_blank');
            if (!w) location.replace(apkUrl);   // 弹窗被拦截时兜底
          } else {
            location.replace(apkUrl);
          }
          return;
        }
        if (window.__installPrompt) { installNow(); return; }
        toast('请用浏览器菜单「安装 / 添加到主屏幕」');
      });
      // 二维码编码「下载引导页」：普通网页链接，不会被微信/QQ 等扫码工具拦截（之前直接用 .apk 直链会提示「停止访问」）
      // qrcode.js 已从首屏剥离，这里按需异步加载后再渲染（仅访问关于页时才拉取，不拖累首屏）
      // 二维码必须编码正式站点地址：后台 / 预览容器里 location.origin 可能是 127.0.0.1，扫出来是无效链接
      const aboutQrUrl = 'https://abai-6.app.workbuddy.host/?sharecode=LXZ6WX2ERL&to=install';
      ensureQrcode().then(function () {
        try {
          const qr = qrcode(0, 'M');
          qr.addData(aboutQrUrl);
          qr.make();
          const qe = $('#aboutQr');
          if (qe) qe.innerHTML = '<img src="' + qr.createDataURL(5, 2) + '" alt="qr"/>';
        } catch (e) {}
      }).catch(function () {});
      // 扫码引导进入时，聚焦安装区并轻微高亮，方便用户立即下载
      try {
        if (new URLSearchParams(location.search).get('to') === 'install') {
          setTimeout(function () {
            const b = $('#installAppBtn');
            if (b) { b.scrollIntoView({ behavior: 'smooth', block: 'center' }); b.classList.add('focus-pulse'); }
          }, 350);
        }
      } catch (e) {}
    }

    // 公开端外观主题开关：浅色 / 暗调 切换（暗调套用后台参数），选择记住在本机
    const tgl = $('#themeToggle');
    if (tgl) tgl.addEventListener('change', function () {
      const on = this.checked;
      try { localStorage.setItem('cb_user_dim', on ? '1' : '0'); } catch (e) {}
      applyEffectiveTheme();
      const m = $('#tsMode'); if (m) m.textContent = on ? '暗调' : '浅色';
    });
  }

  // 苹果设备「添加到主屏幕」引导弹层（iOS 不支持直接安装 APK，需 Safari 分享 → 添加到主屏幕）
  function showAddHomeGuide() {
    var mask = document.getElementById('iosGuideMask');
    if (!mask) {
      mask = document.createElement('div');
      mask.className = 'ios-guide-mask';
      mask.id = 'iosGuideMask';
      mask.innerHTML = '<div class="ios-guide-card">'
        + '<div class="ios-guide-title">📱 添加到主屏幕</div>'
        + '<div class="ios-guide-sub">苹果设备不支持直接安装安装包。按以下步骤把本应用添加到主屏幕，即可像 App 一样离线使用：</div>'
        + '<ol class="ios-guide-steps">'
        + '<li>点击 Safari 底部工具栏的 <b>分享</b> 图标（⬆️ 方框带向上箭头）</li>'
        + '<li>在弹出菜单中下滑，点击 <b>「添加到主屏幕」</b></li>'
        + '<li>点击右上角 <b>「添加」</b>，完成</li>'
        + '</ol>'
        + '<button class="ios-guide-close" id="iosGuideClose">我知道了</button></div>';
      document.body.appendChild(mask);
      mask.addEventListener('click', function (e) { if (e.target === mask) mask.classList.add('hide'); });
      var closeBtn = document.getElementById('iosGuideClose');
      if (closeBtn) closeBtn.onclick = function () { mask.classList.add('hide'); };
    }
    mask.classList.remove('hide');
  }

  function escNl(s) {
    return esc(s == null ? '' : s).replace(/\n/g, '<br>');
  }

  // 图文正文：优先用后台富文本 HTML，旧内容自动把纯文本排成公众号式段落
  function articleBodyHtml(p) {
    let html = p.contentHtml
      ? CBStore.sanitizeRich(p.contentHtml)
      : CBStore.plainToRich(p.content || p.summary || '');
    const extras = (Array.isArray(p.images) ? p.images : []).filter(function (u) { return u && u !== p.cover; });
    if (extras.length) {
      html += extras.map(function (u) { return '<p><img src="' + esc(u) + '" alt=""/></p>'; }).join('');
    }
    return html;
  }
  function openDetail(id) {
    const p = (content.posts || []).find(function (x) { return x.id === id; })
      || localPosts().find(function (x) { return x.id === id; });
    if (!p) return;
    markPostSeen(p);
    const cardEl = document.querySelector('.card[data-id="' + id + '"]');
    if (cardEl) { const f = cardEl.querySelector('.post-new-flag'); if (f) f.remove(); }
    // 点开置顶帖后清掉对应「新」标记：顶部主条 + 展开面板对应行（v139 不再重复首条）
    const bar = document.querySelector('#pinBar');
    if (bar) {
      const head = bar.querySelector('#pinBarMain');
      if (head && head.dataset.id === id) { const d = head.querySelector('.pin-new'); if (d) d.remove(); }
      const row = bar.querySelector('.pin-row[data-id="' + id + '"]');
      if (row) { const d = row.querySelector('.pin-new'); if (d) d.remove(); }
      const stillNew = Array.prototype.some.call(bar.querySelectorAll('.pin-bar-main, .pin-row'), function (r) {
        return r.querySelector('.pin-new');
      });
      if (!stillNew) { const bd = bar.querySelector('#pinDotBar'); if (bd) bd.remove(); }
    }
    const body = $('#ovBody');
    const land = p.coverShape === 'landscape' ? ' land' : '';
    if (p.displayMode === 'chat') {
      let segs = (Array.isArray(p.chatSegments) && p.chatSegments.length)
        ? p.chatSegments.slice()
        : segmentToBubbles(p.content || CBStore.stripRich(p.contentHtml || ''));
      if (p.chatBubbleOrder === 'reverse') segs = segs.slice().reverse();
      // v118：勾选「聊天用作者头像」时优先取作者头像，否则沿用封面图/站点图标
      const chatAvatarUrl = (p.chatUseAuthorAvatar && p.authorAvatar)
        ? p.authorAvatar
        : (p.cover || (content.config && content.config.icon) || '');
      const avatar = chatAvatarUrl
        ? '<img class="chat-av" src="' + esc(chatAvatarUrl) + '" alt=""/>'
        : '<div class="chat-av chat-av-def">🤖</div>';
      const bubbles = segs.map(function (s) {
        return '<div class="chat-row"><div class="chat-av-wrap">' + avatar + '</div>'
          + '<div class="chat-bubble">' + esc(s) + '</div></div>';
      }).join('');
      body.innerHTML = '<div class="chat-view">'
        + '<div class="chat-head">'
        + '<div class="chat-head-title">' + esc(p.title) + '</div>'
        + (p.summary ? '<div class="chat-head-key">🔑 ' + esc(p.summary) + '</div>' : '')
        + '<div class="chat-head-meta">' + (p.category === 'tech' ? '黑科技' : '文章') + ' · ' + fmtDate(p.updatedAt) + '</div>'
        + '</div>'
        + '<div class="chat-bubbles">' + bubbles + '</div>'
        + '</div>';
    } else {
      const a = postAuthor(p);
      const avatar = a.avatar
        ? '<img class="feed-avatar" src="' + esc(a.avatar) + '" alt=""/>'
        : '<div class="feed-avatar feed-avatar-def">' + esc(String(a.name).slice(0, 1)) + '</div>';
      const author = '<div class="article-author">' + avatar
        + '<div class="feed-who"><div class="feed-name">' + esc(a.name)
        + '<span class="feed-badge">' + esc(a.badge) + '</span>'
        + '<span class="feed-level">' + esc(a.level) + '</span></div>'
        + '<div class="feed-sub">' + esc(a.sub) + ' · ' + esc(fmtDate(p.updatedAt)) + '</div></div></div>'
      body.innerHTML = '<div class="article-view">'
        + (p.cover ? '<img class="article-cover' + land + '" src="' + esc(p.cover) + '" alt=""/>' : '')
        + '<h1 class="article-h1">' + esc(p.title) + '</h1>'
        + author
        + '<div class="article-rich">' + articleBodyHtml(p) + '</div>'
        + '</div>';
    }
    $('#overlay').classList.add('show');
    body.scrollTop = 0;
    // 压入一条历史：让手机/全屏模式按返回键时只关闭浮层，而不是退出 App
    if (!history.state || !history.state.ov) {
      history.pushState({ ov: 1 }, '');
    }
  }

  function closeDetail() {
    if ($('#overlay').classList.contains('show')) {
      $('#overlay').classList.remove('show');
      $('#ovBody').scrollTop = 0;
    }
  }

  // 小工具弹窗：点黑科技栏磁贴时在独立浮层里打开该工具（保持黑科技栏整洁）
  async function openTool(toolCfg) {
    const pop = $('#toolPop');
    if (!pop) return;
    $('#tpTitle').textContent = toolCfg.name || '工具';
    const body = $('#tpBody');
    body.innerHTML = '<p class="card-desc">加载中…</p>';
    pop.classList.add('show');
    $('#toolPopMask').classList.add('show');
    if (!history.state || !history.state.tm) history.pushState({ tm: 1 }, '');
    // 按需加载工具引擎（首屏已剥离，打开时才拉），二维码工具额外需要 qrcode.js
    await ensureTools();
    if (toolCfg.engine === 'qrcode') {
      try { await ensureScript('js/qrcode.js?sharecode=LXZ6WX2ERL'); } catch (e) {}
    }
    body.innerHTML = '';
    // 强制 enabled，避免被 CBTools.render 的过滤器吞掉导致空白
    const cfg = Object.assign({}, toolCfg, { enabled: true });
    if (window.CBTools) CBTools.render(body, [cfg]);
    else body.innerHTML = '<p class="card-desc">工具引擎加载失败</p>';
  }
  function closeToolModal() {
    const pop = $('#toolPop');
    if (pop) pop.classList.remove('show');
    const mask = $('#toolPopMask');
    if (mask) mask.classList.remove('show');
  }

  function handleInstall() {
    // 顶部安装横幅已按用户要求移除（浏览器每次触发 beforeinstallprompt 都会弹，太打扰）。
    // 这里仍捕获事件存到 window.__installPrompt：关于页的「一键安装」在没配 apkUrl 时
    // 需要靠它调用系统安装弹窗；只是不再显示任何横幅。
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredPrompt = e;
      window.__installPrompt = e;
    });
    window.addEventListener('appinstalled', function () { window.__installPrompt = null; });
  }

  async function installNow() {
    if (!window.__installPrompt) { toast('请用浏览器菜单「安装 / 添加到主屏幕」'); return; }
    window.__installPrompt.prompt();
    try { await window.__installPrompt.userChoice; } catch (e) {}
    window.__installPrompt = null;
  }

  // 顶部返回按钮：与系统返回键一致，优先回退历史（关闭浮层）而非退出
  const ovBack = $('#ovBack');
  if (ovBack) ovBack.addEventListener('click', function () {
    if (history.state && history.state.ov) history.back();
    else closeDetail();
  });
  // 小工具气泡关闭按钮：直接关闭，并补一次 history.back 回退浮层状态
  const tpClose = $('#tpClose');
  if (tpClose) tpClose.addEventListener('click', function () {
    closeToolModal();
    if (history.state && history.state.tm) history.back();
  });
  // 点击遮罩关闭气泡
  const toolPopMask = $('#toolPopMask');
  if (toolPopMask) toolPopMask.addEventListener('click', function () {
    closeToolModal();
    if (history.state && history.state.tm) history.back();
  });
  // 系统返回键 / 手势：若气泡打开则关闭，否则交给浏览器（退出）默认行为
  window.addEventListener('popstate', function () {
    if ($('#toolPop') && $('#toolPop').classList.contains('show')) { closeToolModal(); return; }
    if (history.state && history.state.ov) return; // 仍在文章浮层态，忽略
    closeDetail();
  });

  init();
})();

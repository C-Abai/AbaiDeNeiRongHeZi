(async function () {
  const $ = function (s, r) { return (r || document).querySelector(s); };
  const app = $('#app');
  let content = null;
  let pcEditMode = false; // PC 可视化编辑模式开关
  let pcePrevTheme = null; // 进入 PC 编辑前 html[data-theme]，退出时还原，避免暗调串色

  // ===== 后台实时预览：每次保存草稿自动推送到预览 iframe（公开端效果所见即所得）=====
  let previewOpen = false;
  let previewReady = false;
  // 包裹 saveDraft：任何后台保存（文章/设置/工具/链接）都会同步刷新预览；
  // 配置自动发布后静默推送到 GitHub。_skipAutoPub 供「仅存本机」等场景绕过发布。
  let _skipAutoPub = false;
  const _origSaveDraft = CBStore.saveDraft;
  CBStore.saveDraft = function (d) {
    _origSaveDraft(d);
    pushPreview();
    if (_skipAutoPub) return;
    if (ghAuto() && ghToken() && d) publishToGitHub(d, true).catch(function () {});
  };
  function saveLocalOnly(d) { _skipAutoPub = true; try { CBStore.saveDraft(d); } finally { _skipAutoPub = false; } }

  // ===== 后台自动发布到 GitHub（改完即同步到所有设备）=====
  // 令牌只存本机 localStorage，绝不上传到仓库 / 前端；仓库为公开只读数据源
  const GH_OWNER = 'C-Abai';
  const GH_REPO = 'AbaiDeNeiRongHeZi';
  const GH_BRANCH = 'main';
  const GH_PATH = 'content.json';
  const GH_RAW = 'https://raw.githubusercontent.com/' + GH_OWNER + '/' + GH_REPO + '/refs/heads/' + GH_BRANCH + '/' + GH_PATH;
  // 国内直连 raw.githubusercontent.com 常不可达，准备多条镜像兜底（数据源同为 GitHub 仓库，仅通道不同）
  const GH_RAW_FALLBACKS = [
    GH_RAW,
    'https://fastly.jsdelivr.net/gh/' + GH_OWNER + '/' + GH_REPO + '@' + GH_BRANCH + '/' + GH_PATH
  ];
  const GH_API = 'https://api.github.com/repos/' + GH_OWNER + '/' + GH_REPO + '/contents/' + GH_PATH;
  const GH_META_API = 'https://api.github.com/repos/' + GH_OWNER + '/' + GH_REPO + '/contents/meta.json';
  function ghToken() { try { return localStorage.getItem('cb_admin_gh_token') || ''; } catch (e) { return ''; } }
  function ghAuto() { try { return localStorage.getItem('cb_admin_gh_autopub') === '1'; } catch (e) { return false; } }
  function setGhToken(v) { try { v ? localStorage.setItem('cb_admin_gh_token', v) : localStorage.removeItem('cb_admin_gh_token'); } catch (e) {} }
  function setGhAuto(v) { try { localStorage.setItem('cb_admin_gh_autopub', v ? '1' : '0'); } catch (e) {} }
  let _publishing = false;
  let _pendingData = null;
  // 发布 content.json 后同步更新 GitHub 上 meta.json 的 contentHash。
  // 【v85 说明】公开端/引导页已改为每次启动后台无条件校验 GitHub 全量内容，
  // 不再依赖指纹比对；这一步仅为兼容仍缓存旧版 store.js 的访客而保留。
  // 失败也不阻断内容发布（catch 内静默忽略），所以「只覆盖 content.json」照样生效。
  async function emitPublishSignal(tok) {
    const headers = { 'Authorization': 'Bearer ' + tok, 'Accept': 'application/vnd.github+json' };
    try {
      const r = await fetchWithTimeout(GH_META_API + '?ref=' + GH_BRANCH + '&_h=' + Date.now(), { headers: headers, cache: 'no-store' }, 5000);
      if (!r.ok) return;
      const mm = await r.json();
      if (!mm || !mm.sha) return;
      let obj = {};
      try { obj = JSON.parse(decodeURIComponent(escape(atob((mm.content || '').replace(/\s/g, ''))))); } catch (e) { obj = {}; }
      obj.contentHash = 'pub' + Date.now().toString(36);
      const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(obj, null, 2))));
      await fetchWithTimeout(GH_META_API, {
        method: 'PUT',
        headers: Object.assign({}, headers, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ message: 'publish: 更新内容指纹', content: b64, sha: mm.sha, branch: GH_BRANCH })
      }, 6000);
    } catch (e) { /* 指纹更新失败不阻断内容发布 */ }
  }

  // 计算本次发布相对「线上旧内容」的新增/修改帖子，生成 deployMeta，使公开端精准标红
  function buildDeployMeta(prev, next) {
    const prevPosts = (prev && prev.posts) || [];
    const nextPosts = (next && next.posts) || [];
    const prevMap = {};
    prevPosts.forEach(function (p) { if (p && p.id) prevMap[p.id] = p; });
    const changedIds = [], unchangedIds = [];
    nextPosts.forEach(function (p) {
      if (!p || !p.id) return;
      const old = prevMap[p.id];
      let isChanged = true;
      if (old) {
        const a = Object.assign({}, old); delete a.deployMeta; delete a.__v;
        const b = Object.assign({}, p);  delete b.deployMeta; delete b.__v;
        isChanged = (JSON.stringify(a) !== JSON.stringify(b));
      }
      (isChanged ? changedIds : unchangedIds).push(p.id);
    });
    return { ts: String(Date.now()), changedIds: changedIds, unchangedIds: unchangedIds };
  }

  async function publishToGitHub(data, silent) {
    const tok = ghToken();
    if (!tok) { if (!silent) toast('未配置 GitHub 发布令牌'); return false; }
    if (_publishing) { _pendingData = data; return false; } // 合并连续保存：最后一份一定会再发一次
    _publishing = true;
    try {
      const head = await fetchWithTimeout(GH_API + '?ref=' + GH_BRANCH + '&_h=' + Date.now(), {
        headers: { 'Authorization': 'Bearer ' + tok, 'Accept': 'application/vnd.github+json' }, cache: 'no-store'
      }, 6000);
      if (!head.ok) { if (!silent) toast('获取文件信息失败：' + head.status); return false; }
      const meta = await head.json();
      // 解码线上旧内容，计算本次新增/修改的帖子，生成 deployMeta（公开端据此精准标红）
      let prevContent = null;
      try {
        const b64c = (meta.content || '').replace(/\s/g, '');
        prevContent = JSON.parse(decodeURIComponent(escape(atob(b64c))));
      } catch (e) { prevContent = null; }
      data.deployMeta = buildDeployMeta(prevContent, data);
      const body = JSON.stringify(data, null, 2);
      const b64 = btoa(unescape(encodeURIComponent(body)));
      const put = await fetchWithTimeout(GH_API, {
        method: 'PUT',
        headers: { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json', 'Accept': 'application/vnd.github+json' },
        body: JSON.stringify({ message: 'publish: 后台自动发布 content.json', content: b64, sha: meta.sha, branch: GH_BRANCH })
      }, 8000);
      if (!put.ok) { const err = await put.json().catch(function () { return {}; }); if (!silent) toast('发布失败：' + put.status + ' ' + (err.message || '')); return false; }
      await emitPublishSignal(tok);
      if (!silent) toast('✅ 已发布到 GitHub，所有设备重开即同步');
      return true;
    } catch (e) { if (!silent) toast('发布异常：' + (e && e.message || e)); return false; }
    finally {
      _publishing = false;
      if (_pendingData) { const d = _pendingData; _pendingData = null; publishToGitHub(d, true).catch(function () {}); }
    }
  }

  // 从 URL 取分享码，用于拉取线上最新内容时带上
  const SC = (function () { try { return new URLSearchParams(location.search).get('sharecode') || 'LXZ6WX2ERL'; } catch (e) { return 'LXZ6WX2ERL'; } })();

  // 带超时的 fetch：GitHub raw 跨境可能 20s+，绝不能让后台登录无限等待
  function fetchWithTimeout(url, opts, ms) {
    return new Promise(function (resolve, reject) {
      const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      const timer = setTimeout(function () { if (ctl) ctl.abort(); reject(new Error('timeout')); }, ms);
      const o = Object.assign({}, opts || {});
      if (ctl) o.signal = ctl.signal;
      fetch(url, o).then(function (r) { clearTimeout(timer); resolve(r); },
                         function (e) { clearTimeout(timer); reject(e); });
    });
  }

  function versionOf(d) {
    const a = (d && d.config && d.config.aboutApp) || '';
    const m = a.match(/v(\d+)/);
    return m ? m[1] : '?';
  }

  // 剔除草稿里「引擎已被删除」的死工具（如旧版 filelink 文件转直链）。
  // 以 CBTools.engines() 现有引擎清单为准；返回被剔除的条数，便于记录。
  function pruneDeadTools(d) {
    const tools = d && d.config && d.config.tools;
    if (!Array.isArray(tools)) return 0;
    const valid = (window.CBTools ? CBTools.engines() : []).map(function (e) { return e.id; });
    if (!valid.length) return 0; // 引擎清单未就绪时绝不删，避免误伤
    const kept = tools.filter(function (t) { return t && valid.indexOf(t.engine) > -1; });
    const removed = tools.length - kept.length;
    if (removed > 0) {
      d.config.tools = kept;
      kept.forEach(function (t, i) { t.order = i + 1; });
    }
    return removed;
  }

  // 当线上内容已更新（deployMeta.ts 更新）而本机草稿落后时，以线上内容为权威打底，
  // 仅补回「本机独有、线上没有」的新增项（帖子/链接/合集/工具），避免旧草稿覆盖新发布内容
  function rebaseDraft(pub, dft) {
    const out = JSON.parse(JSON.stringify(pub));
    const keepLocalOnly = function (pubArr, dftArr, key) {
      const local = (dftArr || []).filter(function (x) {
        return !(pubArr || []).some(function (y) { return y.id === x.id; });
      });
      return (pubArr || []).concat(local);
    };
    out.posts = keepLocalOnly(pub.posts, dft.posts, 'posts');
    out.config.links = keepLocalOnly(pub.config.links, dft.config.links, 'links');
    out.config.linkGroups = keepLocalOnly(pub.config.linkGroups, dft.config.linkGroups, 'linkGroups');
    out.config.tools = keepLocalOnly(pub.config.tools, dft.config.tools, 'tools');
    pruneDeadTools(out); // 剔除本机草稿补回的已删除工具（如 filelink），避免死工具复活
    // 主题：保留本机本地微调（若本机有），否则用线上；其余 config 字段本机独有也补回
    out.config.theme = (dft.config && dft.config.theme) || (pub.config && pub.config.theme);
    Object.keys(dft.config || {}).forEach(function (k) {
      if (['links', 'linkGroups', 'tools', 'theme'].indexOf(k) > -1) return;
      if (out.config[k] === undefined) out.config[k] = dft.config[k];
    });
    return out;
  }
  function pushPreview() {
    if (!previewOpen || !previewReady) return;
    const f = document.getElementById('previewFrame');
    if (f && f.contentWindow) f.contentWindow.postMessage({ type: 'cb-preview', content: content }, '*');
  }
  // 监听预览 iframe 就绪信号，就绪后立即推送当前草稿
  window.addEventListener('message', function (e) {
    if (e.data && e.data.type === 'cb-preview-ready') { previewReady = true; pushPreview(); }
  });
  function ensurePreviewOverlay() {
    if (document.getElementById('previewOverlay')) return;
    const ov = document.createElement('div');
    ov.id = 'previewOverlay';
    ov.className = 'preview-overlay';
    ov.innerHTML = '<div class="preview-bar">'
      + '<span class="preview-title">👁 预览 · 公开端效果（草稿实时同步，未发布）</span>'
      + '<div class="preview-actions"><button class="btn ghost" id="previewRefresh">🔄 刷新</button>'
      + '<button class="btn ghost" id="previewClose">✕ 关闭</button></div></div>'
      + '<iframe id="previewFrame" class="preview-frame" src=""></iframe>';
    document.body.appendChild(ov);
    document.getElementById('previewClose').onclick = closePreview;
    document.getElementById('previewRefresh').onclick = function () {
      previewReady = false;
      document.getElementById('previewFrame').src = 'preview.html?sharecode=LXZ6WX2ERL&preview=1&pv=v141';
    };
  }
  function openPreview() {
    ensurePreviewOverlay();
    previewOpen = true;
    previewReady = false;
    const ov = document.getElementById('previewOverlay');
    ov.classList.add('show');
    const f = document.getElementById('previewFrame');
    if (!f.src || f.src.indexOf('preview.html') < 0) {
      f.src = 'preview.html?sharecode=LXZ6WX2ERL&preview=1&pv=v141';
    }
  }
  function closePreview() {
    previewOpen = false;
    const ov = document.getElementById('previewOverlay');
    if (ov) ov.classList.remove('show');
  }

  // 后台门禁：仅在 URL 带正确 key 时加载，否则显示 404 并中止（公开端无入口）
  const ADMIN_KEY = 'nebadmin2026';
  // 正式站点根地址：后台可能在本地 / 预览容器（127.0.0.1:端口）里打开，
  // 对外链接一律用这个固定域名，绝不能用 location.origin 拼，否则显示/复制出去的是无效本地地址。
  const PUBLIC_ORIGIN = 'https://abai-6.app.workbuddy.host';
  // 已部署的引导页（兜底默认值，仅当用户未自行填写时填入后台输入框；可随时在后台修改）
  const DEFAULT_INSTALL_URL = PUBLIC_ORIGIN + '/guide.html?sharecode=LXZ6WX2ERL';
  if (new URLSearchParams(location.search).get('key') !== ADMIN_KEY) {
    app.innerHTML = '<div style="padding:80px 20px;text-align:center;color:#bbb;font-size:14px">404 · 页面不存在</div>';
    return;
  }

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
  // 与公开端一致：将正文自动分段为气泡数组（聊天界面模式）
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

  // 后台自身暗调开关：本机记忆；开启后后台界面套用后台调好的暗调参数（与公开端暗调一致）
  function getAdminDim() { try { return localStorage.getItem('cb_admin_dim') === '1'; } catch (e) { return false; } }
  function setAdminDim(v) { try { localStorage.setItem('cb_admin_dim', v ? '1' : '0'); } catch (e) {} }
  function applyAdminTheme() {
    const on = getAdminDim();
    const base = (content && content.config && content.config.theme) || {};
    const t = Object.assign({}, base);
    if (on) t.dimMode = true;                     // 强制套用暗调（后台自身开关，不影响公开端默认）
    CBStore.applyTheme(t, { skipDim: !on });
    // 双保险：后台自身暗调时确保拿到与公开端一致的 body.dim 视觉（壁纸蒙版 / 玻璃卡片 / 白字 / 亮绿按钮）
    document.body.classList.toggle('dim', on);
  }

  async function boot() { document.body.classList.toggle('admin-dark', getAdminDim()); showLogin(); }

  function showLogin() {
    app.innerHTML = '<div class="login-box"><h2>后台登录</h2><p>请输入管理员密码。</p>'
      + '<div class="field"><label>密码</label><input type="password" id="pw"/></div>'
      + '<button class="btn" id="loginBtn">登录</button>'
      + '<p class="login-hint">密码为固定口令，无法在界面上修改或重置；请勿将本后台链接转发给他人。</p></div>';
    $('#loginBtn').onclick = async function () {
      if (!(await CBStore.verifyPassword($('#pw').value))) { toast('密码错误'); return; }
      const btn = $('#loginBtn');
      if (btn) { btn.disabled = true; btn.textContent = '正在载入…'; }
      try { await enterAdmin(); }
      catch (e) {
        // 任何异常都保证能进后台，绝不把用户卡在登录页
        try { content = content || CBStore.loadDraft() || (await CBStore.fetchContent()); } catch (e2) {}
        if (content) { if (!content.config) content.config = {}; renderShell(); toast('已用本机数据进入后台'); }
        else if (btn) { btn.disabled = false; btn.textContent = '登录'; toast('载入失败，请重试'); }
      }
    };
  }

  function prepareContent() {
    if (!content.config) content.config = {};
    // 引导页默认值：关闭状态，内容留空（用户在后台「引导页」编辑并发布后再启用）
    if (!content.config.guide) content.config.guide = { enabled: false, title: '', subtitle: '', intro: '', apkUrl: '', buttonText: '立即下载安装', icon: '' };
    // 兜底：未填安装链接时默认指向引导页，避免一键安装变成直接下载 .apk
    if (!content.config.apkUrl) content.config.apkUrl = DEFAULT_INSTALL_URL;
    document.body.classList.toggle('admin-dark', getAdminDim());
    applyAdminTheme();
  }

  // 线上已发布内容 vs 本机草稿：草稿明显陈旧时以线上为权威打底，仅补回本机独有新增项
  function resolveContent(pub, draft) {
    if (!draft) return pub;
    const pubTs = (pub.deployMeta && pub.deployMeta.ts) || '';
    const dftTs = (draft.deployMeta && draft.deployMeta.ts) || '';
    const gPub = (pub.config && pub.config.guide) || {};
    const gDft = (draft.config && draft.config.guide) || {};
    const draftStale = (!gDft.enabled && !!gPub.enabled) || !(draft.config && draft.config.apkUrl);
    if (draftStale || (dftTs && pubTs && dftTs < pubTs)) return rebaseDraft(pub, draft);
    return draft;
  }

  async function enterAdmin() {
    // 【v79 登录零等待】旧版每次登录都无条件请求 GitHub raw 并等满 6 秒超时，
    // 这是「输入密码后转圈很久」的唯一原因。现在先用本机草稿/缓存立即把后台画出来（0ms），
    // 再后台静默用同域 content.json（带门禁 + 3s 超时）校正，全程不阻塞操作。
    const draft = CBStore.loadDraft();
    content = draft || CBStore.getCached() || CBStore.seed();
    prepareContent();
    renderShell();

    try {
      const r = await fetchWithTimeout(
        './content.json?sharecode=' + encodeURIComponent(SC) + '&pv=1&_h=' + Date.now(),
        { cache: 'no-store' }, 6000);
      if (!r.ok) return;
      const pub = await r.json();
      if (!pub || !pub.config) return;
      const next = resolveContent(pub, draft);
      if (JSON.stringify(next) === JSON.stringify(content)) return;
      const activeTab = document.querySelector('.admin-tabs .tab.active');
      const tabKey = (activeTab && activeTab.dataset.t) || 'posts';
      content = next;
      prepareContent();
      saveLocalOnly(content);  // 进入/校正后台绝不触发自动发布，避免旧草稿写回仓库
      // 只重绘当前面板，不重建 shell（避免重复绑定事件）；用户正在输入时不打断
      const ae = document.activeElement;
      const editing = ae && ae !== document.body && /INPUT|TEXTAREA|SELECT/.test(ae.tagName || '');
      if (!editing) renderPanel(tabKey);
      toast('已同步线上最新内容');
    } catch (e) { /* 超时 / 离线：沿用本机数据，不影响使用 */ }
  }

  /* ============================================================
     PC 可视化编辑模式
     在后台同一页面上下文运行，直接复用 openEditor / publishToGitHub /
     exportContent 等后台能力。文本写进 config.pcTexts，公开端 pc.js 读取。
     ============================================================ */
  const PC_TEXT_LABELS = {
    heroWelcome: '横幅欢迎语', heroSlogan: '横幅主标语', heroDesc: '横幅介绍文字',
    statPosts: '统计·内容', statLinks: '统计·站点', statPinned: '统计·置顶',
    secPinned: '置顶区标题', secPinnedDesc: '置顶区说明',
    secQuick: '快捷站点区标题', secQuickDesc: '快捷站点区说明',
    secLatest: '最新内容区标题', secLatestDesc: '最新内容区说明',
    viewAll: '查看全部按钮', anchorHome: '锚点·概览', anchorPinned: '锚点·置顶',
    anchorQuick: '锚点·快捷站点', anchorLatest: '锚点·最新内容',
    navHome: '导航·首页', navArticle: '导航·文章', navTech: '导航·工具影视',
    navFav: '导航·收藏', navAbout: '导航·关于', navBrowse: '导航分组名',
    brandSub: '品牌副标题', searchPlaceholder: '搜索框提示'
  };
  function pct(key) {
    const cfg = content.config || (content.config = {});
    const t = cfg.pcTexts || (cfg.pcTexts = {});
    const defs = {
      heroWelcome: '欢迎回来', heroSlogan: '一站式内容工具箱',
      heroDesc: '把常用文章、工具与影视站点收进同一个入口。<br>手机 App 与电脑两端内容实时同步，按区域整理，想找什么点顶部导航直达。',
      statPosts: '篇内容', statLinks: '快捷站点', statPinned: '置顶',
      secPinned: '置顶精选', secPinnedDesc: '最重要的内容，先看这里',
      secQuick: '快捷站点', secQuickDesc: '按用途分组，一点即达',
      secLatest: '最新内容', secLatestDesc: '按发布时间与置顶排序',
      viewAll: '查看全部 →', anchorHome: '概览', anchorPinned: '置顶精选',
      anchorQuick: '快捷站点', anchorLatest: '最新内容',
      navHome: '首页', navArticle: '文章', navTech: '工具 / 影视', navFav: '我的收藏', navAbout: '关于本站',
      navBrowse: '浏览', brandSub: 'PC · 宽屏版', searchPlaceholder: '搜索文章、工具、站点…'
    };
    return (t[key] != null && t[key] !== '') ? t[key] : defs[key];
  }

  // PC 广告位：只写进 config.ads，仅 pc.js 读取；手机端 app.js 完全不碰
  const PC_AD_DEFAULTS = {
    side: { icon: '📶', title: '大流量卡', desc: '19元/月 · 100G 通用', cta: '立即了解' },
    banner: { icon: '📶', title: '超大流量卡 · 19 元/月', desc: '100G 通用流量 · 不限速 · 可开热点 —— 此处为后期引流广告预留位', cta: '立即了解' },
    inline: { icon: '📶', title: '备用流量卡推荐', desc: '低月租大流量 · 随用随充 —— 内嵌广告位，可随时替换为任意推广内容', cta: '查看详情' }
  };
  const PC_AD_LABELS = { side: '侧栏小广告位', banner: '顶部横条广告位', inline: '底部内嵌广告位' };
  function adVal(key, field) {
    const a = ((content.config || {}).ads || {})[key] || {};
    return (a[field] != null && a[field] !== '') ? a[field] : (PC_AD_DEFAULTS[key] || {})[field];
  }
  function isImgSrc(s) {
    return /^(data:image\/|https?:\/\/|\.\.?\/|\/)/i.test(String(s || ''));
  }
  function adIconHTML(key) {
    const v = adVal(key, 'icon');
    return isImgSrc(v) ? '<img src="' + esc(v) + '" alt="">' : esc(v);
  }
  // 编辑态广告框：与公开端同位置同结构，虚线框提示可点击
  function pceAdHTML(key, variant) {
    const live = !!(((content.config || {}).ads || {})[key]);
    const badge = '<span class="pce-ad-badge">' + (live ? '推广中' : '广告位') + ' · 仅 PC · 点击编辑</span>';
    if (variant === 'side') {
      return '<div class="side-ad ad-slot pce-ad' + (live ? ' live' : '') + '" data-pce-ad="' + key + '" title="点击编辑：' + esc(PC_AD_LABELS[key]) + '">'
        + '<div class="ad-mini ad-icon">' + adIconHTML(key) + '</div>'
        + '<div class="side-ad-body">' + badge
        + '<div class="ad-t pce-ad-text" data-ad-field="title">' + esc(adVal(key, 'title')) + '</div>'
        + '<div class="ad-s pce-ad-text" data-ad-field="desc">' + esc(adVal(key, 'desc')) + '</div>'
        + '<button class="ad-btn pce-ad-text" data-ad-field="cta">' + esc(adVal(key, 'cta')) + '</button>'
        + '</div></div>';
    }
    const cls = variant === 'banner' ? 'ad-banner' : 'ad-inline';
    return '<div class="' + cls + ' ad-slot pce-ad' + (live ? ' live' : '') + '" data-pce-ad="' + key + '" title="点击编辑：' + esc(PC_AD_LABELS[key]) + '">'
      + badge
      + '<div class="ad-icon">' + adIconHTML(key) + '</div>'
      + '<div class="ad-copy"><h4 class="pce-ad-text" data-ad-field="title">' + esc(adVal(key, 'title')) + '</h4>'
      + '<p class="pce-ad-text" data-ad-field="desc">' + esc(adVal(key, 'desc')) + '</p></div>'
      + '<button class="ad-cta pce-ad-text" data-ad-field="cta">' + esc(adVal(key, 'cta')) + '</button>'
      + '</div>';
  }

  // 可编辑文本：虚线框，点一下变输入框，失焦即保存
  function edText(key, tag, cls) {
    const val = pct(key);
    return '<' + (tag || 'span') + ' class="pce-text ' + (cls || '') + '" data-pce-key="' + key + '" title="点击编辑：' + esc(PC_TEXT_LABELS[key] || key) + '">' + val + '</' + (tag || 'span') + '>';
  }

  function enterPCEdit() {
    pcEditMode = true;
    pcePrevTheme = document.documentElement.getAttribute('data-theme');
    // pc.css 的主题走 html[data-theme]，后台暗调走 body.admin-dark；
    // 不在这里同步，会出现「后台暗调 + PC 浅色变量」的半黑半白串色。
    document.documentElement.setAttribute('data-theme', (getAdminDim() || document.body.classList.contains('admin-dark')) ? 'dark' : 'light');
    // 样式表已在页面加载时预取（disabled），这里同步启用后再改 class / 渲染：
    // 同一个 JS 任务里完成，浏览器不会在中间画一帧「手机后台样式 + PC 结构」的错位画面。
    loadPcCss();
    document.body.classList.add('pc-edit-mode');
    renderPCEdit();
  }
  function exitPCEdit() {
    pcEditMode = false;
    document.body.classList.remove('pc-edit-mode');
    // 必须卸载 PC 样式，否则 pc.css 的 .card/.wrap/.app 会继续污染移动版后台布局
    unloadPcCss();
    if (pcePrevTheme == null) document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', pcePrevTheme);
    pcePrevTheme = null;
    closeModal();
    renderShell();
  }
  function setPcCssEnabled(on) {
    ['pcCssForEdit', 'pcEditCss'].forEach(function (id) {
      const el = document.getElementById(id);
      if (el) el.disabled = !on;
    });
  }
  function unloadPcCss() {
    setPcCssEnabled(false);
    // 兼容旧版本动态注入的残留节点（静态预取标签永远保留在 head）
    document.querySelectorAll('link[data-pce-dynamic="1"]').forEach(function (el) {
      if (el.parentNode) el.parentNode.removeChild(el);
    });
  }
  function loadPcCss() {
    if (document.getElementById('pcCssForEdit')) { setPcCssEnabled(true); return; }
    // 兜底：极端情况下静态标签缺失（例如旧缓存 HTML），仍走动态注入
    const l = document.createElement('link');
    l.id = 'pcCssForEdit'; l.rel = 'stylesheet'; l.dataset.pceDynamic = '1';
    l.href = 'css/pc.css?sharecode=LXZ6WX2ERL&pv=' + Date.now();
    document.head.appendChild(l);
    if (!document.getElementById('pcEditCss')) {
      const l2 = document.createElement('link');
      l2.id = 'pcEditCss'; l2.rel = 'stylesheet'; l2.dataset.pceDynamic = '1';
      l2.href = 'css/pc-edit.css?sharecode=LXZ6WX2ERL&pv=' + Date.now();
      document.head.appendChild(l2);
    }
  }

  function pceSave() {
    CBStore.saveDraft(content);
    toast('已保存（点「发布上线」推到所有设备）');
  }

  function renderPCEdit() {
    const cfg = content.config || (content.config = {});
    const posts = (content.posts || []).slice();
    const links = (cfg.links || []).slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
    const groups = (cfg.linkGroups || []).slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
    const pinned = posts.filter(function (p) { return p.pinned; });
    const author = cfg.author || {};
    const icon = cfg.icon || (cfg.guide && cfg.guide.icon) || 'splash-icon.jpg';
    const authorAv = author.avatar || author.avatarUrl || (posts[0] && posts[0].authorAvatar) || icon;

    let html = '<div class="pce-toolbar">'
      + '<span class="pce-brand">🖥 PC 编辑模式 <em>所见即所得</em></span>'
      + '<span class="pce-spacer"></span>'
      + '<span class="pce-status" id="pceStatus">改动自动存本机草稿</span>'
      + '<span class="pce-adbar"><b>📢 广告位</b>'
      + '<button class="btn ghost" data-pce-ad-open="side">侧栏小位</button>'
      + '<button class="btn ghost" data-pce-ad-open="banner">顶部横条</button>'
      + '<button class="btn ghost" data-pce-ad-open="inline">底部内嵌</button></span>'
      + '<button class="btn ghost" id="pceExit">返回后台</button>'
      + '<button class="btn ghost" id="pceExport">导出 content.json</button>'
      + '<button class="btn" id="pcePublish">🚀 发布上线</button>'
      + '</div>';

    html += '<div class="app pce-app">'
      + '<aside class="side expanded">'
      + '<div class="rail-head"><div class="brand-logo">' + (icon ? '<img src="' + esc(icon) + '" alt="">' : '') + '</div>'
      + '<div class="brand-text"><div class="brand-name">' + esc(cfg.siteTitle || '内容盒子') + '</div><div class="brand-sub">' + edText('brandSub') + '</div></div></div>'
      + '<div class="nav-label">' + edText('navBrowse') + '</div>'
      + '<nav class="nav">'
      + '<div class="nav-item"><span class="nt">' + edText('navHome') + '</span></div>'
      + '<div class="nav-item"><span class="nt">' + edText('navArticle') + '</span></div>'
      + '<div class="nav-item"><span class="nt">' + edText('navTech') + '</span></div>'
      + '<div class="nav-item"><span class="nt">' + edText('navFav') + '</span></div>'
      + '<div class="nav-item"><span class="nt">' + edText('navAbout') + '</span></div>'
      + '</nav>'
      + '<div class="side-spacer"></div>'
      + pceAdHTML('side', 'side')
      + '<div class="side-foot"><div class="avatar">' + (authorAv ? '<img src="' + esc(authorAv) + '" alt="">' : '酷') + '</div>'
      + '<div class="who"><b>' + esc(author.name || '作者') + '</b><small>可视化编辑中</small></div></div>'
      + '</aside>';

    html += '<main class="main"><div class="topbar">'
      + '<div class="crumb">PC 可视化编辑 <span>/ 内容首页</span></div>'
      + '<div class="search"><input placeholder="' + esc(pct('searchPlaceholder')) + '" data-pce-key="searchPlaceholder" disabled/>'
      + '<span class="kbd">编辑态</span></div>'
      + '</div><div class="scroll"><nav class="anchorbar">'
      + '<div class="anchor">' + edText('anchorHome') + '</div>'
      + '<div class="anchor">' + edText('anchorPinned') + '</div>'
      + '<div class="anchor">' + edText('anchorQuick') + '</div>'
      + '<div class="anchor">' + edText('anchorLatest') + '</div>'
      + '</nav><div class="wrap">';

    // Hero 横幅（文本可编辑）
    html += '<section class="hero"><div class="hero-inner">'
      + '<div class="hero-icon">' + (icon ? '<img src="' + esc(icon) + '" alt="">' : '') + '</div>'
      + '<div><h1>' + edText('heroWelcome', 'span') + ' 👋</h1>'
      + '<p><b class="hero-slogan">' + edText('heroSlogan') + '</b> · ' + esc(cfg.siteTitle || '内容盒子') + '，' + edText('heroDesc') + '</p></div>'
      + '<div class="hero-stats"><div class="stat"><b>' + posts.length + '</b><span>' + edText('statPosts') + '</span></div>'
      + '<div class="stat"><b>' + links.length + '</b><span>' + edText('statLinks') + '</span></div>'
      + '<div class="stat"><b>' + pinned.length + '</b><span>' + edText('statPinned') + '</span></div></div>'
      + '</div></section>';
    html += pceAdHTML('banner', 'banner');

    // 置顶精选
    html += '<section class="sec"><div class="sec-head"><span class="sec-ico">📌</span><h2>' + edText('secPinned')
      + '</h2><span class="desc">' + edText('secPinnedDesc') + '</span></div>'
      + '<div class="pce-section-bar"><span class="pce-hint">拖动/按钮调整顺序，点卡片编辑</span>'
      + '<button class="pce-add" data-add="post">＋ 添加置顶文章</button></div>'
      + '<div class="featured">';
    if (!pinned.length) html += '<div class="pce-empty">暂无置顶，点上方按钮添加</div>';
    pinned.forEach(function (p, i) {
      html += pcePostCard(p, i, pinned.length, true);
    });
    html += '</div></section>';

    // 快捷站点（分组 + 加号）
    html += '<section class="sec"><div class="sec-head"><span class="sec-ico">⚡</span><h2>' + edText('secQuick')
      + '</h2><span class="desc">' + edText('secQuickDesc') + '</span></div>';
    const byGroup = {};
    links.forEach(function (l) { const g = l.groupId || '__other'; (byGroup[g] = byGroup[g] || []).push(l); });
    const groupList = groups.map(function (g) { return { id: g.id, name: g.name }; }).concat([{ id: '__other', name: '其他站点' }]);
    groupList.forEach(function (g) {
      const items = byGroup[g.id] || [];
      html += '<div class="pce-group"><div class="pce-group-head"><b>📁 ' + esc(g.name) + '</b>'
        + '<button class="pce-add" data-add="link" data-group="' + esc(g.id) + '">＋ 添加站点</button></div>'
        + '<div class="quick-grid">';
      if (!items.length) html += '<div class="pce-empty">暂无站点，点「添加站点」</div>';
      items.forEach(function (l, i) { html += pceLinkCard(l, i, items.length); });
      html += '</div></div>';
    });
    html += '</section>';

    // 最新内容（全部文章）
    html += '<section class="sec"><div class="sec-head"><span class="sec-ico">🗂</span><h2>' + edText('secLatest')
      + '</h2><span class="desc">' + edText('secLatestDesc') + '</span></div>'
      + '<div class="pce-section-bar"><span class="pce-hint">文章增删改排序，与手机端共用同一份数据</span>'
      + '<button class="pce-add" data-add="post">＋ 添加文章</button></div>'
      + '<div class="cards">';
    if (!posts.length) html += '<div class="pce-empty">暂无文章，点上方按钮添加</div>';
    posts.forEach(function (p, i) { html += pcePostCard(p, i, posts.length, false); });
    html += '</div></section>';
    html += pceAdHTML('inline', 'inline');

    html += '</div></div></main></div>';
    app.innerHTML = html;
    bindPCEdit();
  }

  function pcePostCard(p, i, total, isPinned) {
    const cover = p.cover || p.authorAvatar || (content.config && (content.config.author || {}).avatar) || '';
    const cat = p.category === 'tech' ? '工具文章' : '文章';
    return '<article class="card pce-card" data-id="' + esc(p.id) + '" data-kind="post">'
      + '<div class="card-cover">' + (cover ? '<img src="' + esc(cover) + '" alt="">' : '<div class="placeholder">📄</div>')
      + (p.pinned ? '<span class="pin-tag">📌 置顶</span>' : '') + '<span class="cat-tag">' + cat + '</span></div>'
      + '<div class="card-body"><div class="card-title">' + esc(p.title) + '</div>'
      + '<div class="card-sum">' + esc(p.summary || (p.content || '').slice(0, 60) || '点击查看详细内容') + '</div>'
      + '<div class="pce-actions">'
      + '<button class="pce-btn" data-act="edit-post" data-id="' + esc(p.id) + '">编辑</button>'
      + '<button class="pce-btn" data-act="pin" data-id="' + esc(p.id) + '">' + (p.pinned ? '取消置顶' : '置顶') + '</button>'
      + '<button class="pce-btn" data-act="up" data-id="' + esc(p.id) + '" ' + (i === 0 ? 'disabled' : '') + '>↑</button>'
      + '<button class="pce-btn" data-act="down" data-id="' + esc(p.id) + '" ' + (i === total - 1 ? 'disabled' : '') + '>↓</button>'
      + '<button class="pce-btn danger" data-act="del-post" data-id="' + esc(p.id) + '">删除</button>'
      + '</div></div></article>';
  }
  function pceLinkCard(l, i, total) {
    return '<div class="quick pce-quick" data-id="' + esc(l.id) + '" data-kind="link">'
      + '<div class="q-ico">' + (l.icon ? '<img src="' + esc(l.icon) + '" alt="">' : '🔗') + '</div>'
      + '<div class="pce-quick-body"><div class="q-name">' + esc(l.title || l.name || '站点') + '</div>'
      + '<div class="q-desc">' + esc(l.description || l.desc || '') + '</div>'
      + '<div class="pce-actions">'
      + '<button class="pce-btn" data-act="edit-link" data-id="' + esc(l.id) + '">编辑</button>'
      + '<button class="pce-btn" data-act="up-link" data-id="' + esc(l.id) + '" ' + (i === 0 ? 'disabled' : '') + '>↑</button>'
      + '<button class="pce-btn" data-act="down-link" data-id="' + esc(l.id) + '" ' + (i === total - 1 ? 'disabled' : '') + '>↓</button>'
      + '<button class="pce-btn danger" data-act="del-link" data-id="' + esc(l.id) + '">删除</button>'
      + '</div></div></div>';
  }

  function bindPCEdit() {
    const exit = $('#pceExit'); if (exit) exit.onclick = exitPCEdit;
    const pub = $('#pcePublish'); if (pub) pub.onclick = async function () {
      const ok = await publishToGitHub(content, false);
      if (ok) toast('✅ 已发布上线，所有设备重开即同步');
    };
    const exp = $('#pceExport'); if (exp) exp.onclick = function () {
      const out = JSON.parse(JSON.stringify(content));
      const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'content.json'; a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
      toast('已导出 content.json');
    };

    // 文本：点击编辑，失焦保存
    app.querySelectorAll('.pce-text').forEach(function (el) {
      el.addEventListener('click', function () {
        if (el.classList.contains('editing')) return;
        el.classList.add('editing');
        const key = el.dataset.pceKey;
        const raw = (content.config.pcTexts && content.config.pcTexts[key] != null)
          ? content.config.pcTexts[key]
          : el.textContent.replace(/<br>/g, '\n');
        const multiline = /Desc$/.test(key) || key === 'heroDesc';
        if (multiline) {
          const ta = document.createElement('textarea'); ta.value = raw; ta.className = 'pce-input';
          el.textContent = ''; el.appendChild(ta); ta.focus(); ta.select();
          ta.addEventListener('blur', function () { commit(el, key, ta.value); });
          ta.addEventListener('keydown', function (e) { if (e.key === 'Escape') { el.textContent = pct(key); el.classList.remove('editing'); } });
        } else {
          el.contentEditable = 'true'; el.focus();
          try { const r = document.createRange(); r.selectNodeContents(el); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); } catch (e) {}
          el.addEventListener('blur', function () { commit(el, key, el.textContent.trim()); }, { once: true });
          el.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); el.blur(); } });
        }
      });
    });
    function commit(el, key, val) {
      el.classList.remove('editing'); el.contentEditable = 'false';
      const cfg = content.config || (content.config = {});
      cfg.pcTexts = cfg.pcTexts || {};
      cfg.pcTexts[key] = val;
      pceSave();
      renderPCEdit();
    }

    // 广告位（仅 PC）：点击虚线框弹窗编辑
    app.querySelectorAll('[data-pce-ad]').forEach(function (el) {
      el.onclick = function () { openAdEditor(el.dataset.pceAd); };
    });
    // 工具栏常驻入口：无论滚到哪里、窗口多窄，三个广告位都能直接点到
    app.querySelectorAll('[data-pce-ad-open]').forEach(function (b) {
      b.onclick = function () {
        const key = b.dataset.pceAdOpen;
        const el = app.querySelector('[data-pce-ad="' + key + '"]');
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          el.classList.add('pce-flash');
          setTimeout(function () { el.classList.remove('pce-flash'); }, 1400);
        }
        openAdEditor(key);
      };
    });

    // 添加按钮
    app.querySelectorAll('[data-add]').forEach(function (b) {
      b.onclick = function () {
        if (b.dataset.add === 'post') openEditor(null);
        else openPCEdLink(null, b.dataset.group || '');
      };
    });

    // 卡片操作
    app.querySelectorAll('[data-act]').forEach(function (b) {
      b.onclick = function () {
        const act = b.dataset.act, id = b.dataset.id;
        if (act === 'edit-post') {
          const p = (content.posts || []).find(function (x) { return x.id === id; });
          if (p) openEditor(p);
        } else if (act === 'del-post') {
          if (!confirm('确定删除这篇文章？')) return;
          content.posts = (content.posts || []).filter(function (x) { return x.id !== id; });
          pceSave(); renderPCEdit();
        } else if (act === 'pin') {
          const p = (content.posts || []).find(function (x) { return x.id === id; });
          if (p) { p.pinned = !p.pinned; pceSave(); renderPCEdit(); }
        } else if (act === 'up' || act === 'down') {
          moveItem(content.posts || [], id, act === 'up' ? -1 : 1);
          pceSave(); renderPCEdit();
        } else if (act === 'edit-link') {
          const l = ((content.config.links) || []).find(function (x) { return x.id === id; });
          if (l) openPCEdLink(l, l.groupId || '');
        } else if (act === 'del-link') {
          if (!confirm('确定删除这个快捷站点？')) return;
          content.config.links = (content.config.links || []).filter(function (x) { return x.id !== id; });
          pceSave(); renderPCEdit();
        } else if (act === 'up-link' || act === 'down-link') {
          moveItem(content.config.links || [], id, act === 'up-link' ? -1 : 1);
          pceSave(); renderPCEdit();
        }
      };
    });
  }

  function moveItem(arr, id, dir) {
    const i = arr.findIndex(function (x) { return x.id === id; });
    const j = i + dir;
    if (i < 0 || j < 0 || j >= arr.length) return;
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    arr.forEach(function (x, k) { x.order = k + 1; });
  }

  // PC 编辑模式专用快捷站点编辑弹窗（字段与后台工具栏一致）
  function openPCEdLink(lk, groupId) {
    const isNew = !lk;
    const cfg = content.config || (content.config = {});
    const groups = cfg.linkGroups || [];
    const d = lk || { title: '', url: '', description: '', icon: '' };
    const groupOpts = '<option value="">未分组</option>' + groups.map(function (g) {
      return '<option value="' + esc(g.id) + '" ' + (groupId === g.id ? 'selected' : '') + '>' + esc(g.name) + '</option>';
    }).join('');
    const m = $('#modal');
    m.innerHTML = '<button class="close" id="mClose">×</button><h3>' + (isNew ? '添加快捷站点' : '编辑快捷站点') + '</h3>'
      + '<div class="field"><label>名称</label><input type="text" id="l_title" value="' + esc(d.title || '') + '"/></div>'
      + '<div class="field"><label>网址</label><input type="text" id="l_url" value="' + esc(d.url || '') + '" placeholder="https://..."/></div>'
      + '<div class="field"><label>介绍</label><input type="text" id="l_desc" value="' + esc(d.description || d.desc || '') + '"/></div>'
      + '<div class="field"><label>分组</label><select id="l_group">' + groupOpts + '</select></div>'
      + '<div class="field"><label>图标（可选，上传图片）</label><input type="file" id="l_icon" accept="image/*"/><img class="cover-preview" id="l_icon_prev" src="' + esc(d.icon || '') + '" style="' + (d.icon ? '' : 'display:none') + '"/></div>'
      + '<div class="row"><button class="btn" id="lSave">保存</button><button class="btn ghost" id="lCancel">取消</button></div>';
    $('#modalMask').classList.add('show');
    let iconData = d.icon || '';
    $('#l_icon').onchange = async function (e) {
      const file = e.target.files[0]; if (!file) return;
      try { iconData = await CBStore.fileToResizedDataURL(file, 256, 0.9); $('#l_icon_prev').src = iconData; $('#l_icon_prev').style.display = 'block'; }
      catch (err) { toast('图片处理失败'); }
    };
    $('#mClose').onclick = closeModal;
    $('#lCancel').onclick = closeModal;
    $('#lSave').onclick = function () {
      const title = $('#l_title').value.trim(), url = $('#l_url').value.trim();
      if (!title || !url) { toast('请填写名称和网址'); return; }
      if (!/^https?:\/\//i.test(url)) { toast('网址需以 http(s):// 开头'); return; }
      const gid = $('#l_group').value || null;
      if (isNew) {
        cfg.links = cfg.links || [];
        cfg.links.push({ id: 'l_' + CBStore.uid(), title: title, url: url, description: $('#l_desc').value.trim(), icon: iconData, groupId: gid, order: cfg.links.length + 1 });
      } else {
        const target = cfg.links.find(function (x) { return x.id === lk.id; });
        if (target) { target.title = title; target.url = url; target.description = $('#l_desc').value.trim(); target.icon = iconData; target.groupId = gid; }
      }
      pceSave(); closeModal(); renderPCEdit();
    };
  }

  // PC 广告位编辑弹窗：三个位置独立配置，写进 config.ads（手机端不读取）
  function openAdEditor(key) {
    const cfg = content.config || (content.config = {});
    const d = PC_AD_DEFAULTS[key] || {};
    const cur = (cfg.ads || {})[key] || {};
    const m = $('#modal');
    m.innerHTML = '<button class="close" id="mClose">×</button><h3>编辑' + esc(PC_AD_LABELS[key] || key) + '</h3>'
      + '<p class="pce-ad-tip">仅 PC 端展示，手机端不会读取这里的内容。</p>'
      + '<div class="field"><label>图标（emoji 或图片地址，也可上传）</label>'
      + '<input type="text" id="ad_icon" value="' + esc(cur.icon || d.icon || '') + '" placeholder="📶 或 https://..."/>'
      + '<input type="file" id="ad_icon_file" accept="image/*" style="margin-top:6px"/>'
      + '<div id="ad_icon_prev" class="pce-ad-preview"></div></div>'
      + '<div class="field"><label>标题</label><input type="text" id="ad_title" value="' + esc(cur.title || d.title || '') + '"/></div>'
      + '<div class="field"><label>描述</label><textarea id="ad_desc" rows="3">' + esc(cur.desc || d.desc || '') + '</textarea></div>'
      + '<div class="field"><label>按钮文字</label><input type="text" id="ad_cta" value="' + esc(cur.cta || d.cta || '') + '"/></div>'
      + '<div class="row"><button class="btn" id="adSave">保存</button>'
      + '<button class="btn ghost" id="adReset">恢复默认</button>'
      + '<button class="btn ghost" id="adCancel">取消</button></div>';
    $('#modalMask').classList.add('show');
    let iconData = cur.icon || d.icon || '';
    const prev = $('#ad_icon_prev');
    function drawPreview() {
      prev.innerHTML = isImgSrc(iconData) ? '<img src="' + esc(iconData) + '" alt="">' : '<span>' + esc(iconData) + '</span>';
    }
    drawPreview();
    $('#ad_icon').oninput = function () { iconData = this.value.trim(); drawPreview(); };
    $('#ad_icon_file').onchange = async function (e) {
      const file = e.target.files[0]; if (!file) return;
      try {
        iconData = await CBStore.fileToResizedDataURL(file, 256, 0.9);
        $('#ad_icon').value = iconData; drawPreview();
      } catch (err) { toast('图片处理失败'); }
    };
    $('#mClose').onclick = closeModal;
    $('#adCancel').onclick = closeModal;
    $('#adSave').onclick = function () {
      cfg.ads = cfg.ads || {};
      cfg.ads[key] = {
        icon: $('#ad_icon').value.trim(),
        title: $('#ad_title').value.trim(),
        desc: $('#ad_desc').value.trim(),
        cta: $('#ad_cta').value.trim()
      };
      pceSave(); closeModal(); renderPCEdit();
    };
    $('#adReset').onclick = function () {
      cfg.ads = cfg.ads || {};
      delete cfg.ads[key];
      if (!Object.keys(cfg.ads).length) delete cfg.ads;
      pceSave(); closeModal(); renderPCEdit();
    };
  }

  function renderShell() {
    app.innerHTML =
      '<div class="admin-bar"><span class="ab-title">后台管理</span>'
      + '<button class="btn ghost" id="pcEditBtn">🖥 PC 编辑模式</button>'
      + '<button class="btn ghost" id="adminThemeBtn"></button>'
      + '<button class="btn ghost" id="previewBtn">👁 预览</button><button class="btn ghost" id="logout">退出</button></div>'
      + '<div class="admin-tabs"><button class="tab active" data-t="posts">内容</button>'
      + '<button class="tab" data-t="settings">站点设置</button>'
      + '<button class="tab" data-t="tools">工具栏</button>'
      + '<button class="tab" data-t="guide">引导页</button>'
      + '<button class="tab" data-t="publish">发布</button></div>'
      + '<div id="panel"></div>';
    $('#logout').onclick = function () { boot(); };
    $('#previewBtn').onclick = openPreview;
    $('#pcEditBtn').onclick = function () { enterPCEdit(); };
    // 后台暗调开关：切换后台界面自身的浅色/暗调（套用后台调好的暗调参数），选择本机记忆
    const themeBtn = $('#adminThemeBtn');
    function updateThemeBtn() { themeBtn.textContent = getAdminDim() ? '☀️ 浅色' : '🌙 暗调'; }
    updateThemeBtn();
    themeBtn.onclick = function () {
      const on = !getAdminDim();
      setAdminDim(on);
      document.body.classList.toggle('admin-dark', on);
      applyAdminTheme();
      updateThemeBtn();
    };
    ensurePreviewOverlay();
    document.querySelectorAll('.admin-tabs .tab').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('.admin-tabs .tab').forEach(function (x) { x.classList.remove('active'); });
        b.classList.add('active');
        renderPanel(b.dataset.t);
      };
    });
    $('#modalMask').addEventListener('click', function (e) { if (e.target.id === 'modalMask') closeModal(); });
    renderPanel('posts');
  }

  function renderPanel(which) {
    const panel = $('#panel');
    if (which === 'posts') renderPosts(panel);
    else if (which === 'settings') renderSettings(panel);
    else if (which === 'tools') renderTools(panel);
    else if (which === 'guide') renderGuide(panel);
    else renderPublish(panel);
  }

  function renderPosts(panel) {
    let html = '<div class="admin-list"><button class="btn" id="newPost">+ 新建内容</button><div style="height:12px"></div>';
    const list = CBStore.sortPosts(content.posts || []);
    if (!list.length) html += '<div class="empty">还没有内容</div>';
    list.forEach(function (p) {
      html += '<div class="card"><div class="card-body">'
        + '<span class="tag ' + (p.category === 'tech' ? 'tech' : '') + '">' + (p.category === 'tech' ? '黑科技' : '文章') + '</span>'
        + '<div class="card-title">' + esc(p.title)
        + (p.pinned ? '<span class="pin-flag">置顶</span>' : '')
        + (p.published === false ? '<span class="pin-flag" style="color:#fa5151">草稿</span>' : '') + '</div>'
        + '<p class="card-desc">' + esc(p.summary || '') + '</p></div>'
        + '<div class="row" style="flex:none"><button class="btn ghost" data-edit="' + p.id + '">编辑</button>'
        + '<button class="btn danger" data-del="' + p.id + '">删除</button></div></div>';
    });
    html += '</div>';
    panel.innerHTML = html;
    $('#newPost').onclick = function () { openEditor(null); };
    panel.querySelectorAll('[data-edit]').forEach(function (b) {
      b.onclick = function () { const p = (content.posts || []).find(function (x) { return x.id === b.dataset.edit; }); openEditor(p); };
    });
    panel.querySelectorAll('[data-del]').forEach(function (b) {
      b.onclick = function () {
        if (!confirm('确定删除？')) return;
        content.posts = (content.posts || []).filter(function (x) { return x.id !== b.dataset.del; });
        CBStore.saveDraft(content);
        renderPosts(panel);
        toast('已删除');
      };
    });
  }

  let editingId = null;
  function openEditor(p) {
    editingId = p ? p.id : null;
    const isNew = !p;
    const d = p || { title: '', category: 'article', summary: '', content: '', contentHtml: '',
      displayMode: 'rich', cover: '', pinned: false, order: 0, published: true };
    const mode0 = d.displayMode === 'chat' ? 'chat' : 'rich';
    let displayMode = mode0;
    const modal = $('#modal');
    modal.innerHTML = '<button class="close" id="mClose">×</button><h3>' + (isNew ? '新建内容' : '编辑内容') + '</h3>'
      + '<div class="field"><label>标题</label><input type="text" id="f_title" value="' + esc(d.title) + '"/></div>'
      + '<div class="field"><label>分类</label><select id="f_cat"><option value="article"' + (d.category === 'article' ? ' selected' : '') + '>文章</option><option value="tech"' + (d.category === 'tech' ? ' selected' : '') + '>黑科技</option></select></div>'
      + '<div class="field"><label>摘要（首页卡片显示，留空自动取正文开头）</label><input type="text" id="f_sum" value="' + esc(d.summary || '') + '"/></div>'
      + '<div class="field" id="f_richWrap"><label>正文（图文编辑器 · 像公众号一样排版）</label>'
      + '<div class="rich-toolbar" id="f_richTools">'
      + '<button type="button" data-cmd="bold" title="加粗"><b>B</b></button>'
      + '<button type="button" data-cmd="italic" title="斜体"><i>I</i></button>'
      + '<button type="button" data-cmd="underline" title="下划线"><u>U</u></button>'
      + '<select id="f_richSize" title="字号"><option value="2">小</option><option value="3" selected>正常</option><option value="4">大</option><option value="5">特大</option><option value="6">超大</option></select>'
      + '<span class="rich-div"></span>'
      + '<button type="button" class="rich-color" data-color="#1f2329" style="background:#1f2329" title="默认色"></button>'
      + '<button type="button" class="rich-color" data-color="#e53935" style="background:#e53935" title="红色"></button>'
      + '<button type="button" class="rich-color" data-color="#ff8c00" style="background:#ff8c00" title="橙色"></button>'
      + '<button type="button" class="rich-color" data-color="#07c160" style="background:#07c160" title="绿色"></button>'
      + '<button type="button" class="rich-color" data-color="#4078f2" style="background:#4078f2" title="蓝色"></button>'
      + '<button type="button" class="rich-color" data-color="#8a8f99" style="background:#8a8f99" title="灰色"></button>'
      + '<span class="rich-div"></span>'
      + '<button type="button" data-cmd="justifyLeft" title="左对齐">左</button>'
      + '<button type="button" data-cmd="justifyCenter" title="居中">中</button>'
      + '<button type="button" data-cmd="justifyRight" title="右对齐">右</button>'
      + '<button type="button" data-cmd="formatBlock" data-val="h3" title="小标题">标题</button>'
      + '<button type="button" data-cmd="insertUnorderedList" title="项目列表">☰</button>'
      + '<button type="button" id="f_richHr" title="分隔线">—</button>'
      + '<button type="button" id="f_richLink" title="插入链接">🔗</button>'
      + '<button type="button" id="f_richImg" title="插入图片">🖼 图片</button>'
      + '<button type="button" id="f_richClear" title="清除格式">清除</button>'
      + '</div>'
      + '<div class="rich-editor" id="f_rich" contenteditable="true"></div>'
      + '<p class="help">选中文字后点工具栏即可排版；图片上传后自动压缩并插入正文。支持粘贴排版内容。</p>'
      + '<input type="file" id="f_richFile" accept="image/*" multiple style="display:none"/></div>'
      + '<div class="field" id="f_contentWrap" style="display:none"><label>正文（聊天气泡模式专用）</label><textarea id="f_content">' + esc(d.content) + '</textarea></div>'
      + '<div class="field"><label>显示模式</label><div class="seg" id="f_dmode">'
      + '<button type="button" data-v="rich"' + (mode0 !== 'chat' ? ' class="active"' : '') + '>📰 图文文章（推荐）</button>'
      + '<button type="button" data-v="chat"' + (mode0 === 'chat' ? ' class="active"' : '') + '>💬 聊天界面</button></div>'
      + '<p class="help" id="dmodeHelp">' + (mode0 === 'chat' ? '聊天界面：下方为逐条气泡内容，可直接编辑。' : '图文文章：公众号式排版，支持图片、字号、颜色、分隔线，自动适配浅色/暗调/壁纸。') + '</p></div>'
      + '<div id="chatSegWrap" style="' + (mode0 === 'chat' ? '' : 'display:none') + '"></div>'
      + '<details class="adm-details"><summary>👤 作者信息与互动数据（可选，留空自动取站点默认）</summary>'
      + '<div class="field"><label>作者昵称</label><input type="text" id="f_authorName" value="' + esc(d.authorName || '') + '" placeholder="留空取站点作者名"/></div>'
      + '<div class="field"><label>作者头像（留空取站点图标）</label><input type="file" id="f_authorFile" accept="image/*"/><img class="cover-preview" id="f_authorPrev" src="' + esc(d.authorAvatar || '') + '" style="' + (d.authorAvatar ? '' : 'display:none') + '"/><button type="button" class="btn ghost" id="f_author_clear" style="margin-top:6px"' + (d.authorAvatar ? '' : ' disabled') + '>清除头像</button></div>'
      + '<div class="checkbox-row"><input type="checkbox" id="f_chat_author_av" ' + (d.chatUseAuthorAvatar ? 'checked' : '') + '/><label for="f_chat_author_av">聊天界面模式用此「作者头像」作为气泡头像（不勾则用封面图/站点图标）</label></div>'
      + '<div class="field"><label>身份徽章</label><input type="text" id="f_badge" value="' + esc(d.authorBadge || '') + '" placeholder="如：资深成员"/></div>'
      + '<div class="field"><label>副标题</label><input type="text" id="f_authorSub" value="' + esc(d.authorSub || '') + '" placeholder="如：楼主 · PC端"/></div>'
      + '<div class="field"><label>来源文字</label><input type="text" id="f_source" value="' + esc(d.source || '') + '" placeholder="如：来自摄影馆"/></div>'
      + '</details>'
      + '<div class="field"><label>封面图（首页卡片配图）</label><input type="file" id="f_cover" accept="image/*"/><img class="cover-preview" id="f_cover_prev" src="' + (d.cover || '') + '" style="' + (d.cover ? '' : 'display:none') + '"/><button type="button" class="btn ghost" id="f_cover_clear" style="margin-top:6px"' + (d.cover ? '' : ' disabled') + '>清除图片</button></div>'
      + '<div class="field"><label>附加图片（可选，多张用逗号分隔的图片地址）</label><input type="text" id="f_images" value="' + esc((d.images || []).join(',')) + '" placeholder="assets/a.jpg,assets/b.jpg"/></div>'
      + '<div class="field"><label>封面展示方式</label><div class="seg" id="f_shape">'
      + '<button type="button" data-v="square"' + (d.coverShape !== 'landscape' ? ' class="active"' : '') + '>⬜ 正方形</button>'
      + '<button type="button" data-v="landscape"' + (d.coverShape === 'landscape' ? ' class="active"' : '') + '>▭ 横屏宽幅</button>'
      + '</div><p class="help" style="margin:4px 0 0">三张及以上配图自动排成三宫格；单图为右侧缩略图或通栏大图。</p></div>'
      + '<div class="checkbox-row"><input type="checkbox" id="f_pinned" ' + (d.pinned ? 'checked' : '') + '/><label for="f_pinned">置顶（首页顶部单行显示，可多条）</label></div>'
      + '<div class="field"><label>排序（越大越靠前，同置顶内生效）</label><input type="number" id="f_order" value="' + (d.order || 0) + '"/></div>'
      + '<div class="checkbox-row"><input type="checkbox" id="f_pub" ' + (d.published !== false ? 'checked' : '') + '/><label for="f_pub">发布（取消则仅存为草稿）</label></div>'
      + '<div class="row"><button class="btn" id="mSave">保存</button><button class="btn ghost" id="mCancel">取消</button></div>';
    $('#modalMask').classList.add('show');
    // ===== 图文富文本编辑器 =====
    const richEl = $('#f_rich');
    let richAuthorData = d.authorAvatar || '';
    if (richEl) {
      richEl.innerHTML = d.contentHtml ? CBStore.sanitizeRich(d.contentHtml) : CBStore.plainToRich(d.content || '');
      function richExec(cmd, val) {
        richEl.focus();
        try { document.execCommand('styleWithCSS', false, true); } catch (e) {}
        document.execCommand(cmd, false, val);
      }
      const tools = $('#f_richTools');
      tools.querySelectorAll('button[data-cmd]').forEach(function (b) {
        b.addEventListener('mousedown', function (e) { e.preventDefault(); });
        b.addEventListener('click', function () {
          if (b.dataset.cmd === 'formatBlock') richExec('formatBlock', b.dataset.val);
          else richExec(b.dataset.cmd, null);
        });
      });
      tools.querySelectorAll('.rich-color').forEach(function (b) {
        b.addEventListener('mousedown', function (e) { e.preventDefault(); });
        b.addEventListener('click', function () { richExec('foreColor', b.dataset.color); });
      });
      const sizeSel = $('#f_richSize');
      if (sizeSel) sizeSel.onchange = function () { richExec('fontSize', sizeSel.value); };
      const hrBtn = $('#f_richHr'); if (hrBtn) hrBtn.onclick = function () { richExec('insertHTML', '<hr/><p><br/></p>'); };
      const linkBtn = $('#f_richLink'); if (linkBtn) linkBtn.onclick = function () {
        const u = prompt('输入链接地址（需以 http:// 或 https:// 开头）');
        if (u && /^https?:\/\//.test(u)) richExec('createLink', u);
      };
      const clrBtn = $('#f_richClear'); if (clrBtn) clrBtn.onclick = function () { richExec('removeFormat'); };
      const imgBtn = $('#f_richImg'), imgFile = $('#f_richFile');
      if (imgBtn && imgFile) {
        imgBtn.onclick = function () { imgFile.click(); };
        imgFile.onchange = async function (e) {
          const files = Array.prototype.slice.call(e.target.files || []);
          for (const f of files) {
            try {
              const url = await CBStore.fileToResizedDataURL(f, 960, .82);
              richExec('insertHTML', '<p><img src="' + url + '" alt=""/></p><p><br/></p>');
            } catch (err) { toast('图片处理失败'); }
          }
          e.target.value = '';
        };
      }
    }
    const authorFile = $('#f_authorFile');
    if (authorFile) authorFile.onchange = async function (e) {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        richAuthorData = await CBStore.fileToResizedDataURL(f, 320, .82);
        $('#f_authorPrev').src = richAuthorData;
        $('#f_authorPrev').style.display = 'block';
        const clr = $('#f_author_clear'); if (clr) clr.disabled = false;
      } catch (err) { toast('头像处理失败'); }
      e.target.value = '';
    };
    const authorClear = $('#f_author_clear');
    if (authorClear) authorClear.onclick = function () {
      richAuthorData = '';
      const prev = $('#f_authorPrev');
      if (prev) { prev.src = ''; prev.style.display = 'none'; }
      if (authorFile) authorFile.value = '';
      authorClear.disabled = true;
      toast('已清除作者头像');
    };
    let coverData = d.cover || '';
    let shapeData = d.coverShape === 'landscape' ? 'landscape' : 'square';
    const shapeSeg = $('#f_shape');
    if (shapeSeg) {
      shapeSeg.querySelectorAll('button').forEach(function (b) {
        b.addEventListener('click', function () {
          shapeData = b.dataset.v;
          shapeSeg.querySelectorAll('button').forEach(function (x) { x.classList.remove('active'); });
          b.classList.add('active');
        });
      });
    }

    // v114：富文本与聊天气泡双向取正文——此前切到聊天模式只从隐藏的 #f_content 取，
    // 新建内容/刚在富文本里写的内容取不到，保存后 content 与 contentHtml 双空 → 详情不显示。
    function currentPlainText() {
      const ta = $('#f_content');
      const fromTa = ta ? String(ta.value || '').trim() : '';
      const fromRich = richEl ? CBStore.stripRich(richEl.innerHTML).trim() : '';
      return fromTa || fromRich;
    }
    // ===== 聊天界面模式：显示模式 + 气泡编辑 =====
    let chatSegData = Array.isArray(d.chatSegments) ? d.chatSegments.slice() : [];
    let chatBubbleOrder = d.chatBubbleOrder === 'reverse' ? 'reverse' : 'normal';

    // 聊天气泡编辑区：排序切换 / 逐条编辑 / 顶部·底部添加 / 从正文生成
    function renderChatSeg() {
      const wrap = $('#chatSegWrap');
      if (!wrap) return;
      const orderSeg = '<div class="seg" id="f_border" style="margin-bottom:10px">'
        + '<button type="button" data-v="normal"' + (chatBubbleOrder === 'normal' ? ' class="active"' : '') + '>↓ 从上往下</button>'
        + '<button type="button" data-v="reverse"' + (chatBubbleOrder === 'reverse' ? ' class="active"' : '') + '>↑ 从下往上</button></div>';
      let html = orderSeg;
      if (!chatSegData.length) {
        html += '<p class="help">暂无气泡。点击下方「从正文生成气泡」自动分段，或「顶部加 / 底部加」手动添加。</p>';
      } else {
        html += '<div class="chat-seg-list">' + chatSegData.map(function (s, i) {
          return '<div class="chat-seg-item"><div class="chat-seg-idx">气泡 ' + (i + 1) + '</div>'
            + '<textarea class="chat-seg-ta" data-i="' + i + '">' + esc(s) + '</textarea>'
            + '<button type="button" class="btn danger chat-seg-del" data-i="' + i + '">删除</button></div>';
        }).join('') + '</div>';
      }
      html += '<div class="row" style="margin-top:8px">'
        + '<button type="button" class="btn ghost" id="segTop">↑ 顶部加气泡</button>'
        + '<button type="button" class="btn ghost" id="segAdd">↓ 底部加气泡</button>'
        + '<button type="button" class="btn ghost" id="segAuto">从正文生成气泡</button></div>';
      wrap.innerHTML = html;
      const ob = $('#f_border');
      if (ob) ob.querySelectorAll('button').forEach(function (b) {
        b.addEventListener('click', function () {
          chatBubbleOrder = b.dataset.v;
          ob.querySelectorAll('button').forEach(function (x) { x.classList.remove('active'); });
          b.classList.add('active');
        });
      });
      wrap.querySelectorAll('.chat-seg-ta').forEach(function (ta) {
        ta.addEventListener('input', function () { chatSegData[+ta.dataset.i] = ta.value; });
      });
      wrap.querySelectorAll('.chat-seg-del').forEach(function (b) {
        b.addEventListener('click', function () { chatSegData.splice(+b.dataset.i, 1); renderChatSeg(); });
      });
      const a = $('#segAuto'); if (a) a.onclick = function () {
        chatSegData = segmentToBubbles(currentPlainText());
        if (!chatSegData.length) { toast('正文为空，无法生成'); return; }
        renderChatSeg(); toast('已从正文生成 ' + chatSegData.length + ' 条气泡');
      };
      const addTop = $('#segTop'); if (addTop) addTop.onclick = function () { chatSegData.unshift(''); renderChatSeg(); };
      const add = $('#segAdd'); if (add) add.onclick = function () { chatSegData.push(''); renderChatSeg(); };
    }

    const dmodeSeg = $('#f_dmode');
    if (dmodeSeg) {
      dmodeSeg.querySelectorAll('button').forEach(function (b) {
        b.addEventListener('click', function () {
          displayMode = b.dataset.v;
          dmodeSeg.querySelectorAll('button').forEach(function (x) { x.classList.remove('active'); });
          b.classList.add('active');
          const wrap = $('#chatSegWrap');
          const richWrap = $('#f_richWrap'), contentWrap = $('#f_contentWrap');
          const help = $('#dmodeHelp');
          if (displayMode === 'chat') {
            wrap.style.display = '';
            if (richWrap) richWrap.style.display = 'none';
            if (contentWrap) contentWrap.style.display = '';
            // v114：把富文本正文同步到隐藏 textarea，保证「从正文生成」和保存时一定有内容
            const src = currentPlainText();
            if ($('#f_content') && src) $('#f_content').value = src;
            if (!chatSegData.length) chatSegData = segmentToBubbles(src);
            renderChatSeg();
            if (help) help.textContent = '聊天界面：下方为逐条气泡内容，可直接编辑；留空气泡可在保存前删除。';
          } else {
            wrap.style.display = 'none';
            if (richWrap) richWrap.style.display = '';
            if (contentWrap) contentWrap.style.display = 'none';
            if (help) help.textContent = '图文文章：公众号式排版，支持图片、字号、颜色、分隔线，自动适配浅色/暗调/壁纸。';
          }
        });
      });
    }
    if (displayMode === 'chat') renderChatSeg();
    $('#f_cover').onchange = async function (e) {
      const file = e.target.files[0];
      if (!file) return;
      try {
        coverData = await CBStore.fileToResizedDataURL(file);
        $('#f_cover_prev').src = coverData;
        $('#f_cover_prev').style.display = 'block';
        const cb = $('#f_cover_clear'); if (cb) cb.disabled = false;
      } catch (err) { toast('图片处理失败'); }
    };
    const coverClear = $('#f_cover_clear');
    if (coverClear) coverClear.onclick = function () {
      coverData = '';
      const prev = $('#f_cover_prev');
      if (prev) { prev.removeAttribute('src'); prev.style.display = 'none'; }
      $('#f_cover').value = '';
      coverClear.disabled = true;
      toast('已清除封面图片');
    };
    $('#mClose').onclick = closeModal;
    $('#mCancel').onclick = closeModal;
    $('#mSave').onclick = function () {
      const isChat = displayMode === 'chat';
      // v114：聊天模式保存前兜底——正文取不到时从富文本编辑器取，并从正文补气泡，
      // 杜绝「切到聊天样式保存后详情空白」。
      const plainFallback = currentPlainText();
      if (isChat) {
        if ($('#f_content') && plainFallback) $('#f_content').value = plainFallback;
        if (!chatSegData.length && plainFallback) chatSegData = segmentToBubbles(plainFallback);
      }
      const html = isChat ? '' : CBStore.sanitizeRich(richEl ? richEl.innerHTML : '');
      const plain = isChat ? (($('#f_content') && $('#f_content').value.trim()) || plainFallback) : CBStore.stripRich(html);
      const images = ($('#f_images').value || '').split(/[,，\n]/).map(function (s) { return s.trim(); }).filter(Boolean);
      const data = {
        title: $('#f_title').value.trim(),
        category: $('#f_cat').value,
        summary: $('#f_sum').value.trim(),
        content: plain,
        contentHtml: html,
        displayMode: displayMode,
        chatSegments: chatSegData,
        chatBubbleOrder: chatBubbleOrder,
        chatUseAuthorAvatar: $('#f_chat_author_av') ? $('#f_chat_author_av').checked : false,
        cover: coverData,
        images: images,
        coverShape: shapeData,
        authorName: $('#f_authorName').value.trim(),
        authorAvatar: richAuthorData || '',
        authorBadge: $('#f_badge').value.trim(),
        authorSub: $('#f_authorSub').value.trim(),
        source: $('#f_source').value.trim(),
        pinned: $('#f_pinned').checked,
        order: parseInt($('#f_order').value || '0', 10),
        published: $('#f_pub').checked
      };
      if (!data.title) { toast('标题不能为空'); return; }
      const now = new Date().toISOString();
      if (isNew) {
        data.id = CBStore.uid();
        data.createdAt = now;
        data.updatedAt = now;
        content.posts.push(data);
      } else {
        const t = (content.posts || []).find(function (x) { return x.id === editingId; });
        Object.assign(t, data);
        t.updatedAt = now;
      }
      CBStore.saveDraft(content);
      closeModal();
      afterEdit();
      toast('已保存');
    };
  }
  // 编辑保存后刷新当前视图：PC 编辑模式重绘可视化页，否则回到后台内容列表
  function afterEdit() {
    if (pcEditMode) { renderPCEdit(); return; }
    const active = document.querySelector('.admin-tabs .tab.active');
    renderPanel(active ? active.dataset.t : 'posts');
  }
  function closeModal() { $('#modalMask').classList.remove('show'); }

  function renderSettings(panel) {
    const c = content.config || {};
    const t = c.theme || {};
    const n = c.updateNotice || {};

    // 折叠分组：默认收纳（除非本机曾展开过），点标题头展开/收拢
    function collOpen(gid) { try { return localStorage.getItem('cb_admin_coll_' + gid) === '1'; } catch (e) { return false; } }
    function collBlock(gid, title, inner) {
      const open = collOpen(gid);
      return '<div class="coll-group' + (open ? '' : ' closed') + '" data-gid="' + gid + '">'
        + '<div class="coll-head"><span>' + title + '</span><span class="coll-arrow">▼</span></div>'
        + '<div class="coll-body"' + (open ? '' : ' style="display:none"') + '>' + inner + '</div></div>';
    }

    // ===== 顶部轮播横幅：配置卡片内容（横图 + 跳转链接 + 自动播放间隔）=====
    function bannerInner(cfg) {
      const b = cfg.banner || {};
      const items = Array.isArray(b.items) ? b.items : [];
      let rows = '';
      items.forEach(function (it, i) {
        const thumb = it.image ? '<img class="bn-thumb" src="' + esc(it.image) + '" alt=""/>' : '<div class="bn-thumb bn-thumb-ph">无图</div>';
        rows += '<div class="card adm-card" style="padding:10px 12px;margin-bottom:8px" data-bnrow="' + i + '">'
          + '<div class="bn-adm-row">' + thumb
          + '<div class="bn-adm-meta"><div class="card-title" style="font-size:14px">' + (i + 1) + '. ' + esc(it.title || '（未命名）') + '</div>'
          + '<p class="card-desc" style="word-break:break-all">' + esc(it.url || '（未填链接，点击不跳转）') + '</p></div></div>'
          + '<div class="adm-actions">'
          + '<button class="btn ghost" data-bn-up="' + i + '">↑ 上移</button>'
          + '<button class="btn ghost" data-bn-down="' + i + '">↓ 下移</button>'
          + '<button class="btn ghost" data-bn-edit="' + i + '">编辑</button>'
          + '<button class="btn danger" data-bn-del="' + i + '">删除</button></div></div>';
      });
      if (!rows) rows = '<div class="empty">还没有轮播卡片，在下方添加</div>';
      const interval = Math.max(1200, parseInt(b.interval, 10) || 3500);
      return '<div class="sub">🎠 自动滑动的横幅，类似广告位。可放多张横版图片，点击跳转链接，自动循环播放，同步适配浅色 / 暗调主题与公开端预览。</div>'
        + '<div class="checkbox-row"><label class="switch"><input type="checkbox" id="b_enabled" ' + (b.enabled !== false ? 'checked' : '') + '/><span class="slider"></span></label><label for="b_enabled">启用轮播横幅</label></div>'
        + '<div class="field"><label>横幅位置（黑科技栏）</label><div class="seg" id="b_position">'
        + '<button type="button" data-v="above"' + (b.position !== 'below' ? ' class="active"' : '') + '>⬆ 置顶栏上方</button>'
        + '<button type="button" data-v="below"' + (b.position === 'below' ? ' class="active"' : '') + '>⬇ 置顶栏下方（原位置）</button></div>'
        + '<p class="help" style="margin:4px 0 0">默认显示在置顶栏上方；如需恢复成文章列表下方、工具区上方的位置，点第二个按钮。</p></div>'
        + '<div class="field"><label>每张停留时长：<span id="b_interval_v">' + interval + '</span> 毫秒（1200–15000，越小切得越快）</label><input type="range" id="b_interval" min="1200" max="15000" step="100" value="' + interval + '"/></div>'
        + '<div class="sub" style="margin-top:12px">🖼 已添加的卡片（可用 ↑↓ 排序）</div>'
        + '<div id="bn_list">' + rows + '</div>'
        + '<div class="sub" style="margin-top:12px">➕ 添加新卡片</div>'
        + '<div class="field"><label>横版图片（建议 900×280 以上横图，上传自动压缩）</label><input type="file" id="b_img_file" accept="image/*"/><img class="cover-preview" id="b_img_prev" style="display:none"/></div>'
        + '<div class="field"><label>或图片网址（与上传二选一，填了优先用网址）</label><input type="text" id="b_img_url" placeholder="https://.../banner.jpg（留空则用上方上传的图）"/></div>'
        + '<div class="field"><label>标题（可选，显示在图片左下角）</label><input type="text" id="b_title" placeholder="如：欢迎来到内容盒子"/></div>'
        + '<div class="field"><label>副标题 / 描述（可选）</label><input type="text" id="b_desc" placeholder="一句话说明"/></div>'
        + '<div class="field"><label>点击跳转链接（需以 http:// 或 https:// 开头，留空则不可点）</label><input type="text" id="b_url" placeholder="https://..."/></div>'
        + '<div class="row"><button class="btn" id="b_add">添加卡片</button><button class="btn ghost" id="b_reset">清空表单</button></div>'
        + '<p class="help">改动即时写入本机草稿并同步到下方「公开端预览」。改完点顶部「发布」推上线后所有人可见。横图比例建议 900:280，图片会自动等比裁切填充。</p>';
    }

    // 「强制提示更新」：单独折叠卡片，避免站点设置面板过长
    // 老配置没有 closeOpacity 字段 → 默认 100（关闭按钮完全可见）
    const nCloseVal = n.closeOpacity == null ? 100
      : Math.max(0, Math.min(100, Math.round(Number(n.closeOpacity) || 0)));
    const noticeInner = '<div class="sub">📢 进入即弹窗（公开端首页 / 手机 APP 首页）</div>'
      + '<div class="checkbox-row"><label class="switch"><input type="checkbox" id="n_enabled" ' + (n.enabled ? 'checked' : '') + '/><span class="slider"></span></label><label for="n_enabled">启用强制提示（默认关闭；开启后访客进入即看到）</label></div>'
      + '<div class="field"><label>展示方式</label><select id="n_mode">'
      + '<option value="fullscreen"' + (n.mode !== 'bubble' ? ' selected' : '') + '>强制全屏（遮罩盖满整个屏幕，内容居中）</option>'
      + '<option value="bubble"' + (n.mode === 'bubble' ? ' selected' : '') + '>气泡卡片（屏幕中上位置弹下来）</option>'
      + '</select></div>'
      + '<div class="field"><label>关闭按钮显示度：<span id="n_close_v">' + nCloseVal + '</span> %（100 = 清晰可见，0 = 完全不显示；无论数值多少，卡片右上角那块 40×40 区域始终可点击关闭）</label><input type="range" id="n_close" min="0" max="100" value="' + nCloseVal + '"/></div>'
      + '<div class="field"><label>弹窗主题</label><select id="n_theme">'
      + '<option value="auto"' + (n.theme !== 'light' && n.theme !== 'dark' ? ' selected' : '') + '>跟随站点（浅色 / 暗调自动适配）</option>'
      + '<option value="light"' + (n.theme === 'light' ? ' selected' : '') + '>强制浅色</option>'
      + '<option value="dark"' + (n.theme === 'dark' ? ' selected' : '') + '>强制深色</option>'
      + '</select></div>'
      + '<div class="color-row"><div class="color-item"><span>强调色（按钮）</span><input type="color" id="n_accent" value="' + (/^#[0-9a-f]{6}$/i.test(n.accent || '') ? n.accent : '#07c160') + '"/></div></div>'
      + '<div class="field"><label>标题</label><input type="text" id="n_title" value="' + esc(n.title || '') + '" placeholder="如：发现新版本 v2.0"/></div>'
      + '<div class="field"><label>正文（支持换行，居中展示）</label><textarea id="n_text" class="auth-textarea" placeholder="本次更新内容…">' + esc(n.text || '') + '</textarea></div>'
      + '<div class="field"><label>图标（可选，上传图片自动压缩）</label><input type="file" id="n_icon_file" accept="image/*"/><img class="cover-preview" id="n_icon_prev" src="' + (n.icon || '') + '" style="' + (n.icon ? '' : 'display:none') + '"/></div>'
      + '<div class="row"><button class="btn ghost" id="n_icon_clear">清除图标</button><button class="btn ghost" id="n_fullpreview">👁 在后台全屏预览</button></div>'
      + '<div class="field"><label>引导按钮文案</label><input type="text" id="n_btn_text" value="' + esc(n.buttonText || '') + '" placeholder="如：前往更新"/></div>'
      + '<div class="field"><label>引导按钮链接（更新网页 / 下载页，需以 http(s):// 开头）</label><input type="text" id="n_btn_url" value="' + esc(n.buttonUrl || '') + '" placeholder="https://..."/></div>'
      + '<div class="checkbox-row"><input type="checkbox" id="n_every" ' + (n.everyTime !== false ? 'checked' : '') + '/><label for="n_every">每次进入都弹出（关闭则同一内容只弹一次）</label></div>'
      + '<div class="n-warn">ℹ️ 两种展示方式都在<strong>卡片自身的右上角</strong>带关闭按钮。显示度调到 0 只会让按钮隐形，不会移除点击区域，点卡片右上角仍然可以关闭，不会把访客锁住。</div>'
      + '<div class="n-mini-box"><div class="n-mini-lbl">实时效果预览（与公开端「👁 预览」同步渲染；位置与弹出动画请在右侧预览 / 后台全屏预览里看）</div><div id="n_mini"></div></div>'
      + '<p class="help">改完点下方「保存设置」写入本机草稿，再到顶部「发布」推上线后所有设备可见。编辑时右上角「👁 预览」也会实时显示弹窗效果。</p>';

    panel.innerHTML = '<div class="admin-list">'
      + '<div class="field"><label>站点名称</label><input type="text" id="s_title" value="' + esc(c.siteTitle || '') + '"/></div>'
      + '<div class="field"><label>站点简介</label><input type="text" id="s_desc" value="' + esc(c.siteDesc || '') + '"/></div>'
      + '<div class="sub">👤 作者信息（公开端「关于」页底部「作者」入口展示）</div>'
      + '<div class="field"><label>作者名称</label><input type="text" id="s_author" value="' + esc((c.author && c.author.name) || '') + '"/></div>'
      + '<div class="field"><label>作者介绍（支持换行）</label><textarea id="s_author_intro" class="auth-textarea">' + esc((c.author && c.author.intro) || '') + '</textarea></div>'
      + '<div class="checkbox-row"><input type="checkbox" id="s_tools" ' + (c.showTools !== false ? 'checked' : '') + '/><label for="s_tools">显示「黑科技 · 小工具」板块</label></div>'
      + '<div class="sub">📦 安卓安装包（.apk）</div>'
      + '<div class="field"><label>APK 直装链接（留空则不显示下载按钮）</label><input type="text" id="s_apk" value="' + esc(c.apkUrl || '') + '" placeholder="https://.../app.apk"/></div>'
      + '<div class="sub">🟢 应用图标</div>'
      + '<div class="field"><label>上传图标（建议 512×512 PNG，用于页面与 iOS 主屏；安卓安装图标发我图片替换）</label><input type="file" id="s_icon" accept="image/*"/><img class="cover-preview" id="s_icon_prev" src="' + (c.icon || '') + '" style="' + (c.icon ? '' : 'display:none') + '"/></div>'
      + '<div class="row"><button class="btn ghost" id="s_icon_clear">清除图标</button></div>'
      + collBlock('theme', '🎨 主题配色 / 🌙 暗调模式',
          '<div class="sub">🎨 主题配色</div>'
        + '<div class="color-row">'
        + '<div class="color-item"><span>主色</span><input type="color" id="t_primary" value="' + (t.primary || '#07c160') + '"/></div>'
        + '<div class="color-item"><span>背景色</span><input type="color" id="t_bg" value="' + (t.bg || '#f5f6f8') + '"/></div>'
        + '<div class="color-item"><span>卡片色</span><input type="color" id="t_card" value="' + (t.card || '#ffffff') + '"/></div>'
        + '<div class="color-item"><span>文字色</span><input type="color" id="t_text" value="' + (t.text || '#1f2329') + '"/></div>'
        + '</div>'
        + '<div class="row"><button class="btn ghost" id="t_dark">套用暗色预设</button><button class="btn ghost" id="t_reset">恢复默认</button></div>'
        + '<div class="sub">🌙 暗调模式（深色但不过黑，公开端状态栏与气泡卡片转暗调，文字自动变浅便于阅读）</div>'
        + '<div class="checkbox-row"><input type="checkbox" id="t_dim" ' + (t.dimMode ? 'checked' : '') + '/><label for="t_dim">启用暗调模式</label></div>'
        + '<div class="field"><label>暗调强度：<span id="t_dim_v">' + (t.dimLevel == null ? 5 : t.dimLevel) + '</span> %（越大越暗，越小越接近浅色）</label><input type="range" id="t_dimlevel" min="0" max="100" value="' + (t.dimLevel == null ? 5 : t.dimLevel) + '"/></div>'
        + '<div class="field"><label>暗调气泡卡片透明度：<span id="t_dimcard_v">' + (t.dimCardOpacity == null ? 40 : t.dimCardOpacity) + '</span> %（0=最通透，背景清晰可见；100=最实。越小越像玻璃气泡，能看到背景壁纸）</label><input type="range" id="t_dimcard" min="0" max="100" value="' + (t.dimCardOpacity == null ? 40 : t.dimCardOpacity) + '"/></div>'
        + '<div class="field"><label>暗调气泡卡片模糊程度：<span id="t_dimblur_v">' + (t.dimBlur == null ? 1 : t.dimBlur) + '</span> px（越大越朦胧、背景越虚；0=无模糊，玻璃边框更清透）</label><input type="range" id="t_dimblur" min="0" max="30" value="' + (t.dimBlur == null ? 1 : t.dimBlur) + '"/></div>'
        + '<div class="field"><label>暗调状态栏按钮透明度：<span id="t_tabop_v">' + (t.tabDimOpacity == null ? 60 : t.tabDimOpacity) + '</span> %（文章/黑科技/关于按钮的玻璃通透度，0=全透明、100=实色）</label><input type="range" id="t_tabop" min="0" max="100" value="' + (t.tabDimOpacity == null ? 60 : t.tabDimOpacity) + '"/></div>'
        + '<div class="field"><label>暗调状态栏按钮模糊度：<span id="t_tabblur_v">' + (t.tabDimBlur == null ? 8 : t.tabDimBlur) + '</span> px（越大越朦胧；0=无模糊，按钮更清透）</label><input type="range" id="t_tabblur" min="0" max="30" value="' + (t.tabDimBlur == null ? 8 : t.tabDimBlur) + '"/></div>'
        + '<p class="help">开启暗调模式后，本后台与公开端会同步转暗调，可直接在此看到效果；上方「背景/卡片/文字」取色会被暗调强度计算覆盖（主色仍作为强调色）。也可点后台右上角「👁 预览」对照公开端。</p>'
        )
      + '<div class="sub">🖼 壁纸</div>'
      + '<div class="field"><label>壁纸图片（建议横图，会自动压缩）</label><input type="file" id="t_wall" accept="image/*"/><img class="cover-preview" id="t_wall_prev" src="' + (t.wallpaper || '') + '" style="' + (t.wallpaper ? '' : 'display:none') + '"/></div>'
      + '<div class="row"><button class="btn ghost" id="t_wall_clear">清除壁纸</button></div>'
      + '<div class="field"><label>壁纸模糊：<span id="t_blur_v">' + (t.wallpaperBlur || 0) + '</span> px</label><input type="range" id="t_blur" min="0" max="20" value="' + (t.wallpaperBlur || 0) + '"/></div>'
      + '<div class="field"><label>壁纸透明度：<span id="t_op_v">' + (t.wallpaperOpacity == null ? 100 : t.wallpaperOpacity) + '</span> %</label><input type="range" id="t_op" min="0" max="100" value="' + (t.wallpaperOpacity == null ? 100 : t.wallpaperOpacity) + '"/></div>'
      + '<div class="checkbox-row"><input type="checkbox" id="t_wallfull" ' + (t.wallpaperFull ? 'checked' : '') + '/><label for="t_wallfull">全屏壁纸（覆盖到顶栏，背景全透明）</label></div>'
      + collBlock('trans', '🫧 透明度（浅色模式）',
          '<div class="sub">🫧 透明度</div>'
        + '<div class="field"><label>内容气泡透明度：<span id="t_cop_v">' + (t.cardOpacity == null ? 100 : t.cardOpacity) + '</span> %</label><input type="range" id="t_cop" min="10" max="100" value="' + (t.cardOpacity == null ? 100 : t.cardOpacity) + '"/></div>'
        + '<div class="field"><label>浅色模式卡片模糊度：<span id="t_cblur_v">' + (t.cardBlur == null ? 0 : t.cardBlur) + '</span> px（仅浅色模式生效；默认 0 无模糊，越大越朦胧、背景越虚）</label><input type="range" id="t_cblur" min="0" max="30" value="' + (t.cardBlur == null ? 0 : t.cardBlur) + '"/></div>'
        + '<div class="field"><label>导航按钮透明度：<span id="t_bop_v">' + (t.barOpacity == null ? (t.wallpaper ? 55 : 92) : t.barOpacity) + '</span> %</label><input type="range" id="t_bop" min="0" max="100" value="' + (t.barOpacity == null ? (t.wallpaper ? 55 : 92) : t.barOpacity) + '"/></div>'
        + '<p class="help">内容气泡 = 文章/工具/小工具面板等卡片背景（含黑科技页「小工具」内容栏），数值越小越透；导航按钮 = 最上方「文章/黑科技/关于」三个切换按钮（不含上方标题），数值越小越透。</p>'
        )
      + collBlock('article', '📰 文章展示默认（作者徽章 / 副标题 / 来源）',
          '<div class="sub">文章卡片与详情里作者行的默认文案；单篇内容可在编辑页里单独覆盖。</div>'
        + '<div class="field"><label>身份徽章</label><input type="text" id="s_art_badge" value="' + esc((c.articleDisplay && c.articleDisplay.badge) || '') + '" placeholder="如：资深成员"/></div>'
        + '<div class="field"><label>副标题</label><input type="text" id="s_art_sub" value="' + esc((c.articleDisplay && c.articleDisplay.sub) || '') + '" placeholder="如：楼主 · PC端"/></div>'
        + '<div class="field"><label>来源文字</label><input type="text" id="s_art_source" value="' + esc((c.articleDisplay && c.articleDisplay.source) || '') + '" placeholder="如：来自内容盒子"/></div>'
        + '<div class="sub" style="margin-top:10px">📌 置顶栏默认展开（进入栏目时的初始状态）</div>'
        + '<div class="checkbox-row"><input type="checkbox" id="s_pin_open_article" ' + (c.pinDefaultOpen && c.pinDefaultOpen.article ? 'checked' : '') + '/><label for="s_pin_open_article">文章栏置顶默认展开（不勾则收起为单行）</label></div>'
        + '<div class="checkbox-row"><input type="checkbox" id="s_pin_open_tech" ' + (!(c.pinDefaultOpen && c.pinDefaultOpen.tech === false) ? 'checked' : '') + '/><label for="s_pin_open_tech">黑科技栏置顶默认展开（默认勾；不勾则收起为单行）</label></div>'
        + '<p class="help">这里设的是进入栏目时的初始状态；访客手动展开/收起后本次会话内记住用户的选择。</p>'
        + '<p class="help">作者昵称取上方「作者名称」，头像取「应用图标」，均可在本篇内容编辑页单独指定。</p>'
        )
      + collBlock('notice', '📢 强制提示更新（进入即弹窗 · 默认收纳）', noticeInner)
      + collBlock('banner', '🎠 顶部轮播横幅（自动滑动）', bannerInner(c))
      + '<div class="row" style="margin-top:18px"><button class="btn" id="s_save">保存设置</button></div>'
      + '<p class="help">设置保存在本机草稿中，点「发布」推上线后所有人可见。改配色/壁纸时已实时预览本页效果。</p></div>';

    // 关于页文案（公开端「关于」页自定义）
    const aboutBlock = '<div class="sub">📱 关于页文案（公开端「关于」页自定义）</div>'
      + '<div class="field"><label>「关于本应用」说明（支持换行）</label><textarea id="s_about_app" class="auth-textarea">' + esc(c.aboutApp || '') + '</textarea></div>'
      + '<div class="field"><label>「安装 APP」说明文字（支持换行）</label><textarea id="s_install_text" class="auth-textarea">' + esc(c.installText || '') + '</textarea></div>';
    panel.insertAdjacentHTML('beforeend', aboutBlock);

    // 后台「站点设置」折叠分组：点标题头展开/收拢，状态本机记忆（默认收纳）
    panel.querySelectorAll('.coll-head').forEach(function (h) {
      h.addEventListener('click', function () {
        const g = h.closest('.coll-group');
        const body = g.querySelector('.coll-body');
        const willOpen = body.style.display === 'none';
        body.style.display = willOpen ? '' : 'none';
        g.classList.toggle('closed', !willOpen);
        try { localStorage.setItem('cb_admin_coll_' + g.dataset.gid, willOpen ? '1' : '0'); } catch (e) {}
      });
    });

    // ===== 强制提示更新：表单 → 实时小预览 → 同步到公开端预览 iframe =====
    let noticeIcon = n.icon || '';
    function noticeFormCfg() {
      return {
        enabled: $('#n_enabled').checked,
        mode: $('#n_mode').value,
        theme: $('#n_theme').value,
        accent: $('#n_accent').value,
        title: $('#n_title').value.trim(),
        text: $('#n_text').value,
        icon: noticeIcon,
        buttonText: $('#n_btn_text').value.trim(),
        buttonUrl: ($('#n_btn_url').value || '').trim(),
        closeOpacity: Math.max(0, Math.min(100, parseInt($('#n_close').value, 10) || 0)),
        everyTime: $('#n_every').checked
      };
    }
    function syncNoticeDraft(applyToContent) {
      const cfg = noticeFormCfg();
      const cv = $('#n_close_v');
      if (cv) cv.textContent = cfg.closeOpacity;
      const mini = $('#n_mini');
      if (mini && window.CBNotice) mini.innerHTML = window.CBNotice.html(cfg, { force: true, inline: true, preview: true });
      // 初始化只画预览，不把「看了一眼设置」误当成改动写进草稿
      if (applyToContent === false) return;
      if (content && content.config) content.config.updateNotice = cfg;
      pushPreview();
    }
    ['n_enabled', 'n_mode', 'n_theme', 'n_accent', 'n_title', 'n_text', 'n_btn_text', 'n_btn_url', 'n_every', 'n_close'].forEach(function (id) {
      const el = $('#' + id);
      if (!el) return;
      const onEdit = function () { syncNoticeDraft(true); };
      el.addEventListener('input', onEdit);
      el.addEventListener('change', onEdit);
    });
    $('#n_icon_file').onchange = async function (e) {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        noticeIcon = await CBStore.fileToResizedDataURL(file, 256, 0.9);
        $('#n_icon_prev').src = noticeIcon;
        $('#n_icon_prev').style.display = 'block';
        syncNoticeDraft();
      } catch (err) { toast('图标处理失败'); }
    };
    $('#n_icon_clear').onclick = function () {
      noticeIcon = '';
      $('#n_icon_prev').src = '';
      $('#n_icon_prev').style.display = 'none';
      syncNoticeDraft();
    };
    $('#n_fullpreview').onclick = function () {
      if (!window.CBNotice) return;
      window.CBNotice.mount(Object.assign({}, noticeFormCfg(), { enabled: true }), { force: true, preview: true });
      toast('预览已弹出，点右上角 × 关闭');
    };
    syncNoticeDraft(false);

    let wallData = t.wallpaper || '';
    let iconData = (content.config && content.config.icon) || '';

    $('#s_icon').onchange = async function (e) {
      const file = e.target.files[0];
      if (!file) return;
      try {
        iconData = await CBStore.fileToResizedDataURL(file, 512, 0.95);
        $('#s_icon_prev').src = iconData;
        $('#s_icon_prev').style.display = 'block';
        CBStore.applyIcon(iconData);
        if (content && content.config) content.config.icon = iconData;
        pushPreview();
      } catch (err) { toast('图片处理失败'); }
    };
    $('#s_icon_clear').onclick = function () {
      iconData = ''; $('#s_icon_prev').src = ''; $('#s_icon_prev').style.display = 'none'; CBStore.applyIcon('');
      if (content && content.config) content.config.icon = '';
      pushPreview();
    };

    function liveTheme() {
      const t = {
        primary: $('#t_primary').value,
        bg: $('#t_bg').value,
        card: $('#t_card').value,
        text: $('#t_text').value,
        wallpaper: wallData,
        wallpaperBlur: parseInt($('#t_blur').value, 10),
        wallpaperOpacity: parseInt($('#t_op').value, 10),
        wallpaperFull: $('#t_wallfull').checked,
        cardOpacity: parseInt($('#t_cop').value, 10),
        cardBlur: parseInt($('#t_cblur').value, 10),
        tabDimOpacity: parseInt($('#t_tabop').value, 10),
        tabDimBlur: parseInt($('#t_tabblur').value, 10),
        barOpacity: parseInt($('#t_bop').value, 10),
        dimMode: $('#t_dim').checked,
        dimLevel: parseInt($('#t_dimlevel').value, 10),
        dimCardOpacity: parseInt($('#t_dimcard').value, 10),
        dimBlur: parseInt($('#t_dimblur').value, 10)
      };
      const _on = getAdminDim();
      CBStore.applyTheme(_on ? Object.assign({}, t, { dimMode: true }) : t, { skipDim: !_on });
      // 实时同步到预览（无需点保存也能在预览看到配色/壁纸/暗调变化）
      if (content && content.config) content.config.theme = t;
      $('#t_blur_v').textContent = $('#t_blur').value;
      $('#t_op_v').textContent = $('#t_op').value;
      $('#t_cop_v').textContent = $('#t_cop').value;
      $('#t_cblur_v').textContent = $('#t_cblur').value;
      $('#t_bop_v').textContent = $('#t_bop').value;
      $('#t_dim_v').textContent = $('#t_dimlevel').value;
      $('#t_dimcard_v').textContent = $('#t_dimcard').value;
      $('#t_dimblur_v').textContent = $('#t_dimblur').value;
      $('#t_tabop_v').textContent = $('#t_tabop').value;
      $('#t_tabblur_v').textContent = $('#t_tabblur').value;
      pushPreview();
    }

    ['t_primary', 't_bg', 't_card', 't_text'].forEach(function (id) {
      const node = $('#' + id);
      if (node) node.addEventListener('input', liveTheme);
    });
    $('#t_blur').addEventListener('input', liveTheme);
    $('#t_op').addEventListener('input', liveTheme);
    $('#t_cop').addEventListener('input', liveTheme);
    $('#t_cblur').addEventListener('input', liveTheme);
    $('#t_bop').addEventListener('input', liveTheme);
    $('#t_dim').addEventListener('change', liveTheme);
    $('#t_dimlevel').addEventListener('input', liveTheme);
    $('#t_dimcard').addEventListener('input', liveTheme);
    $('#t_dimblur').addEventListener('input', liveTheme);
    $('#t_tabop').addEventListener('input', liveTheme);
    $('#t_tabblur').addEventListener('input', liveTheme);

    $('#t_dark').onclick = function () {
      $('#t_primary').value = '#07c160'; $('#t_bg').value = '#0f1115';
      $('#t_card').value = '#1a1d23'; $('#t_text').value = '#e6e8eb';
      liveTheme();
    };
    $('#t_reset').onclick = function () {
      $('#t_primary').value = '#07c160'; $('#t_bg').value = '#f5f6f8';
      $('#t_card').value = '#ffffff'; $('#t_text').value = '#1f2329';
      liveTheme();
    };

    $('#t_wall').onchange = async function (e) {
      const file = e.target.files[0];
      if (!file) return;
      try {
        wallData = await CBStore.fileToResizedDataURL(file, 1400, 0.8);
        $('#t_wall_prev').src = wallData;
        $('#t_wall_prev').style.display = 'block';
        liveTheme();
      } catch (err) { toast('图片处理失败'); }
    };
    $('#t_wall_clear').onclick = function () {
      wallData = ''; $('#t_wall_prev').src = ''; $('#t_wall_prev').style.display = 'none'; liveTheme();
    };

    $('#s_save').onclick = function () {
      content.config = content.config || {};
      content.config.siteTitle = $('#s_title').value.trim();
      content.config.siteDesc = $('#s_desc').value.trim();
      content.config.author = { name: $('#s_author').value.trim(), intro: $('#s_author_intro').value };
      content.config.articleDisplay = {
        badge: $('#s_art_badge').value.trim(),
        sub: $('#s_art_sub').value.trim(),
        source: $('#s_art_source').value.trim()
      };
      // v118：置顶栏默认展开（文章栏/黑科技栏独立）
      content.config.pinDefaultOpen = {
        article: $('#s_pin_open_article') ? $('#s_pin_open_article').checked : false,
        tech: $('#s_pin_open_tech') ? $('#s_pin_open_tech').checked : true
      };
      content.config.showTools = $('#s_tools').checked;
      content.config.apkUrl = ($('#s_apk').value || '').trim();
      content.config.icon = iconData;
      content.config.aboutApp = $('#s_about_app').value;
      content.config.installText = $('#s_install_text').value;
      content.config.theme = {
        primary: $('#t_primary').value,
        bg: $('#t_bg').value,
        card: $('#t_card').value,
        text: $('#t_text').value,
        wallpaper: wallData,
        wallpaperBlur: parseInt($('#t_blur').value, 10),
        wallpaperOpacity: parseInt($('#t_op').value, 10),
        wallpaperFull: $('#t_wallfull').checked,
        cardOpacity: parseInt($('#t_cop').value, 10),
        cardBlur: parseInt($('#t_cblur').value, 10),
        tabDimOpacity: parseInt($('#t_tabop').value, 10),
        tabDimBlur: parseInt($('#t_tabblur').value, 10),
        barOpacity: parseInt($('#t_bop').value, 10),
        dimMode: $('#t_dim').checked,
        dimLevel: parseInt($('#t_dimlevel').value, 10),
        dimCardOpacity: parseInt($('#t_dimcard').value, 10),
        dimBlur: parseInt($('#t_dimblur').value, 10)
      };
      content.config.updateNotice = noticeFormCfg();
      CBStore.saveDraft(content);
      toast('已保存');
    };

    // ===== 顶部轮播横幅：配置交互 =====
    const bnEnabled = $('#b_enabled');
    const bnInterval = $('#b_interval');
    const bnList = $('#bn_list');
    const bnPosSeg = $('#b_position');
    let bnPosition = (content.config.banner && content.config.banner.position) || 'above';
    let bnItems = JSON.parse(JSON.stringify((content.config.banner && content.config.banner.items) || []));
    let bnEditIdx = -1;          // >=0 表示正在编辑该卡片
    let bnUploadData = '';       // 当前上传压缩后的图片 dataURL

    function bnCommit() {
      content.config.banner = Object.assign(content.config.banner || {}, {
        enabled: bnEnabled ? bnEnabled.checked : true,
        position: bnPosition,
        interval: bnInterval ? Math.max(1200, parseInt(bnInterval.value, 10) || 3500) : 3500,
        items: bnItems
      });
      CBStore.saveDraft(content);
      pushPreview(); // 本项目 saveDraft 不含预览推送，手动补上，保证后台改动实时可见
    }
    function bnResetForm() {
      bnEditIdx = -1; bnUploadData = '';
      ['b_img_url', 'b_title', 'b_desc', 'b_url'].forEach(function (id) { const el = $('#' + id); if (el) el.value = ''; });
      const f = $('#b_img_file'); if (f) f.value = '';
      const pv = $('#b_img_prev'); if (pv) { pv.src = ''; pv.style.display = 'none'; }
      const add = $('#b_add'); if (add) add.textContent = '添加卡片';
    }
    function bnRedrawList() {
      if (!bnList) return;
      let rows = '';
      bnItems.forEach(function (it, i) {
        const thumb = it.image ? '<img class="bn-thumb" src="' + esc(it.image) + '" alt=""/>' : '<div class="bn-thumb bn-thumb-ph">无图</div>';
        rows += '<div class="card adm-card" style="padding:10px 12px;margin-bottom:8px">'
          + '<div class="bn-adm-row">' + thumb
          + '<div class="bn-adm-meta"><div class="card-title" style="font-size:14px">' + (i + 1) + '. ' + esc(it.title || '（未命名）') + '</div>'
          + '<p class="card-desc" style="word-break:break-all">' + esc(it.url || '（未填链接，点击不跳转）') + '</p></div></div>'
          + '<div class="adm-actions">'
          + '<button class="btn ghost" data-bn-up="' + i + '">↑ 上移</button>'
          + '<button class="btn ghost" data-bn-down="' + i + '">↓ 下移</button>'
          + '<button class="btn ghost" data-bn-edit="' + i + '">编辑</button>'
          + '<button class="btn danger" data-bn-del="' + i + '">删除</button></div></div>';
      });
      bnList.innerHTML = rows || '<div class="empty">还没有轮播卡片，在下方添加</div>';
      bnBindListBtns();
    }
    function bnBindListBtns() {
      bnList.querySelectorAll('[data-bn-up]').forEach(function (btn) {
        btn.onclick = function () { const i = +btn.dataset.bnUp; if (i > 0) { const t = bnItems[i]; bnItems[i] = bnItems[i - 1]; bnItems[i - 1] = t; bnRedrawList(); bnCommit(); } };
      });
      bnList.querySelectorAll('[data-bn-down]').forEach(function (btn) {
        btn.onclick = function () { const i = +btn.dataset.bnDown; if (i < bnItems.length - 1) { const t = bnItems[i]; bnItems[i] = bnItems[i + 1]; bnItems[i + 1] = t; bnRedrawList(); bnCommit(); } };
      });
      bnList.querySelectorAll('[data-bn-del]').forEach(function (btn) {
        btn.onclick = function () { if (!confirm('确定删除这张轮播卡片？')) return; bnItems.splice(+btn.dataset.bnDel, 1); bnRedrawList(); bnCommit(); };
      });
      bnList.querySelectorAll('[data-bn-edit]').forEach(function (btn) {
        btn.onclick = function () {
          const i = +btn.dataset.bnEdit; const it = bnItems[i]; if (!it) return;
          bnEditIdx = i; bnUploadData = it.image || '';
          $('#b_img_url').value = ''; $('#b_title').value = it.title || ''; $('#b_desc').value = it.desc || ''; $('#b_url').value = it.url || '';
          const pv = $('#b_img_prev'); if (pv && it.image) { pv.src = it.image; pv.style.display = 'block'; }
          const add = $('#b_add'); if (add) { add.textContent = '保存修改'; add.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
        };
      });
    }
    if (bnEnabled) bnEnabled.addEventListener('change', bnCommit);
    if (bnInterval) bnInterval.addEventListener('input', function () { const v = $('#b_interval_v'); if (v) v.textContent = bnInterval.value; bnCommit(); });
    if (bnPosSeg) bnPosSeg.querySelectorAll('button').forEach(function (btn) {
      btn.addEventListener('click', function () {
        bnPosition = btn.dataset.v;
        bnPosSeg.querySelectorAll('button').forEach(function (x) { x.classList.remove('active'); });
        btn.classList.add('active');
        bnCommit();
      });
    });

    const bFile = $('#b_img_file');
    if (bFile) bFile.onchange = async function (e) {
      const f = e.target.files && e.target.files[0]; if (!f) return;
      try {
        bnUploadData = await CBStore.fileToResizedDataURL(f, 1000, 0.85);
        const pv = $('#b_img_prev'); if (pv) { pv.src = bnUploadData; pv.style.display = 'block'; }
      } catch (err) { toast('图片处理失败'); }
    };
    const bAdd = $('#b_add');
    if (bAdd) bAdd.onclick = function () {
      const urlVal = ($('#b_img_url').value || '').trim();
      const image = /^https?:\/\//i.test(urlVal) ? urlVal : bnUploadData;
      if (!image) { toast('请上传图片或填写图片网址'); return; }
      const link = ($('#b_url').value || '').trim();
      if (link && !/^https?:\/\//i.test(link)) { toast('跳转链接需以 http:// 或 https:// 开头'); return; }
      const obj = { id: CBStore.uid(), image: image, title: ($('#b_title').value || '').trim(), desc: ($('#b_desc').value || '').trim(), url: link };
      const wasEdit = bnEditIdx >= 0; // 先记下，bnResetForm 会把 bnEditIdx 清掉
      if (bnEditIdx >= 0 && bnItems[bnEditIdx]) { obj.id = bnItems[bnEditIdx].id; bnItems[bnEditIdx] = obj; }
      else bnItems.push(obj);
      bnResetForm(); bnRedrawList(); bnCommit(); toast(wasEdit ? '已保存修改' : '已添加卡片');
    };
    const bReset = $('#b_reset');
    if (bReset) bReset.onclick = bnResetForm;
    if (bnList) bnBindListBtns();
  }

  function defaultToolsConfig() {
    return [
      { id: 't_base64', name: '🔐 Base64 编解码', engine: 'base64', enabled: true, order: 1 },
      { id: 't_counter', name: '🔢 字数统计', engine: 'counter', enabled: true, order: 2 },
      { id: 't_timestamp', name: '⏱ 时间戳转换', engine: 'timestamp', enabled: true, order: 3 },
      { id: 't_text', name: '📝 文本处理', engine: 'text', enabled: true, order: 4 },
      { id: 't_color', name: '🎨 颜色转换 HEX⇄RGB', engine: 'color', enabled: true, order: 5 },
      { id: 't_qrcode', name: '🔳 二维码生成', engine: 'qrcode', enabled: true, order: 6 },
      { id: 't_stego', name: '🖼 图片隐写术（藏密）', engine: 'stego', enabled: true, order: 7 },
      { id: 't_imgcompress', name: '🖼 图片压缩', engine: 'imgcompress', enabled: true, order: 8 },
      { id: 't_pomodoro', name: '🍅 番茄钟', engine: 'pomodoro', enabled: true, order: 9 }
    ];
  }

  function renderGuide(panel) {
    const g = (content.config && content.config.guide) || {};
    // 固定正式地址：不依赖当前页面 origin（本地/预览容器会拿到 127.0.0.1）
    const guideUrl = DEFAULT_INSTALL_URL;
    panel.innerHTML = '<div class="admin-list">'
      + '<div class="sub">📥 引导下载页（独立网页 <code>guide.html</code>，用于引导用户下载安装 APK）</div>'
      + '<div class="guide-preview-box"><div class="gpb-lbl">📱 实时预览（根据下方设置即时更新，预览内按钮不会真正跳转 / 下载）</div>'
      + '<div class="gpb-frame"><iframe id="g_preview" class="gpb-iframe" title="引导页预览"></iframe></div></div>'
      + '<div class="checkbox-row"><input type="checkbox" id="g_enabled" ' + (g.enabled ? 'checked' : '') + '/><label for="g_enabled">启用引导页（关闭时访问引导页显示「未配置」占位）</label></div>'
      + '<div class="field"><label>页面标题</label><input type="text" id="g_title" value="' + esc(g.title || '') + '" placeholder="如：内容盒子"/></div>'
      + '<div class="field"><label>副标题 / 应用名</label><input type="text" id="g_subtitle" value="' + esc(g.subtitle || '') + '" placeholder="如：你的随身内容工具"/></div>'
      + '<div class="field"><label>内容介绍（支持换行）</label><textarea id="g_intro" class="auth-textarea">' + esc(g.intro || '') + '</textarea></div>'
      + '<div class="field"><label>APK 直装链接（留空则使用「站点设置」里的 APK 链接）</label><input type="text" id="g_apk" value="' + esc(g.apkUrl || '') + '" placeholder="https://.../app.apk?sharecode=..."/></div>'
      + '<div class="field"><label>安装按钮文字</label><input type="text" id="g_btn" value="' + esc(g.buttonText || '立即下载安装') + '"/></div>'
      + '<div class="field"><label>图标 / Logo（上传图片，自动居中裁剪为 256×256 方形图标）</label>'
      + '<div class="icon-upload"><div class="icon-prev" id="g_icon_prev">' + (g.icon ? '<img src="' + esc(g.icon) + '" alt="icon"/>' : '<span class="ph">预览</span>') + '</div>'
      + '<div class="icon-actions"><input type="file" id="g_icon_file" accept="image/*" style="display:none">'
      + '<button type="button" class="btn ghost" id="g_icon_pick">选择图片</button>'
      + (g.icon ? '<button type="button" class="btn ghost" id="g_icon_del">移除</button>' : '') + '</div></div>'
      + '<p class="help">支持横屏 / 竖屏 / 长图，上传后自动缩放并居中裁剪为 256×256 方形图标，无需手动处理尺寸。</p></div>'
      + '<div class="row" style="margin-top:14px"><button class="btn" id="g_save">保存引导页设置</button>'
      + '<a class="btn ghost" id="g_open" href="' + esc(DEFAULT_INSTALL_URL) + '" target="_blank" rel="noopener">👁 打开引导页</a></div>'
      + '<div class="guide-url-box"><div class="gub-lbl">引导页独立地址（可直接发送给用户）</div>'
      + '<div class="gub-row"><input class="gub-input" id="g_url" type="text" readonly value="' + esc(guideUrl) + '">'
      + '<button type="button" class="btn ghost" id="g_url_cp">复制</button></div>'
      + '<div class="gub-full">' + esc(guideUrl) + '</div>'
      + '<p class="help">该地址即引导页独立链接，可在「站点设置 → APK 直装链接」里指向它作为统一下载入口。</p></div>';

    var currentIcon = g.icon || '';
    var pickBtn = $('#g_icon_pick');
    var fileInput = $('#g_icon_file');
    var prev = $('#g_icon_prev');
    if (pickBtn && fileInput) {
      pickBtn.onclick = function () { fileInput.click(); };
      fileInput.onchange = function () {
        var f = fileInput.files && fileInput.files[0];
        if (!f) return;
        resizeImageToSquare(f, 256, function (dataUrl) {
          currentIcon = dataUrl;
          if (prev) prev.innerHTML = '<img src="' + dataUrl + '" alt="icon"/>';
          updatePreview();
          toast('图标已裁剪，保存后生效');
        }, function (err) { toast('图片处理失败：' + err); });
      };
    }
    var delBtn = $('#g_icon_del');
    if (delBtn) delBtn.onclick = function () { currentIcon = ''; if (prev) prev.innerHTML = '<span class="ph">预览</span>'; if (fileInput) fileInput.value = ''; updatePreview(); };

    var urlCp = $('#g_url_cp');
    if (urlCp) urlCp.onclick = function () {
      var inp = $('#g_url');
      var doCopy = function (text) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(function () { toast('地址已复制'); }, function () { toast('复制失败，请手动复制'); });
        } else { toast('当前环境不支持复制'); }
      };
      if (inp) { inp.focus(); inp.select(); doCopy(inp.value); }
    };

    // ---- 引导页实时预览：用 iframe 加载一份与 guide.html 同源渲染，注入当前表单值 ----
    var GUIDE_CSS = ':root{--g-primary:#07c160;--g-primary-d:#06a653;--g-bg:#f2f5f8;--g-card:#fff;--g-text:#1f2329;--g-sub:#8a9099}'
      + '*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}html,body{margin:0;padding:0}'
      + 'body{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei","Helvetica Neue",Arial,sans-serif;'
      + 'background:linear-gradient(160deg,#e9f7ef 0%,var(--g-bg) 45%);color:var(--g-text);min-height:100vh;'
      + 'display:flex;align-items:center;justify-content:center;padding:24px 16px}'
      + '.guide-wrap{width:100%;max-width:420px}.guide-card{background:var(--g-card);border-radius:22px;padding:34px 24px 28px;'
      + 'text-align:center;box-shadow:0 12px 40px rgba(7,193,96,.12)}'
      + '.g-icon{width:96px;height:96px;border-radius:22px;object-fit:cover;margin:0 auto 18px;display:block;box-shadow:0 6px 18px rgba(0,0,0,.12)}'
      + '.g-title{font-size:24px;font-weight:700;margin:0 0 6px;letter-spacing:.5px}.g-sub{font-size:14px;color:var(--g-sub);margin:0 0 20px}'
      + '.g-intro{font-size:15px;line-height:1.75;color:#3a3f47;text-align:left;background:#f6f8fa;border-radius:14px;'
      + 'padding:16px 18px;margin:0 0 22px;white-space:pre-wrap;word-break:break-word}'
      + '.g-btn{display:block;width:100%;border:none;background:linear-gradient(180deg,var(--g-primary),var(--g-primary-d));'
      + 'color:#fff;font-size:17px;font-weight:600;padding:16px;border-radius:14px;margin-bottom:12px;box-shadow:0 8px 20px rgba(7,193,96,.32)}'
      + '.g-copy{display:block;width:100%;border:1px solid #d7dde3;background:#fff;color:#5a6470;font-size:14px;padding:12px;border-radius:12px}'
      + '.g-tip{font-size:13px;color:var(--g-sub);margin:16px 0 0;line-height:1.6}'
      + '.g-empty{text-align:center;color:var(--g-sub);padding:40px 10px;font-size:15px;line-height:1.8}.g-empty .em{font-size:40px;display:block;margin-bottom:12px}';

    function buildGuideHtml(f) {
      var inner;
      if (!f.enabled) {
        inner = '<div class="g-empty"><span class="em">📦</span>引导页尚未配置<br>请在内容盒子后台「引导页」中编辑并发布</div>';
      } else {
        var title = f.title || '下载安装';
        var sub = f.subtitle || '';
        var intro = f.intro || '';
        var apk = f.apkUrl || '';
        var btn = f.buttonText || '立即下载安装';
        var h = '';
        if (f.icon) h += '<img class="g-icon" src="' + esc(f.icon) + '" alt="icon"/>';
        h += '<h1 class="g-title">' + esc(title) + '</h1>';
        if (sub) h += '<p class="g-sub">' + esc(sub) + '</p>';
        if (intro) h += '<div class="g-intro">' + esc(intro).replace(/\n/g, '<br>') + '</div>';
        if (apk) {
          h += '<button class="g-btn" disabled>' + esc(btn) + '</button>';
          h += '<button class="g-copy" disabled>复制下载链接</button>';
        } else {
          h += '<div class="g-tip">尚未配置安装包链接，请联系管理员。</div>';
        }
        h += '<p class="g-tip">下载完成后，按系统提示完成安装即可使用。</p>';
        inner = h;
      }
      return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        + '<style>' + GUIDE_CSS + '</style></head><body><div class="guide-wrap"><div class="guide-card" id="card">' + inner + '</div></div></body></html>';
    }

    function updatePreview() {
      var siteTitle = (content.config && content.config.siteTitle) || '下载安装';
      var f = {
        enabled: $('#g_enabled').checked,
        title: $('#g_title').value.trim() || siteTitle,
        subtitle: $('#g_subtitle').value.trim(),
        intro: $('#g_intro').value,
        apkUrl: $('#g_apk').value.trim(),
        buttonText: ($('#g_btn').value || '').trim(),
        icon: currentIcon
      };
      var ifr = $('#g_preview');
      if (ifr) ifr.srcdoc = buildGuideHtml(f);
    }

    ['g_enabled', 'g_title', 'g_subtitle', 'g_intro', 'g_apk', 'g_btn'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) { el.addEventListener('input', updatePreview); el.addEventListener('change', updatePreview); }
    });
    updatePreview();

    $('#g_save').onclick = function () {
      content.config = content.config || {};
      content.config.guide = {
        enabled: $('#g_enabled').checked,
        title: $('#g_title').value.trim(),
        subtitle: $('#g_subtitle').value.trim(),
        intro: $('#g_intro').value,
        apkUrl: ($('#g_apk').value || '').trim(),
        buttonText: ($('#g_btn').value || '立即下载安装').trim(),
        icon: currentIcon
      };
      CBStore.saveDraft(content);
      toast('已保存（点「发布」推上线后生效）');
    };
  }

  // 上传图片居中裁剪为 size×size 正方形（兼容横屏/竖屏/长图），输出 PNG dataURL
  function resizeImageToSquare(file, size, cb, errCb) {
    var reader = new FileReader();
    reader.onload = function (e) {
      var img = new Image();
      img.onload = function () {
        try {
          var w = img.width, h = img.height;
          var side = Math.min(w, h);
          var sx = (w - side) / 2, sy = (h - side) / 2;
          var canvas = document.createElement('canvas');
          canvas.width = size; canvas.height = size;
          var ctx = canvas.getContext('2d');
          ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
          cb(canvas.toDataURL('image/png'));
        } catch (err) { errCb && errCb(err && err.message ? err.message : '处理失败'); }
      };
      img.onerror = function () { errCb && errCb('图片解码失败'); };
      img.src = e.target.result;
    };
    reader.onerror = function () { errCb && errCb('文件读取失败'); };
    reader.readAsDataURL(file);
  }

  function renderTools(panel) {
    const c = (content.config = content.config || {});
    pruneDeadTools(content); // 打开工具面板时先清一遍已删除引擎的死工具，防止旧草稿残留显示
    let tools = c.tools;
    if (!Array.isArray(tools) || !tools.length) { tools = c.tools = defaultToolsConfig(); }

    function renumber() { tools.forEach(function (t, i) { t.order = i + 1; }); }

    function draw() {
      const engines = (window.CBTools ? CBTools.engines() : []);
      let rows = '';
      tools.forEach(function (t, i) {
        const eng = engines.find(function (e) { return e.id === t.engine; });
        const engName = eng ? eng.name : ('未知：' + t.engine);
        rows += '<div class="card adm-card" style="padding:12px;margin-bottom:8px">'
          + '<div class="card-body">'
          + '<div class="card-title" style="font-size:14px">' + esc(t.name) + '</div>'
          + '<p class="card-desc">引擎：' + esc(engName) + '</p></div>'
          + '<div class="adm-actions">'
          + '<button class="btn ghost" data-up="' + i + '">↑ 上移</button>'
          + '<button class="btn ghost" data-down="' + i + '">↓ 下移</button>'
          + '<label class="tool-toggle"><input type="checkbox" data-on="' + i + '" ' + (t.enabled !== false ? 'checked' : '') + '/> 显示</label>'
          + '<button class="btn ghost" data-rename="' + i + '">改名</button>'
          + '<button class="btn danger" data-del="' + i + '">删除</button>'
          + '</div></div>';
      });

      const links = (c.links || []).slice();
      const groups = (c.linkGroups = c.linkGroups || []);
      // 归一化：确保每个分组（含「未分组」）的 order 连续 1..n，兼容旧草稿缺失/重复的 order
      [null].concat(groups.map(function (g) { return g.id; })).forEach(function (gid) {
        (c.links || []).filter(function (l) { return (l.groupId || null) === gid; })
          .sort(function (a, b) { return (a.order || 0) - (b.order || 0); })
          .forEach(function (x, k) { x.order = k + 1; });
      });
      // 注意：data-g-sel 必须存「快捷方式自身 id」，才能在 onchange 里反查到该条链接写入 groupId
      function groupSelect(linkId, selectedGroupId) {
        return '<select class="link-group-sel" data-g-sel="' + (linkId || '') + '">'
          + '<option value="">未分组</option>'
          + groups.slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0); })
            .map(function (g) { return '<option value="' + g.id + '" ' + (selectedGroupId === g.id ? 'selected' : '') + '>' + esc(g.name) + '</option>'; })
            .join('')
          + '</select>';
      }
      // 取某合集（或「未分组」）下的快捷方式，按 order 排序
      function linksOfGroup(gid) {
        return links.filter(function (l) { return (l.groupId || null) === gid; })
          .sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
      }
      // 在同组合内上移 / 下移：真正移动位置并重新编号 1..n（即使初始 order 重复/缺失也能正确换序）
      function moveLink(id, dir) {
        try {
          const lk = (c.links || []).find(function (x) { return x.id === id; });
          if (!lk) return;
          const gid = (lk.groupId || null);
          const arr = (c.links || []).filter(function (l) { return (l.groupId || null) === gid; })
            .sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
          const i = arr.findIndex(function (x) { return x.id === id; });
          if (i < 0) return;
          const j = i + dir;
          if (j < 0 || j >= arr.length) return; // 已在顶端 / 底端，无需移动
          const item = arr.splice(i, 1)[0];
          arr.splice(j, 0, item);
          arr.forEach(function (x, k) { x.order = k + 1; }); // 重新连续编号，确保换序可见
          CBStore.saveDraft(content);
          draw();
          toast(dir < 0 ? '已上移' : '已下移');
        } catch (e) {
          toast('排序失败：' + (e && e.message ? e.message : e));
        }
      }
      // 单条快捷方式卡片（含合集下拉 + 组内排序 ↑↓ + 编辑/删除）
      function linkCard(lk) {
        const ic = lk.icon ? '<img class="link-ic" src="' + esc(lk.icon) + '" alt=""/>' : '';
        return '<div class="card adm-card" style="padding:12px;margin-bottom:8px">'
          + '<div class="card-body">'
          + '<div class="adm-link-head">'
          + (ic ? ic : '')
          + '<div class="card-title" style="font-size:14px">' + esc(lk.title) + '</div></div>'
          + (lk.description ? '<p class="card-desc">' + esc(lk.description) + '</p>' : '')
          + '<p class="card-desc" style="word-break:break-all">' + esc(lk.url) + '</p></div>'
          + '<div class="adm-actions"><span class="tool-toggle">合集：' + groupSelect(lk.id, lk.groupId) + '</span>'
          + '<button class="btn ghost" data-toggle-url="' + lk.id + '">' + (lk.showUrl !== false ? '🌐 网址·显示' : '🚫 网址·隐藏') + '</button>'
          + '<button class="btn ghost" data-l-up="' + lk.id + '">↑ 上移</button>'
          + '<button class="btn ghost" data-l-down="' + lk.id + '">↓ 下移</button>'
          + '<button class="btn ghost" data-edit-link="' + lk.id + '">编辑</button>'
          + '<button class="btn danger" data-del-link="' + lk.id + '">删除</button></div></div>';
      }
      let linkRows = links.length ? '' : '<div class="empty">还没有热门工具</div>';
      if (links.length) {
        const gList = groups.slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
        gList.forEach(function (g) {
          const items = linksOfGroup(g.id);
          if (!items.length) return;
          linkRows += '<div class="adm-group-title">📁 ' + esc(g.name) + '（' + items.length + ' 个 · 可用 ↑↓ 排序）</div>';
          items.forEach(function (lk) { linkRows += linkCard(lk); });
        });
        const ungr = linksOfGroup(null);
        if (ungr.length) {
          linkRows += '<div class="adm-group-title">📂 未分组（' + ungr.length + ' 个 · 可用 ↑↓ 排序）</div>';
          ungr.forEach(function (lk) { linkRows += linkCard(lk); });
        }
      }

      let groupRows = groups.length ? '' : '<div class="empty">还没有合集</div>';
      groups.slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0); }).forEach(function (g, idx, arr) {
        const cnt = links.filter(function (l) { return l.groupId === g.id; }).length;
        groupRows += '<div class="card adm-card" style="padding:10px 12px;margin-bottom:8px"><div class="card-body">'
          + '<div class="card-title" style="font-size:14px;cursor:pointer" data-g-edit="' + g.id + '">' + esc(g.emoji || '📁') + ' ' + esc(g.name)
          + (g.subtitle ? '<span style="font-size:11px;color:var(--muted);font-weight:400"> · ' + esc(g.subtitle) + '</span>' : '') + '</div>'
          + '<p class="card-desc">' + cnt + ' 个快捷方式</p></div>'
          + '<div class="adm-actions">'
          + (idx > 0 ? '<button class="btn ghost" data-g-up="' + g.id + '">↑</button>' : '')
          + (idx < arr.length - 1 ? '<button class="btn ghost" data-g-down="' + g.id + '">↓</button>' : '')
          + '<button class="btn ghost" data-g-ren="' + g.id + '">编辑</button>'
          + '<button class="btn danger" data-g-del="' + g.id + '">取消合集</button></div></div>';
      });

      panel.innerHTML = '<div class="admin-list">'
        + '<div class="sub">🧰 小工具（公开端「黑科技」里的「黑科技 · 小工具」逐条显示）</div>'
        + '<div id="tool_list">' + rows + '</div>'
        + '<div class="row" style="margin:6px 0 18px"><button class="btn" id="tk_add">+ 添加工具</button><button class="btn ghost" id="tk_save">保存</button></div>'
        + '<div class="sub">📁 合集（把工具分组归类，公开端「热门工具集合」按合集折叠展示）</div>'
        + '<div id="group_list">' + groupRows + '</div>'
        + '<div class="row" style="margin:6px 0 18px"><button class="btn" id="g_add">+ 新建合集</button></div>'
        + '<div class="sub">🔥 热门工具（可上传图标、写介绍；用上方「合集」下拉把工具归入合集）</div>'
        + '<div class="field"><label>名称</label><input type="text" id="lk_title" placeholder="如：我的博客"/></div>'
        + '<div class="field"><label>网址（需以 http:// 或 https:// 开头）</label><input type="text" id="lk_url" placeholder="https://..."/></div>'
        + '<div class="field"><label>链接介绍（可选，显示在名称下方）</label><input type="text" id="lk_desc" placeholder="一句话描述这个链接"/></div>'
        + '<div class="field"><label>图标（可选，上传图片，建议 256×256）</label><input type="file" id="lk_icon" accept="image/*"/><img class="cover-preview" id="lk_icon_prev" style="display:none"/></div>'
        + '<div class="checkbox-row"><label class="switch"><input type="checkbox" id="lk_showurl" checked/><span class="slider"></span></label><label for="lk_showurl">在公开端展示网址（关闭后卡片只显示名称与介绍）</label></div>'
        + '<div class="row"><button class="btn" id="lk_add">添加快捷方式</button><button class="btn ghost" id="lk_save">保存更改</button></div>'
        + '<div id="lk_list" style="margin-top:14px">' + linkRows + '</div>'
        + '<p class="help">「添加快捷方式」即新增一条；「保存更改」保存本区全部改动（含合集归属、图标、介绍）。改完点顶部「发布」推上线后所有人可见。合集可新建 / 编辑（名称、emoji 图标、副标题）/ 取消（取消后其下快捷方式回到「未分组」）/ 用 ↑↓ 排序；每个快捷方式用「合集」下拉归入对应合集。快捷方式在每个合集（含未分组）内可用「↑ 上移 / ↓ 下移」自定义排序，顺序会同步到公开端。</p></div>';

      // 工具：上移 / 下移 / 显示切换 / 改名 / 删除
      panel.querySelectorAll('[data-up]').forEach(function (b) {
        b.onclick = function () { const i = +b.dataset.up; if (i > 0) { const t = tools[i]; tools[i] = tools[i - 1]; tools[i - 1] = t; renumber(); draw(); } };
      });
      panel.querySelectorAll('[data-down]').forEach(function (b) {
        b.onclick = function () { const i = +b.dataset.down; if (i < tools.length - 1) { const t = tools[i]; tools[i] = tools[i + 1]; tools[i + 1] = t; renumber(); draw(); } };
      });
      panel.querySelectorAll('[data-on]').forEach(function (b) {
        b.onclick = function () { tools[+b.dataset.on].enabled = b.checked; };
      });
      panel.querySelectorAll('[data-rename]').forEach(function (b) {
        b.onclick = function () { const t = tools[+b.dataset.rename]; const v = prompt('修改工具名称：', t.name); if (v === null) return; t.name = v.trim() || t.name; draw(); };
      });
      panel.querySelectorAll('[data-del]').forEach(function (b) {
        b.onclick = function () { if (!confirm('确定删除该工具？')) return; tools.splice(+b.dataset.del, 1); renumber(); draw(); };
      });

      $('#tk_add').onclick = openAddTool;
      $('#tk_save').onclick = function () { renumber(); CBStore.saveDraft(content); toast('已保存'); };

      // 热门工具
      $('#lk_add').onclick = async function () {
        const title = $('#lk_title').value.trim();
        const url = $('#lk_url').value.trim();
        if (!title || !url) { toast('请填写名称和网址'); return; }
        if (!/^https?:\/\//i.test(url)) { toast('网址需以 http:// 或 https:// 开头'); return; }
        let iconData = '';
        const f = ($('#lk_icon').files && $('#lk_icon').files[0]);
        if (f) {
          try { iconData = await CBStore.fileToResizedDataURL(f, 256, 0.9); }
          catch (err) { toast('图标处理失败，已忽略'); }
        }
        c.links = c.links || [];
        const maxOrder = c.links.reduce(function (m, x) { return Math.max(m, (x.order || 0)); }, 0);
        c.links.push({ id: CBStore.uid(), title: title, url: url, description: $('#lk_desc').value.trim(), icon: iconData, showUrl: $('#lk_showurl').checked, order: maxOrder + 1 });
        CBStore.saveDraft(content);
        $('#lk_title').value = ''; $('#lk_url').value = ''; $('#lk_desc').value = '';
        $('#lk_icon').value = ''; $('#lk_icon_prev').style.display = 'none';
        $('#lk_showurl').checked = true;
        draw();
        toast('已添加');
      };
      panel.querySelectorAll('[data-del-link]').forEach(function (b) {
        b.onclick = function () {
          if (!confirm('确定删除该快捷方式？')) return;
          c.links = (c.links || []).filter(function (x) { return x.id !== b.dataset.delLink; });
          CBStore.saveDraft(content);
          draw();
          toast('已删除');
        };
      });
      panel.querySelectorAll('[data-edit-link]').forEach(function (b) {
        b.onclick = function () {
          const lk = (c.links || []).find(function (x) { return x.id === b.dataset.editLink; });
          if (lk) openLinkEditor(lk);
        };
      });
      $('#lk_save').onclick = function () { CBStore.saveDraft(content); toast('已保存快捷方式与合集'); };

      // 快捷方式：同组合内上移 / 下移 —— 事件委托（只对 panel 挂一次），重渲染后依旧有效
      if (!panel._lDelegated) {
        panel._lDelegated = true;
        panel.addEventListener('click', function (e) {
          const up = e.target.closest('[data-l-up]');
          const down = e.target.closest('[data-l-down]');
          const tg = e.target.closest('[data-toggle-url]');
          if (up) { e.preventDefault(); moveLink(up.getAttribute('data-l-up'), -1); }
          else if (down) { e.preventDefault(); moveLink(down.getAttribute('data-l-down'), 1); }
          else if (tg) {
            e.preventDefault();
            const lk = (c.links || []).find(function (x) { return x.id === tg.getAttribute('data-toggle-url'); });
            if (!lk) return;
            lk.showUrl = lk.showUrl === false;   // 当前隐藏 → 显示；其余（含缺省）→ 隐藏
            CBStore.saveDraft(content);
            draw();
            toast(lk.showUrl ? '公开端将显示该网址' : '公开端将隐藏该网址');
          }
        });
      }

      // 合集整体编辑弹窗（名称 + emoji + 副标题 + 实时预览），新建与编辑共用
      function openGroupEditor(g) {
        const isNew = !g;
        const emoList = ['🧰', '🎬', '🔗', '📁', '🛠', '📚', '🎵', '📺', '⭐', '🚀', '💡', '🎮', '📰', '🧩', '❤️', '🔥'];
        const curEmo = (g && g.emoji) || '🔗';
        const m = $('#modal');
        m.innerHTML = '<button class="close" id="mClose">×</button><h3>' + (isNew ? '新建合集' : '编辑合集') + '</h3>'
          + '<div class="field"><label>合集名称</label><input type="text" id="ge_name" value="' + esc(g ? g.name : '') + '" placeholder="如：效率工具箱"/></div>'
          + '<div class="field"><label>图标 emoji（可直接输入或点选）</label>'
          + '<input type="text" id="ge_emoji" value="' + esc(curEmo) + '" maxlength="12"/>'
          + '<div class="ge-emojis">' + emoList.map(function (e) {
            return '<button type="button" class="ge-emo' + (e === curEmo ? ' active' : '') + '">' + e + '</button>';
          }).join('') + '</div></div>'
          + '<div class="field"><label>副标题（显示在名称右侧）</label><input type="text" id="ge_sub" value="' + esc((g && g.subtitle) || '') + '" placeholder="如：日常工作的小帮手"/></div>'
          + '<div class="field"><label>分组预览</label><div class="ge-preview" id="gePreview"></div></div>'
          + '<div class="row"><button class="btn" id="geSave">保存</button><button class="btn ghost" id="geCancel">取消</button></div>';
        $('#modalMask').classList.add('show');
        function drawPreview() {
          $('#gePreview').innerHTML = '<span class="ge-p-emoji">' + esc($('#ge_emoji').value.trim() || '🔗') + '</span>'
            + '<b>' + esc($('#ge_name').value.trim() || '合集名称') + '</b>'
            + '<span class="ge-p-sub">' + esc($('#ge_sub').value.trim()) + '</span>';
        }
        drawPreview();
        ['ge_name', 'ge_emoji', 'ge_sub'].forEach(function (id) { $('#' + id).oninput = drawPreview; });
        m.querySelectorAll('.ge-emo').forEach(function (b) {
          b.onclick = function () {
            $('#ge_emoji').value = b.textContent;
            m.querySelectorAll('.ge-emo').forEach(function (x) { x.classList.remove('active'); });
            b.classList.add('active');
            drawPreview();
          };
        });
        $('#mClose').onclick = closeModal;
        $('#geCancel').onclick = closeModal;
        $('#geSave').onclick = function () {
          const nm = $('#ge_name').value.trim();
          if (!nm) { toast('合集名称不能为空'); return; }
          const em = $('#ge_emoji').value.trim() || '🔗';
          const sb = $('#ge_sub').value.trim();
          c.linkGroups = c.linkGroups || [];
          if (isNew) c.linkGroups.push({ id: 'g_' + CBStore.uid(), name: nm, emoji: em, subtitle: sb, order: c.linkGroups.length + 1 });
          else { g.name = nm; g.emoji = em; g.subtitle = sb; }
          CBStore.saveDraft(content);
          closeModal(); draw();
          toast(isNew ? '已新建合集：' + nm : '已保存合集修改');
        };
      }
      // 合集管理
      $('#g_add').onclick = function () { openGroupEditor(null); };
      panel.querySelectorAll('[data-g-ren], [data-g-edit]').forEach(function (b) {
        b.onclick = function () {
          const gid = b.dataset.gRen || b.dataset.gEdit;
          const g = (c.linkGroups || []).find(function (x) { return x.id === gid; });
          if (g) openGroupEditor(g);
        };
      });
      panel.querySelectorAll('[data-g-del]').forEach(function (b) {
        b.onclick = function () {
          if (!confirm('取消该合集会把它下面的快捷方式移回「未分组」，确定？')) return;
          const gid = b.dataset.gDel;
          c.linkGroups = (c.linkGroups || []).filter(function (x) { return x.id !== gid; });
          (c.links || []).forEach(function (l) { if (l.groupId === gid) l.groupId = null; });
          CBStore.saveDraft(content);
          draw();
          toast('已取消合集');
        };
      });
      function moveGroup(id, dir) {
        const arr = (c.linkGroups || []).slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
        const i = arr.findIndex(function (g) { return g.id === id; });
        if (i < 0) return;
        const j = i + dir;
        if (j < 0 || j >= arr.length) return;
        const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
        arr.forEach(function (g, k) { g.order = k + 1; });
        CBStore.saveDraft(content);
        draw();
      }
      panel.querySelectorAll('[data-g-up]').forEach(function (b) {
        b.onclick = function () { moveGroup(b.dataset.gUp, -1); };
      });
      panel.querySelectorAll('[data-g-down]').forEach(function (b) {
        b.onclick = function () { moveGroup(b.dataset.gDown, 1); };
      });
      panel.querySelectorAll('[data-g-sel]').forEach(function (s) {
        s.onchange = function () {
          const lk = (c.links || []).find(function (x) { return x.id === s.dataset.gSel; });
          if (!lk) return;
          lk.groupId = s.value || null;
          CBStore.saveDraft(content);
          draw();
        };
      });
    }

    function openLinkEditor(lk) {
      const m = $('#modal');
      m.innerHTML = '<button class="close" id="lClose">×</button><h3>编辑快捷方式</h3>'
        + '<div class="field"><label>名称</label><input type="text" id="l_title" value="' + esc(lk.title) + '"/></div>'
        + '<div class="field"><label>网址</label><input type="text" id="l_url" value="' + esc(lk.url) + '"/></div>'
        + '<div class="field"><label>链接介绍（可选）</label><input type="text" id="l_desc" value="' + esc(lk.description || '') + '"/></div>'
        + '<div class="field"><label>图标（可选，上传图片替换）</label><input type="file" id="l_icon" accept="image/*"/><img class="cover-preview" id="l_icon_prev" src="' + (lk.icon || '') + '" style="' + (lk.icon ? '' : 'display:none') + '"/></div>'
        + '<div class="checkbox-row"><label class="switch"><input type="checkbox" id="l_showurl" ' + (lk.showUrl !== false ? 'checked' : '') + '/><span class="slider"></span></label><label for="l_showurl">在公开端展示网址</label></div>'
        + '<div class="row"><button class="btn" id="lSave">保存</button><button class="btn danger" id="lDel">删除</button><button class="btn ghost" id="lCancel">取消</button></div>';
      $('#modalMask').classList.add('show');
      let iconData = lk.icon || '';
      $('#l_icon').onchange = async function (e) {
        const file = e.target.files[0];
        if (!file) return;
        try {
          iconData = await CBStore.fileToResizedDataURL(file, 256, 0.9);
          $('#l_icon_prev').src = iconData;
          $('#l_icon_prev').style.display = 'block';
        } catch (err) { toast('图片处理失败'); }
      };
      $('#lClose').onclick = closeModal;
      $('#lCancel').onclick = closeModal;
      $('#lSave').onclick = function () {
        const title = $('#l_title').value.trim();
        const url = $('#l_url').value.trim();
        if (!title || !url) { toast('请填写名称和网址'); return; }
        if (!/^https?:\/\//i.test(url)) { toast('网址需以 http(s):// 开头'); return; }
        lk.title = title; lk.url = url; lk.description = $('#l_desc').value.trim(); lk.icon = iconData;
        lk.showUrl = $('#l_showurl').checked;
        CBStore.saveDraft(content);
        closeModal();
        draw();
        toast('已更新');
      };
      $('#lDel').onclick = function () {
        if (!confirm('确定删除该快捷方式？')) return;
        c.links = (c.links || []).filter(function (x) { return x.id !== lk.id; });
        CBStore.saveDraft(content);
        closeModal();
        draw();
        toast('已删除');
      };
    }

    function openAddTool() {
      const engines = (window.CBTools ? CBTools.engines() : []);
      const opts = engines.map(function (e) { return '<option value="' + e.id + '">' + esc(e.name) + '</option>'; }).join('');
      const m = $('#modal');
      m.innerHTML = '<button class="close" id="aClose">×</button><h3>添加工具</h3>'
        + '<div class="field"><label>工具类型</label><select id="a_engine">' + opts + '</select></div>'
        + '<div class="field"><label>显示名称</label><input type="text" id="a_name" placeholder="如：我的二维码"/></div>'
        + '<div id="a_extra"></div>'
        + '<div class="row"><button class="btn" id="aSave">添加</button><button class="btn ghost" id="aCancel">取消</button></div>';
      $('#modalMask').classList.add('show');
      function syncExtra() {
        const eid = $('#a_engine').value;
        let ex = '';
        if (eid === 'link') ex = '<div class="field"><label>按钮文字（可选）</label><input type="text" id="a_text" placeholder="点击下方按钮打开链接"/></div>'
          + '<div class="field"><label>链接网址</label><input type="text" id="a_url" placeholder="https://..."/></div>';
        else if (eid === 'note') ex = '<div class="field"><label>说明文字</label><textarea id="a_text"></textarea></div>';
        $('#a_extra').innerHTML = ex;
      }
      syncExtra();
      $('#a_engine').onchange = syncExtra;
      $('#aClose').onclick = closeModal;
      $('#aCancel').onclick = closeModal;
      $('#aSave').onclick = function () {
        const eid = $('#a_engine').value;
        const eng = engines.find(function (e) { return e.id === eid; });
        const name = $('#a_name').value.trim() || (eng ? eng.name : eid);
        const item = { id: 't_' + CBStore.uid(), name: name, engine: eid, enabled: true, order: tools.length + 1 };
        if (eid === 'link') {
          const url = $('#a_url') ? $('#a_url').value.trim() : '';
          if (!/^https?:\/\//i.test(url)) { toast('链接网址需以 http(s):// 开头'); return; }
          item.url = url;
          item.text = $('#a_text') ? $('#a_text').value.trim() : '';
        } else if (eid === 'note') {
          item.text = $('#a_text') ? $('#a_text').value : '';
        }
        tools.push(item);
        CBStore.saveDraft(content);
        closeModal();
        draw();
        toast('已添加：' + name);
      };
    }

    draw();
  }

  function renderPublish(panel) {
    panel.innerHTML = '<div class="admin-list"><div class="tool"><h3>📡 发布更新</h3>'
      + '<p class="card-desc">推荐：在下方配置 GitHub 发布令牌后，后台任意「保存」都会自动发布，所有设备重开即同步。未配置令牌时，可导出 <b>content.json</b> 让助手帮忙推上线。</p>'
      + '<div class="row"><button class="btn" id="p_export">导出 content.json</button><button class="btn ghost" id="p_copy">复制内容文本</button><button class="btn ghost" id="p_local">仅存本机草稿（不发布）</button><button class="btn ghost" id="gh_reload">🔄 从线上重新加载</button></div>'
      + '<p class="help">「从线上重新加载」会用 GitHub 上的最新内容覆盖本机旧草稿，用于解决某台设备显示旧内容、或引导页设置变空的问题。</p>'
      + '<div class="tool" style="margin-top:18px"><h3>🔑 GitHub 自动发布（改完即同步所有设备）</h3>'
      + '<p class="card-desc">配置 GitHub 个人访问令牌（PAT，仅需 <b>repo</b> 权限）后，后台「保存」会即时把内容推送到 GitHub，所有设备重开即同步；也可点下方「立即发布当前内容」手动推送。令牌只存本机浏览器，<b>绝不上传仓库或前端</b>。</p>'
      + '<div class="field"><label>GitHub 发布令牌 (PAT)</label><input type="password" id="gh_token" placeholder="ghp_xxx 或 github_pat_xxx" value="' + esc(ghToken()) + '"/><p class="help">生成位置：GitHub → 右上角头像 → Settings → Developer settings → Personal access tokens → Tokens (classic) → Generate new token，勾选 <b>repo</b> 权限。</p></div>'
      + '<div class="checkbox-row"><input type="checkbox" id="gh_auto" ' + (ghAuto() ? 'checked' : '') + '/><label for="gh_auto">保存时自动发布到 GitHub（开启后任何后台保存都会即时同步）</label></div>'
      + '<div class="row"><button class="btn" id="gh_save_cfg">保存令牌配置</button><button class="btn ghost" id="gh_publish_now">🚀 立即发布当前内容</button><button class="btn ghost" id="gh_clear">清除令牌</button></div>'
      + '<p class="help" id="gh_status"></p></div>'
      + '<div class="sw-version-box"><h4>🔧 SW 缓存版本（Service Worker）</h4>'
      + '<p class="help">线上已发布版本：<b id="sw_online">读取中…</b>　|　本机运行版本：<b id="sw_running">读取中…</b></p>'
      + '<p class="help" id="sw_time">读取中…</p>'
      + '<p class="help">每次部署发布后线上版本号会自动递增，重进本页即刷新。若「本机运行版本」落后于「线上已发布版本」，说明设备尚未同步，重开 App 即可（无需清数据）。</p>'
      + '</div></div>';
    $('#p_export').onclick = function () { CBStore.exportContent(content); toast('已导出，发给助手发布'); };
    $('#p_copy').onclick = function () { if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(JSON.stringify(content, null, 2)); toast('已复制，发给助手即可发布'); };
    $('#p_local').onclick = function () { saveLocalOnly(content); toast('已存本机草稿（未发布）'); };
    const ghStatus = document.getElementById('gh_status');
    $('#gh_reload').onclick = async function () {
      if (ghStatus) ghStatus.textContent = '正在从 GitHub 拉取最新内容…';
      // 逐通道尝试：raw 主站不通就自动切 CDN 镜像，数据源同为 GitHub 仓库，跨设备对齐用途不变
      let lastErr = null, fresh = null;
      for (let i = 0; i < GH_RAW_FALLBACKS.length; i++) {
        try {
          const r = await fetchWithTimeout(GH_RAW_FALLBACKS[i] + '?t=' + Date.now(), { cache: 'no-store' }, 8000);
          if (!r.ok) throw new Error('HTTP ' + r.status);
          const d = await r.json();
          if (!d || !d.config) throw new Error('内容格式异常');
          fresh = d;
          break;
        } catch (e) { lastErr = e; if (ghStatus) ghStatus.textContent = '正在重试备用通道…（' + (i + 1) + '/' + GH_RAW_FALLBACKS.length + '）'; }
      }
      if (!fresh) { if (ghStatus) ghStatus.textContent = '❌ 拉取失败：' + (lastErr && lastErr.message || lastErr); toast('拉取失败'); return; }
      content = fresh;
      // 拉取到的是 GitHub 权威内容：清掉本机草稿里已删除工具的残留后落盘，避免旧工具复活
      pruneDeadTools(content);
      saveLocalOnly(content);
      applyAdminTheme();
      renderPanel('publish');
      toast('✅ 已同步线上最新内容（v' + versionOf(fresh) + '）');
    };
    $('#gh_save_cfg').onclick = function () { setGhToken($('#gh_token').value.trim()); setGhAuto($('#gh_auto').checked); if (ghStatus) ghStatus.textContent = '已保存令牌配置（仅存本机）。' + (ghAuto() ? '已开启「保存即发布」。' : ''); toast('已保存令牌配置'); };
    $('#gh_publish_now').onclick = async function () { if (ghStatus) ghStatus.textContent = '发布中…'; const ok = await publishToGitHub(content, false); if (ghStatus) ghStatus.textContent = ok ? '✅ 已发布，所有设备重开即同步。' : '❌ 发布失败，请检查令牌或网络。'; };
    $('#gh_clear').onclick = function () { setGhToken(''); const tk = document.getElementById('gh_token'); if (tk) tk.value = ''; if (ghStatus) ghStatus.textContent = '已清除令牌。'; toast('已清除令牌'); };
    refreshSwVersion();
  }

  function refreshSwVersion() {
    const onlineEl = document.getElementById('sw_online');
    const runEl = document.getElementById('sw_running');
    const timeEl = document.getElementById('sw_time');
    if (onlineEl) {
      fetch('sw.js?sharecode=LXZ6WX2ERL&pv=1').then(function (r) { return r.text(); }).then(function (t) {
        const m = t.match(/const\s+CACHE\s*=\s*['"]([^'"]+)['"]/);
        onlineEl.textContent = m ? m[1] : '未知';
        if (timeEl) timeEl.textContent = '最近读取：' + new Date().toLocaleString('zh-CN');
      }).catch(function () { onlineEl.textContent = '读取失败'; });
    }
    if (runEl && 'serviceWorker' in navigator) {
      let done = false;
      const onMsg = function (e) {
        if (e.data && e.data.type === 'SW_VERSION') {
          if (!done) { runEl.textContent = e.data.version || '未知'; done = true; }
          navigator.serviceWorker.removeEventListener('message', onMsg);
        }
      };
      navigator.serviceWorker.addEventListener('message', onMsg);
      setTimeout(function () { if (!done) { runEl.textContent = '未响应'; navigator.serviceWorker.removeEventListener('message', onMsg); } }, 3000);
      navigator.serviceWorker.ready.then(function (reg) {
        if (reg.active) reg.active.postMessage({ type: 'GET_VERSION' });
      }).catch(function () {});
    }
  }

  boot();
})();

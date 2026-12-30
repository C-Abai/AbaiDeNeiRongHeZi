/* ============================================================
   内容盒子 · PC 端逻辑（基于概念稿 v6 实装）
   数据层复用 CBStore：与手机端共用 content.json / 后台 / 缓存
   ============================================================ */
(function () {
  'use strict';

  var SC = '?sharecode=LXZ6WX2ERL';
  var THEME_KEY = 'cb_pc_theme';
  var FAV_KEY = 'cb_pc_favs';
  var MOBILE_KEY = 'cb_force_mobile';

  // PC 界面文本：后台「PC 编辑模式」可改，写进 config.pcTexts；未配置时用这里的默认值
  var TEXT_DEFAULTS = {
    brandSub: 'PC · 宽屏版', navBrowse: '浏览',
    navHome: '首页', navArticle: '文章', navTech: '工具 / 影视', navFav: '我的收藏', navAbout: '关于本站',
    tipHome: '首页 · 概览', tipArticle: '文章', tipTech: '工具 / 影视', tipFav: '我的收藏', tipAbout: '关于本站',
    heroWelcome: '欢迎回来', heroSlogan: '一站式内容工具箱',
    heroDesc: '把常用文章、工具与影视站点收进同一个入口。<br>手机 App 与电脑两端内容实时同步，按区域整理，想找什么点顶部导航直达。',
    statPosts: '篇内容', statLinks: '快捷站点', statPinned: '置顶',
    anchorHome: '概览', anchorPinned: '置顶精选', anchorQuick: '快捷站点', anchorLatest: '最新内容',
    secPinned: '置顶精选', secPinnedDesc: '最重要的内容，先看这里',
    secQuick: '快捷站点', secQuickDesc: '按用途分组，一点即达',
    secLatest: '最新内容', secLatestDesc: '按发布时间与置顶排序',
    viewAll: '查看全部 →', searchPlaceholder: '搜索文章、工具、站点…',
    tabAll: '全部', tabArticle: '文章', tabTech: '工具文章',
    emptySearchQuick: '没有匹配的快捷站点', emptySearchPost: '没有找到匹配的文章',
    emptyFav: '还没有收藏，点卡片右下角的星标试试 ✨', emptyDefault: '这里暂时没有内容',
    crumbHome: '首页', crumbHomeSub: '概览', crumbArticle: '文章', crumbArticleSub: '全部文章',
    crumbTech: '工具 / 影视', crumbTechSub: '快捷站点', crumbFav: '我的收藏', crumbFavSub: '收藏夹',
    crumbAbout: '关于本站', crumbAboutSub: '信息'
  };
  function T(key) {
    var cfg = (state.content && state.content.config) || {};
    var t = cfg.pcTexts || {};
    return (t[key] != null && t[key] !== '') ? t[key] : TEXT_DEFAULTS[key];
  }

  var state = {
    view: 'home', search: '', qfilter: 'all',
    favs: loadFavs(), counted: false, anchorLock: 0,
    content: null, posts: [], links: [], groups: []
  };

  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var contentEl = $('#content');

  function loadFavs() {
    try { return new Set(JSON.parse(localStorage.getItem(FAV_KEY) || '[]')); }
    catch (e) { return new Set(); }
  }
  function saveFavs() {
    try { localStorage.setItem(FAV_KEY, JSON.stringify(Array.from(state.favs))); } catch (e) {}
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function dateOf(p) {
    var d = p.updatedAt || p.createdAt || '';
    return d ? String(d).slice(0, 10) : '内容盒子';
  }
  function catName(cat) { return cat === 'tech' ? '工具文章' : '文章'; }

  // 后台头像 / 站点图标：优先站点图标配置，其次引导页图标，再退到文章作者头像，最后本地启动图
  function siteIcon() {
    var cfg = state.content.config || {};
    return cfg.icon || (cfg.guide && cfg.guide.icon) || (state.posts[0] && state.posts[0].authorAvatar) || ('splash-icon.jpg' + SC);
  }
  function authorAvatarUrl() {
    var cfg = state.content.config || {};
    var au = cfg.author || {};
    return au.avatar || au.avatarUrl || (state.posts[0] && state.posts[0].authorAvatar) || siteIcon();
  }
  function coverSrc(p) { return p.cover || p.authorAvatar || authorAvatarUrl(); }

  /* ---------------- 数据准备 ---------------- */
  function prepare(data) {
    state.content = data || {};
    var cfg = state.content.config || {};
    state.posts = window.CBStore && CBStore.publicPosts
      ? CBStore.publicPosts(state.content)
      : (state.content.posts || []).filter(function (p) { return p.published !== false; });

    // 快捷站点：按后台 linkGroups 分组，未分组的归到「其他站点」
    var links = (cfg.links || []).slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
    var groups = (cfg.linkGroups || []).slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
    var grouped = {};
    groups.forEach(function (g) { grouped[g.id] = []; });
    links.forEach(function (l) {
      var k = l.groupId && grouped[l.groupId] ? l.groupId : '__other';
      (grouped[k] = grouped[k] || []).push(l);
    });
    state.groups = groups.map(function (g, i) {
      return { key: g.id, name: g.name, emoji: ['🧰', '🎬', '✨', '🔧'][i % 4], desc: i === 0 ? '日常工作的小帮手' : '一点即达', items: grouped[g.id] || [] };
    }).filter(function (g) { return g.items.length; });
    if (grouped.__other && grouped.__other.length) {
      state.groups.push({ key: '__other', name: '其他站点', emoji: '🔗', desc: '更多常用入口', items: grouped.__other });
    }
    state.links = links;

    applyConfig();
    // 内容已接管：广告位文案/角标此时已按配置更新，再放行显示，避免静态占位内容先闪一帧
    document.body.classList.add('ready');
  }

  function setText(sel, val) { var el = $(sel); if (el && val != null) el.textContent = val; }
  function applyConfig() {
    var cfg = state.content.config || {};
    if (cfg.siteTitle) $('#brandName').textContent = cfg.siteTitle;
    // PC 界面文本（后台可编辑）
    setText('.brand-sub', T('brandSub'));
    setText('.nav-label', T('navBrowse'));
    setText('[data-view="home"] .nt', T('navHome')); setText('[data-view="article"] .nt', T('navArticle'));
    setText('[data-view="tech"] .nt', T('navTech')); setText('[data-view="fav"] .nt', T('navFav'));
    setText('[data-view="about"] .nt', T('navAbout'));
    var tips = { home: 'tipHome', article: 'tipArticle', tech: 'tipTech', fav: 'tipFav', about: 'tipAbout' };
    Object.keys(tips).forEach(function (v) { var el = $('[data-view="' + v + '"]'); if (el) el.setAttribute('data-tip', T(tips[v])); });
    var anchors = { 'sec-hero': 'anchorHome', 'sec-pinned': 'anchorPinned', 'sec-quick': 'anchorQuick', 'sec-latest': 'anchorLatest' };
    Object.keys(anchors).forEach(function (id) {
      var el = $('[data-to="' + id + '"]'); if (!el) return;
      var num = el.querySelector('.num');
      el.innerHTML = (num ? num.outerHTML : '') + esc(T(anchors[id]));
    });
    var ph = $('#search'); if (ph) ph.placeholder = T('searchPlaceholder');
    // 左上角品牌图标与作者头像统一走后台配置（站点图标 / 引导页图标 / 作者头像），不再显示内置灯泡
    var icon = siteIcon();
    if (icon) {
      var logo = $('#brandLogo');
      logo.innerHTML = '';
      var img = document.createElement('img');
      img.src = icon; img.alt = '';
      img.onerror = function () { img.remove(); };
      logo.appendChild(img);
    }
    var author = cfg.author || {};
    if (author.name) $('#authorName').textContent = author.name;
    var av = authorAvatarUrl();
    if (av) {
      var a = $('#authorAvatar');
      a.innerHTML = '';
      var im = document.createElement('img');
      im.src = av; im.alt = '';
      im.onerror = function () { im.remove(); };
      a.appendChild(im);
    } else if (author.name) {
      $('#authorAvatar').textContent = String(author.name).slice(0, 1);
    }
    $('#articleCount').textContent = state.posts.length;
    $('#techCount').textContent = state.links.length;
    $('#favCount').textContent = state.favs.size;
    applyAds(cfg.ads || {});
    fetchVersion();
  }

  function fetchVersion() {
    try {
      fetch('meta.json' + SC, { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (m) {
          if (!m) return;
          var v = (m.sw || '').match(/v\d+/);
          var c = (m.contentHash || '').match(/v\d+/);
          if (v || c) $('#versionLine').textContent = 'SW：' + (v ? v[0] : '–') + ' / 内容：' + (c ? c[0] : '–');
        }).catch(function () {});
    } catch (e) {}
  }

  /* ---------------- 广告位：后台可配置，未配置显示预留位 ---------------- */
  var AD_DEFAULT = {
    side: { icon: '📶', title: '大流量卡', desc: '19元/月 · 100G 通用', cta: '立即了解' },
    banner: { icon: '📶', title: '超大流量卡 · 19 元/月', desc: '100G 通用流量 · 不限速 · 可开热点 —— 此处为后期引流广告预留位', cta: '立即了解' },
    inline: { icon: '📶', title: '备用流量卡推荐', desc: '低月租大流量 · 随用随充 —— 内嵌广告位，可随时替换为任意推广内容', cta: '查看详情' }
  };

  function adOf(key) {
    var ads = (state.content.config || {}).ads || {};
    return ads[key] || null;
  }
  function isImgSrc(s) {
    return /^(data:image\/|https?:\/\/|\.\.?\/|\/)/i.test(String(s || ''));
  }
  function adIcon(cfg, d) {
    var v = cfg && cfg.icon ? cfg.icon : '';
    if (!v) return d.icon;
    return isImgSrc(v) ? '<img src="' + esc(v) + '" alt="">' : esc(v);
  }
  function applyAds(ads) {
    var s = ads.side || {};
    $('#adSideIcon').innerHTML = adIcon(s, AD_DEFAULT.side);
    $('#adSideTitle').textContent = s.title || AD_DEFAULT.side.title;
    $('#adSideDesc').textContent = s.desc || AD_DEFAULT.side.desc;
    $('#adSideCta').textContent = s.cta || AD_DEFAULT.side.cta;
    $('#adSide').classList.toggle('live', !!ads.side);
  }
  function adHTML(key, cls) {
    var c = adOf(key), d = AD_DEFAULT[key];
    var flag = c ? '推广' : '广告位' + (key === 'banner' ? ' · 引流' : '');
    return '<div class="' + cls + ' ad-slot' + (c ? ' live' : '') + '" onclick="onAd(\'' + key + '\')">'
      + '<span class="ad-flag">' + flag + '</span>'
      + '<div class="ad-icon">' + adIcon(c, d) + '</div>'
      + '<div class="ad-copy"><h4>' + esc(c && c.title ? c.title : d.title) + '</h4><p>' + esc(c && c.desc ? c.desc : d.desc) + '</p></div>'
      + '<button class="ad-cta" onclick="event.stopPropagation();onAd(\'' + key + '\')">' + esc(c && c.cta ? c.cta : d.cta) + '</button>'
      + '</div>';
  }

  /* ---------------- 渲染片段 ---------------- */
  function pinSvg() { return '<svg viewBox="0 0 24 24"><path d="M12 2l2.4 6.9L21.5 12l-7.1 3.1L12 22l-2.4-6.9L2.5 12l7.1-3.1z"/></svg>'; }
  function coverHTML(p, ph) {
    var src = coverSrc(p);
    if (src) {
      return '<img src="' + esc(src) + '" loading="lazy" alt="" onerror="this.style.display=\'none\';this.nextElementSibling.style.display=\'flex\'">'
        + '<div class="' + (ph === 'feat' ? 'ph' : 'placeholder') + '" style="display:none">📄</div>';
    }
    return '<div class="' + (ph === 'feat' ? 'ph' : 'placeholder') + '">📄</div>';
  }
  function matchedLinks() {
    if (!state.search) return [];
    var q = state.search.toLowerCase();
    var groupName = {};
    state.groups.forEach(function (g) { groupName[g.key] = g.name; });
    return state.links.filter(function (l) {
      return ((l.title || l.name || '') + ' ' + (l.description || l.desc || '') + ' ' + (l.url || '') + ' ' + (groupName[l.groupId] || '')).toLowerCase().indexOf(q) >= 0;
    });
  }
  function filteredPosts() {
    var arr = state.posts.slice();
    // 工具/影视栏目只展示快捷站点，不再显示文章；tech 文章归入文章栏，标记「工具文章」
    if (state.view === 'tech' && !state.search) return [];
    if (state.view === 'fav') arr = arr.filter(function (p) { return state.favs.has(p.id); });
    if (state.view === 'about') return [];
    if (state.search) {
      var q = state.search.toLowerCase();
      arr = arr.filter(function (p) {
        return ((p.title || '') + (p.summary || '') + (p.content || '') + (p.contentHtml || '') + catName(p.category) + (p.link ? ' ' + p.link : '')).toLowerCase().indexOf(q) >= 0;
      });
    }
    return arr;
  }
  function featuredHTML(p, i) {
    // 置顶角标移到标题行内（不再压在封面图标上）
    return '<article class="feat" style="animation-delay:' + (i * .06) + 's" onclick="openDetail(\'' + esc(p.id) + '\')">'
      + '<div class="feat-cover">' + coverHTML(p, 'feat') + '</div>'
      + '<div class="feat-body"><div class="feat-title">' + esc(p.title) + '</div>'
      + '<div class="feat-sum">' + esc(p.summary || p.content || '点击查看详细内容') + '</div>'
      + '<span class="feat-pin">📌 置顶</span><span class="feat-tag">' + catName(p.category) + '</span></div></article>';
  }
  function cardHTML(p, i) {
    var fav = state.favs.has(p.id);
    return '<article class="card" style="animation-delay:' + (i * .05) + 's" data-id="' + esc(p.id) + '" onclick="openDetail(\'' + esc(p.id) + '\')">'
      + '<div class="card-cover">' + coverHTML(p)
      + (p.pinned ? '<span class="pin-tag">' + pinSvg() + ' 置顶</span>' : '')
      + '<span class="cat-tag">' + catName(p.category) + '</span></div>'
      + '<div class="card-body"><div class="card-title">' + esc(p.title) + '</div>'
      + '<div class="card-sum">' + esc(p.summary || p.content || '点击查看详细内容') + '</div>'
      + '<div class="card-foot"><span>内容盒子</span><span class="dot"></span><span>' + dateOf(p) + '</span>'
      + '<span class="star' + (fav ? ' on' : '') + '" onclick="event.stopPropagation();toggleFav(\'' + esc(p.id) + '\')" title="收藏">'
      + '<svg viewBox="0 0 24 24"><path d="M12 3l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.8 6.2 20.9l1.1-6.5L2.6 9.8l6.5-.9z"/></svg></span>'
      + '</div></div></article>';
  }
  function quickHTML(l, i) {
    var name = l.title || l.name || '站点';
    var desc = l.description || l.desc || '';
    var icon = l.icon
      ? '<img src="' + esc(l.icon) + '" alt="" loading="lazy" onerror="this.style.display=\'none\'">'
      : '🔗';
    return '<div class="quick" style="animation-delay:' + (i * .04) + 's" data-url="' + esc(l.url || '') + '" onclick="openQuick(this)">'
      + '<div class="q-ico">' + icon + '</div>'
      + '<div><div class="q-name">' + esc(name) + '</div><div class="q-desc">' + esc(desc) + '</div></div></div>';
  }
  function countUp() {
    if (state.counted) return;
    state.counted = true;
    $$('.stat b').forEach(function (el) {
      var target = +el.dataset.n, cur = 0;
      var step = Math.max(1, Math.ceil(target / 18));
      var t = setInterval(function () {
        cur += step;
        if (cur >= target) { cur = target; clearInterval(t); }
        el.textContent = cur;
      }, 38);
    });
  }
  function heroHTML() {
    var pinnedN = state.posts.filter(function (p) { return p.pinned; }).length;
    var cfg = state.content.config || {};
    var title = cfg.siteTitle || '内容盒子';
    var who = (cfg.author && cfg.author.name) ? cfg.author.name : '';
    var ico = siteIcon();
    var heroArt = ico ? '<div class="hero-art" style="background-image:url(\'' + esc(ico) + '\')"></div>' : '';
    return '<section class="hero anchor-target" id="sec-hero">' + heroArt + '<div class="hero-shine"></div><div class="orb o1"></div><div class="orb o2"></div>'
      + '<div class="hero-inner"><div class="hero-icon">' + (ico ? '<img src="' + esc(ico) + '" alt="">' : '<svg viewBox="0 0 24 24"><path d="M12 2C7 2 3 6 3 11c0 3.5 2 6.5 5 8.5V22h8v-2.5c3-2 5-5 5-8.5 0-5-4-9-9-9z"/></svg>') + '</div>'
      + '<div><h1>' + esc(T('heroWelcome')) + (who ? '，' + esc(who) : '') + ' 👋</h1><p><b class="hero-slogan">' + esc(T('heroSlogan')) + '</b> · ' + esc(title) + '，' + T('heroDesc') + '</p></div>'
      + '<div class="hero-stats"><div class="stat"><b data-n="' + state.posts.length + '">' + state.posts.length + '</b><span>' + esc(T('statPosts')) + '</span></div>'
      + '<div class="stat"><b data-n="' + state.links.length + '">' + state.links.length + '</b><span>' + esc(T('statLinks')) + '</span></div>'
      + '<div class="stat"><b data-n="' + pinnedN + '">' + pinnedN + '</b><span>' + esc(T('statPinned')) + '</span></div></div></div></section>';
  }
  function sectionHead(ico, title, desc, more) {
    return '<div class="sec-head"><span class="sec-ico">' + ico + '</span><h2>' + title + '</h2><span class="desc">' + desc + '</span><span class="line"></span>' + (more || '') + '</div>';
  }

  /* ---------------- 关于本站：与手机端关于页同源内容 ---------------- */
  function escNl(s) { return esc(s).replace(/\n/g, '<br>'); }
  function aboutHTML() {
    var cfg = state.content.config || {};
    var au = cfg.author || {};
    var ico = siteIcon();
    var aboutAppText = cfg.aboutApp
      ? escNl(cfg.aboutApp)
      : '这是一个可安装到手机的 PWA 内容 App。联网更新内容并重新打开即可同步，无需云端账号。';
    var installText = cfg.installText
      ? escNl(cfg.installText)
      : '手机浏览器打开本页，点上方按钮即可安装到主屏；若已配置 APK 链接，可直接下载安装包，离线也能用。';
    var apkUrl = cfg.apkUrl || '';
    var ver = ($('#versionLine') && $('#versionLine').textContent) || 'SW：v131 / 内容：v131';
    var devOn = false;
    try { devOn = sessionStorage.getItem('cb_pc_dev') === '1'; } catch (e) {}
    var html = '<div class="about-page">';
    html += '<section class="hero" style="margin-top:18px"><div class="hero-shine"></div><div class="orb o1"></div>'
      + '<div class="hero-inner"><div class="hero-icon">' + (ico ? '<img src="' + esc(ico) + '" alt="">' : '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>') + '</div>'
      + '<div><h1>关于内容盒子</h1><p>作者：' + esc(au.name || '酷白.Abai') + ' · ' + esc(ver) + ' · 电脑版</p></div></div></section>';
    html += '<section class="about-card"><h3>📱 关于本应用</h3><div class="about-text">' + aboutAppText + '</div></section>';
    html += '<button class="about-author-btn" id="aboutAuthorBtn">作者：' + esc(au.name || '酷白.Abai') + ' <span>展开 ▾</span></button>'
      + '<div class="about-card about-author" id="aboutAuthorPanel" style="display:none">'
      + '<div class="about-author-name">' + esc(au.name || '作者') + '</div>'
      + '<div class="about-text">' + escNl(au.intro || '') + '</div>'
      + (devOn ? '<a class="about-admin" href="admin.html?key=nebadmin2026" onclick="event.stopPropagation()" title="后台管理">Hi</a>' : '') + '</div>';
    html += '<section class="about-card"><h3>📲 安装 APP</h3>'
      + '<div class="install-mini"><div class="install-top"><div class="install-icon">📱</div>'
      + '<div class="install-head"><div class="install-name">安装到手机</div><div class="install-sub">' + installText + '</div></div></div>'
      + '<div class="install-actions"><button class="drawer-open" id="aboutInstallBtn">📲 一键安装 / 下载 APK</button></div>'
      + '<div class="about-qr"><div class="qr" id="pcAboutQr"></div><p>手机扫码在浏览器打开下载页</p></div></div></section>';
    html += '<div class="about-version' + (devOn ? ' unlocked' : '') + '" id="aboutVersion" title="连续点击可开启开发者选项">' + esc(ver) + '</div></div>';
    return html;
  }
  // 彩蛋：连续点击版本号 5 次（8 秒内）显示后台入口，仅本次会话有效
  function bindDevEgg() {
    var el = $('#aboutVersion');
    if (!el) return;
    var hits = 0, timer = 0;
    el.onclick = function () {
      hits++;
      el.classList.remove('tap'); void el.offsetWidth; el.classList.add('tap');
      clearTimeout(timer);
      timer = setTimeout(function () { hits = 0; }, 8000);
      if (hits < 5) return;
      hits = 0; clearTimeout(timer);
      var panel = $('#aboutAuthorPanel');
      if (panel && !panel.querySelector('.about-admin')) {
        var a = document.createElement('a');
        a.className = 'about-admin'; a.href = 'admin.html?key=nebadmin2026';
        a.textContent = 'Hi'; a.title = '后台管理';
        panel.appendChild(a);
      }
      try { sessionStorage.setItem('cb_pc_dev', '1'); } catch (e) {}
      if (panel) {
        panel.style.display = 'block';
        var btn = $('#aboutAuthorBtn');
        if (btn) btn.querySelector('span').textContent = '收起 ▴';
      }
      el.classList.add('unlocked');
      toast('开发者选项已开启');
    };
  }
  function renderAboutQr() {
    var btn = $('#aboutAuthorBtn');
    if (btn) btn.onclick = function () {
      var p = $('#aboutAuthorPanel'); var sp = btn.querySelector('span');
      var open = p.style.display === 'none';
      p.style.display = open ? 'block' : 'none';
      sp.textContent = open ? '收起 ▴' : '展开 ▾';
    };
    var ib = $('#aboutInstallBtn');
    if (ib) ib.onclick = function () {
      var apkUrl = (state.content.config || {}).apkUrl || '';
      if (apkUrl) window.open(apkUrl, '_blank', 'noopener');
      else toast('后台未配置 APK 链接');
    };
    var qrUrl = 'https://abai-6.app.workbuddy.host/?sharecode=LXZ6WX2ERL&to=install';
    function drawQr() {
      var qe = $('#pcAboutQr');
      if (!qe || !window.qrcode) return;
      try {
        var qr = window.qrcode(0, 'M');
        qr.addData(qrUrl); qr.make();
        qe.innerHTML = '<img src="' + qr.createDataURL(4, 2) + '" alt="安装二维码">';
      } catch (e) {}
    }
    if (window.qrcode) { drawQr(); return; }
    var s = document.createElement('script');
    s.src = 'js/qrcode.js' + SC;
    s.onload = drawQr;
    document.head.appendChild(s);
  }

  function viewNames() {
    return {
      home: [T('crumbHome'), T('crumbHomeSub')], article: [T('crumbArticle'), T('crumbArticleSub')],
      tech: [T('crumbTech'), T('crumbTechSub')], fav: [T('crumbFav'), T('crumbFavSub')],
      about: [T('crumbAbout'), T('crumbAboutSub')]
    };
  }

  // 快捷站点区块：首页与「工具 / 影视」栏共用，全部站点按后台分组展示
  function quickSitesHTML(anchorId, title) {
    var qhtml = '';
    var qfilterBar = '<div class="tabs" id="qtabs"><span class="tab' + (state.qfilter === 'all' ? ' active' : '') + '" data-f="all">全部</span>'
      + state.groups.map(function (g) { return '<span class="tab' + (state.qfilter === g.key ? ' active' : '') + '" data-f="' + esc(g.key) + '">' + esc(g.name) + '</span>'; }).join('')
      + '</div>';
    state.groups.filter(function (g) { return state.qfilter === 'all' || state.qfilter === g.key; }).forEach(function (g) {
      qhtml += '<div class="qgroup" data-key="' + esc(g.key) + '"><div class="qgroup-head"><span class="g-ico">' + g.emoji + '</span><h3>' + esc(g.name) + '</h3>'
        + '<span class="g-desc">' + esc(g.desc) + '</span><span class="g-line"></span></div>'
        + '<div class="quick-grid">' + g.items.map(quickHTML).join('') + '</div></div>';
    });
    return '<section class="sec anchor-target" id="' + anchorId + '">'
      + sectionHead('⚡', title, '共 ' + state.links.length + ' 个站点 · ' + esc(T('secQuickDesc')), qfilterBar) + qhtml + '</section>';
  }

  function render() {
    var vn = viewNames()[state.view] || viewNames().home;
    $('#crumb').innerHTML = esc(vn[0]) + ' <span>/ ' + esc(vn[1]) + '</span>';
    var ps = filteredPosts();
    var html = '';
    var isHome = state.view === 'home' && !state.search;

    if (isHome) {
      html += heroHTML();
      html += adHTML('banner', 'ad-banner');
      var pinned = state.posts.filter(function (p) { return p.pinned; });
      html += '<section class="sec anchor-target" id="sec-pinned">'
        + sectionHead('📌', esc(T('secPinned')), esc(T('secPinnedDesc')), '<span class="sec-more" data-goto="sec-latest">' + esc(T('viewAll')) + '</span>')
        + '<div class="featured">' + pinned.map(featuredHTML).join('') + '</div></section>';
      html += quickSitesHTML('sec-quick', esc(T('secQuick')));
    }

    // 工具 / 影视：只展示全部快捷站点，不再出现黑科技文章
    if (state.view === 'tech' && !state.search) {
      var techHtml = '<div style="margin-top:18px">' + heroHTML() + '</div>' + quickSitesHTML('sec-quick', esc(T('statLinks')));
      contentEl.innerHTML = techHtml;
      $('#anchorbar').classList.add('hidden');
      bindTabs(); countUp(); return;
    }

    if (state.view === 'about') {
      contentEl.innerHTML = aboutHTML();
      $('#anchorbar').classList.add('hidden');
      bindTabs(); countUp(); renderAboutQr(); bindDevEgg(); return;
    }

    // 搜索：先展示命中的快捷站点，再展示命中的文章 / 工具文章
    var ml = matchedLinks();
    if (state.search) {
      html += '<section class="sec" id="sec-search-quick" style="margin-top:20px">'
        + sectionHead('⚡', '相关快捷站点', ml.length ? '找到 ' + ml.length + ' 个站点' : '关键词「' + esc(state.search) + '」')
        + (ml.length ? '<div class="quick-grid">' + ml.map(function (l) { return quickHTML(l, 0); }).join('') + '</div>'
          : '<div class="empty" style="padding:22px">' + esc(T('emptySearchQuick')) + '</div>')
        + '</section>';
    }
    var listTitle = state.search ? (esc(T('crumbArticle')) + ' / ' + esc(T('tabTech'))) : state.view === 'article' ? esc(T('crumbArticleSub')) : state.view === 'tech' ? '工具与影视内容' : state.view === 'fav' ? '我收藏的内容' : esc(T('secLatest'));
    var listDesc = state.search ? '关键词「' + esc(state.search) + '」· 共 ' + (ps.length + ml.length) + ' 项结果' : state.view === 'fav' ? '点卡片右下角星标收藏' : esc(T('secLatestDesc'));
    var tabs = '<div class="tabs" id="tabs"><span class="tab active" data-f="all">' + esc(T('tabAll')) + '</span><span class="tab" data-f="article">' + esc(T('tabArticle')) + '</span><span class="tab" data-f="tech">' + esc(T('tabTech')) + '</span></div>';
    html += '<section class="sec anchor-target" id="sec-latest" style="margin-top:' + (isHome ? 26 : 20) + 'px">'
      + sectionHead('🗂', listTitle, listDesc, tabs)
      + (ps.length ? '<div class="cards">' + ps.map(cardHTML).join('') + '</div>'
        : '<div class="empty">' + (state.search ? esc(T('emptySearchPost')) : state.view === 'fav' ? esc(T('emptyFav')) : esc(T('emptyDefault'))) + '</div>')
      + '</section>';
    if (isHome) html += adHTML('inline', 'ad-inline');

    contentEl.innerHTML = html;
    $('#anchorbar').classList.toggle('hidden', !!state.search || state.view !== 'home');
    bindTabs(); countUp(); bindAnchors();
    // 指针光晕：事件委托 + rAF 节流，避免每张卡绑定 mousemove 导致滚动掉帧
    if (!render.__glowBound) {
      render.__glowBound = true;
      var glowRaf = 0, glowEv = null;
      contentEl.addEventListener('mousemove', function (e) {
        glowEv = e;
        if (glowRaf) return;
        glowRaf = requestAnimationFrame(function () {
          glowRaf = 0;
          var c = glowEv && glowEv.target.closest ? glowEv.target.closest('.card') : null;
          if (c) {
            var r = c.getBoundingClientRect();
            c.style.setProperty('--mx', (glowEv.clientX - r.left) + 'px');
            c.style.setProperty('--my', (glowEv.clientY - r.top) + 'px');
          }
        });
      }, { passive: true });
    }
  }

  /* ---------------- 筛选：只切显隐，杜绝整页重建导致的"刷刷刷" ---------------- */
  function bindTabs() {
    var tabs = $('#tabs');
    if (tabs) tabs.querySelectorAll('.tab').forEach(function (t) {
      t.onclick = function () {
        tabs.querySelectorAll('.tab').forEach(function (x) { x.classList.remove('active'); });
        t.classList.add('active');
        var f = t.dataset.f;
        $$('#content .card').forEach(function (c) {
          var p = state.posts.find(function (x) { return x.id === c.dataset.id; });
          c.style.display = (f === 'all' || (p && p.category === f)) ? '' : 'none';
        });
      };
    });
    var qtabs = $('#qtabs');
    if (qtabs) qtabs.querySelectorAll('.tab').forEach(function (t) {
      t.onclick = function () {
        qtabs.querySelectorAll('.tab').forEach(function (x) { x.classList.remove('active'); });
        t.classList.add('active');
        state.qfilter = t.dataset.f;
        $$('#content .qgroup').forEach(function (g) {
          g.classList.add('instant');
          g.style.display = (state.qfilter === 'all' || g.dataset.key === state.qfilter) ? '' : 'none';
        });
      };
    });
    $$('.sec-more[data-goto]').forEach(function (el) {
      el.onclick = function () {
        var a = document.querySelector('.anchor[data-to="' + el.dataset.goto + '"]');
        if (a) a.click();
      };
    });
  }

  function bindAnchors() {
    var bar = $('#anchorbar');
    bar.querySelectorAll('.anchor').forEach(function (a) {
      a.onclick = function () {
        var target = document.getElementById(a.dataset.to);
        if (!target) return;
        bar.querySelectorAll('.anchor').forEach(function (x) { x.classList.remove('active'); });
        a.classList.add('active');
        state.anchorLock = Date.now() + 1200;
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        target.classList.remove('flash'); void target.offsetWidth; target.classList.add('flash');
      };
    });
    if (bindAnchors.bound) return;
    bindAnchors.bound = true;
    var scroller = $('#scroll'), ticking = false;
    scroller.addEventListener('scroll', function () {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(function () {
        ticking = false;
        if (Date.now() < state.anchorLock) return;
        var ids = ['sec-hero', 'sec-pinned', 'sec-quick', 'sec-latest'], cur = 'sec-hero';
        ids.forEach(function (id) {
          var el = document.getElementById(id);
          if (el && el.getBoundingClientRect().top <= 110) cur = id;
        });
        bar.querySelectorAll('.anchor').forEach(function (x) { x.classList.toggle('active', x.dataset.to === cur); });
      });
    }, { passive: true });
  }

  /* ---------------- 详情 / 收藏 / 快捷站点 / 广告 ---------------- */
  function openDetail(id) {
    var p = state.posts.find(function (x) { return x.id === id; });
    if (!p) return;
    var coverSrcVal = coverSrc(p);
    var cover = coverSrcVal ? '<img src="' + esc(coverSrcVal) + '" alt="">' : '<div class="placeholder">📄</div>';
    var body = p.contentHtml
      ? (window.CBStore ? CBStore.sanitizeRich(p.contentHtml) : esc(p.contentHtml))
      : esc(p.content || p.summary || '').split('\n').map(function (l) { return l.trim() ? '<p>' + l + '</p>' : ''; }).join('');
    $('#drawerBody').innerHTML = '<div class="drawer-cover">' + cover + '</div>'
      + '<div class="d-meta"><span class="d-cat">' + catName(p.category) + '</span><span class="d-date">' + dateOf(p) + '</span>'
      + (p.pinned ? '<span class="d-cat" style="background:var(--brand);color:#fff">置顶</span>' : '') + '</div>'
      + '<h2>' + esc(p.title) + '</h2><div class="content">' + body + '</div>'
      + (p.link ? '<button class="drawer-open" onclick="window.open(\'' + esc(p.link) + '\',\'_blank\',\'noopener\')">打开原文 →</button>' : '');
    $('#drawer').classList.add('show'); $('#mask').classList.add('show');
  }
  function closeDetail() { $('#drawer').classList.remove('show'); $('#mask').classList.remove('show'); }
  function toggleFav(id) {
    if (state.favs.has(id)) state.favs.delete(id); else state.favs.add(id);
    saveFavs();
    $('#favCount').textContent = state.favs.size;
    var card = document.querySelector('.card[data-id="' + id + '"]');
    if (card) {
      var star = card.querySelector('.star');
      if (star) star.classList.toggle('on', state.favs.has(id));
      if (state.favs.has(id)) { card.classList.remove('bump'); void card.offsetWidth; card.classList.add('bump'); }
    }
    toast(state.favs.has(id) ? '已加入收藏' : '已取消收藏');
    if (state.view === 'fav') setTimeout(render, 300);
  }
  function openQuick(el) {
    var url = el.dataset.url;
    if (!url) { toast('该站点暂未配置链接'); return; }
    window.open(url, '_blank', 'noopener');
  }
  function onAd(key) {
    var c = adOf(key);
    if (c && c.url) { window.open(c.url, '_blank', 'noopener'); return; }
    toast('此处为引流广告预留位，可在后台 content.json 的 config.ads 配置');
  }
  function toast(msg) {
    var h = $('#hint');
    h.textContent = msg; h.classList.add('show');
    clearTimeout(h.__t); h.__t = setTimeout(function () { h.classList.remove('show'); }, 2000);
  }

  /* ---------------- 全局交互 ---------------- */
  $('#nav').addEventListener('click', function (e) {
    var it = e.target.closest('.nav-item');
    if (!it) return;
    $$('.nav-item').forEach(function (x) { x.classList.remove('active'); });
    it.classList.add('active');
    state.view = it.dataset.view; state.search = ''; state.qfilter = 'all';
    $('#search').value = '';
    render(); $('#scroll').scrollTop = 0;
  });
  var searchTimer = 0;
  $('#search').addEventListener('input', function (e) {
    state.search = e.target.value.trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(render, 120); // 输入防抖，避免逐字整页重建
  });
  // 主题按钮图标：浅色显示月亮（点击进暗调），暗调显示太阳（点击回浅色）
  var ICON_MOON = '<svg viewBox="0 0 24 24"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
  var ICON_SUN = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4.2"/><path d="M12 2v2.2M12 19.8V22M4.2 4.2l1.6 1.6M18.2 18.2l1.6 1.6M2 12h2.2M19.8 12H22M4.2 19.8l1.6-1.6M18.2 5.8l1.6-1.6"/></svg>';
  function applyThemeIcon(theme) {
    var btn = $('#themeBtn');
    if (!btn) return;
    var dark = theme === 'dark';
    btn.innerHTML = dark ? ICON_SUN : ICON_MOON;
    btn.title = dark ? '切换到浅色主题' : '切换到暗调主题';
    btn.classList.remove('swap'); void btn.offsetWidth; btn.classList.add('swap');
  }
  $('#themeBtn').onclick = function () {
    var cur = document.documentElement.getAttribute('data-theme');
    var next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    applyThemeIcon(next);
    try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
    toast(next === 'dark' ? '已切换到暗调' : '已切换到浅色');
  };
  $('#railToggle').onclick = function () {
    var side = $('#side'); side.classList.toggle('expanded');
    toast(side.classList.contains('expanded') ? '导航已展开' : '导航已收起');
  };
  $('#closeDrawer').onclick = closeDetail;
  $('#mask').onclick = closeDetail;
  $('#switchMobile').onclick = function () {
    try { sessionStorage.setItem(MOBILE_KEY, '1'); } catch (e) {}
    location.href = 'index.html' + SC;
  };
  $('#refreshBtn').onclick = async function () {
    var btn = $('#refreshBtn');
    btn.style.opacity = '.45';
    var res = { ok: false, changed: false };
    try { if (window.CBStore && CBStore.pullRefresh) res = await CBStore.pullRefresh(); } catch (e) {}
    btn.style.opacity = '';
    if (res.ok && res.changed) {
      prepare(CBStore.getCached() || state.content);
      render();
      toast('内容已更新');
    } else {
      toast(res.ok ? '已是最新' : '同步失败，请检查网络');
    }
    $('#syncText').textContent = '刚刚同步 · ' + new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  };
  // v138：公开端禁止非输入区出现文本插入光标（含浏览器「插入光标浏览」模式）
  function isEditableTarget(t) {
    return !!(t && t.closest && t.closest('#search, textarea, [contenteditable="true"], .drawer-body'));
  }
  document.addEventListener('selectstart', function (e) {
    if (isEditableTarget(e.target)) return;
    e.preventDefault();
  });
  document.addEventListener('pointerdown', function (e) {
    if (isEditableTarget(e.target)) return;
    setTimeout(function () {
      var s = window.getSelection && window.getSelection();
      if (s && s.removeAllRanges) s.removeAllRanges();
    }, 0);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeDetail();
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); $('#search').focus(); }
  });

  // 暴露给内联 onclick
  window.openDetail = openDetail;
  window.toggleFav = toggleFav;
  window.openQuick = openQuick;
  window.onAd = onAd;

  /* ---------------- 启动：缓存优先即时绘制 + 后台同步 ---------------- */
  function boot() {
    var saved = null;
    try { saved = localStorage.getItem(THEME_KEY); } catch (e) {}
    if (!saved) {
      var cachedTheme = CBStore.getCached();
      saved = (cachedTheme && cachedTheme.config && cachedTheme.config.theme && cachedTheme.config.theme.dimMode) ? 'dark' : 'light';
    }
    document.documentElement.setAttribute('data-theme', saved === 'dark' ? 'dark' : 'light');
    applyThemeIcon(saved === 'dark' ? 'dark' : 'light');

    var cached = window.CBStore ? CBStore.getCached() : null;
    if (cached) { prepare(cached); render(); }
    CBStore.fetchContent({
      onUpdate: function (fresh) {
        prepare(fresh); render();
        $('#syncText').textContent = '内容已同步';
      }
    }).then(function (fresh) {
      if (!cached) { prepare(fresh); render(); }
      $('#syncText').textContent = '内容与手机端实时同步';
    }).catch(function () {
      if (!cached) { prepare(CBStore.seed()); render(); }
      $('#syncText').textContent = '离线模式 · 显示已缓存内容';
    });
  }

  if (window.CBStore) boot();
  else window.addEventListener('load', boot);
})();

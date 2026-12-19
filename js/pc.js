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
  }

  function applyConfig() {
    var cfg = state.content.config || {};
    if (cfg.siteTitle) $('#brandName').textContent = cfg.siteTitle;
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
  function adIcon(cfg, d) {
    return cfg && cfg.icon ? '<img src="' + esc(cfg.icon) + '" alt="">' : d.icon;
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
  function filteredPosts() {
    var arr = state.posts.slice();
    // 工具/影视栏目只展示快捷站点，不再显示文章；tech 文章归入文章栏，标记「工具文章」
    if (state.view === 'tech' && !state.search) return [];
    if (state.view === 'fav') arr = arr.filter(function (p) { return state.favs.has(p.id); });
    if (state.view === 'about') return [];
    if (state.search) {
      var q = state.search.toLowerCase();
      arr = arr.filter(function (p) {
        return ((p.title || '') + (p.summary || '') + (p.content || '') + (p.contentHtml || '')).toLowerCase().indexOf(q) >= 0;
      });
    }
    return arr;
  }
  function featuredHTML(p, i) {
    return '<article class="feat" style="animation-delay:' + (i * .06) + 's" onclick="openDetail(\'' + esc(p.id) + '\')">'
      + '<div class="feat-cover">' + coverHTML(p, 'feat') + '<span class="pin-mini">📌</span></div>'
      + '<div class="feat-body"><div class="feat-title">' + esc(p.title) + '</div>'
      + '<div class="feat-sum">' + esc(p.summary || p.content || '点击查看详细内容') + '</div>'
      + '<span class="feat-tag">' + catName(p.category) + '</span></div></article>';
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
      + '<div><h1>欢迎回来' + (who ? '，' + esc(who) : '') + ' 👋</h1><p><b class="hero-slogan">一站式内容工具箱</b> · ' + esc(title) + '，把常用文章、工具与影视站点收进同一个入口。<br>手机 App 与电脑两端内容实时同步，按区域整理，想找什么点顶部导航直达。</p></div>'
      + '<div class="hero-stats"><div class="stat"><b data-n="' + state.posts.length + '">' + state.posts.length + '</b><span>篇内容</span></div>'
      + '<div class="stat"><b data-n="' + state.links.length + '">' + state.links.length + '</b><span>快捷站点</span></div>'
      + '<div class="stat"><b data-n="' + pinnedN + '">' + pinnedN + '</b><span>置顶</span></div></div></div></section>';
  }
  function sectionHead(ico, title, desc, more) {
    return '<div class="sec-head"><span class="sec-ico">' + ico + '</span><h2>' + title + '</h2><span class="desc">' + desc + '</span><span class="line"></span>' + (more || '') + '</div>';
  }

  var viewNames = {
    home: ['首页', '概览'], article: ['文章', '全部文章'], tech: ['工具 / 影视', '快捷站点'],
    fav: ['我的收藏', '收藏夹'], about: ['关于本站', '信息']
  };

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
      + sectionHead('⚡', title, '共 ' + state.links.length + ' 个站点 · 按用途分组，一点即达', qfilterBar) + qhtml + '</section>';
  }

  function render() {
    var vn = viewNames[state.view] || viewNames.home;
    $('#crumb').innerHTML = vn[0] + ' <span>/ ' + vn[1] + '</span>';
    var ps = filteredPosts();
    var html = '';
    var isHome = state.view === 'home' && !state.search;

    if (isHome) {
      html += heroHTML();
      html += adHTML('banner', 'ad-banner');
      var pinned = state.posts.filter(function (p) { return p.pinned; });
      html += '<section class="sec anchor-target" id="sec-pinned">'
        + sectionHead('📌', '置顶精选', '最重要的内容，先看这里', '<span class="sec-more" data-goto="sec-latest">查看全部 →</span>')
        + '<div class="featured">' + pinned.map(featuredHTML).join('') + '</div></section>';
      html += quickSitesHTML('sec-quick', '快捷站点');
    }

    // 工具 / 影视：只展示全部快捷站点，不再出现黑科技文章
    if (state.view === 'tech' && !state.search) {
      var techHtml = '<div style="margin-top:18px">' + heroHTML() + '</div>' + quickSitesHTML('sec-quick', '全部快捷站点');
      contentEl.innerHTML = techHtml;
      $('#anchorbar').classList.add('hidden');
      bindTabs(); countUp(); return;
    }

    if (state.view === 'about') {
      var cfg = state.content.config || {};
      var au = cfg.author || {};
      var aboutIcon = siteIcon();
      html += '<div class="hero" style="margin-top:18px"><div class="hero-shine"></div><div class="orb o1"></div>'
        + '<div class="hero-inner"><div class="hero-icon">' + (aboutIcon ? '<img src="' + esc(aboutIcon) + '" alt="">' : '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>') + '</div>'
        + '<div><h1>关于内容盒子</h1><p>作者：' + esc(au.name || '酷白.Abai') + ' · 版本 3.0 · 电脑版</p></div></div></div>'
        + '<div class="card" style="cursor:default;padding:26px;display:block;margin-top:20px"><h2 style="font-size:16px;margin-bottom:14px">这是一个可安装到手机的内容 App</h2>'
        + '<div style="font-size:12.5px;color:var(--text-2);line-height:2.1">用电脑打开时，你会看到这套为宽屏设计的精简界面；<br>用手机或 APK 打开时，则是熟悉的移动版界面。<br><br>'
        + '两者共用同一份内容与后台，链接也完全一样——只是"看人下菜碟"。<br>在左侧栏点「切换到移动版视图」可临时查看手机版。</div>'
        + '<button class="drawer-open" onclick="event.stopPropagation();location.href=\'index.html' + SC + '\'">打开移动版 →</button></div>';
      contentEl.innerHTML = html;
      $('#anchorbar').classList.add('hidden');
      bindTabs(); countUp(); return;
    }

    var listTitle = state.search ? '搜索结果' : state.view === 'article' ? '全部文章' : state.view === 'tech' ? '工具与影视内容' : state.view === 'fav' ? '我收藏的内容' : '最新内容';
    var listDesc = state.search ? '关键词「' + esc(state.search) + '」' : state.view === 'fav' ? '点卡片右下角星标收藏' : '按发布时间与置顶排序';
    var tabs = '<div class="tabs" id="tabs"><span class="tab active" data-f="all">全部</span><span class="tab" data-f="article">文章</span><span class="tab" data-f="tech">工具文章</span></div>';
    html += '<section class="sec anchor-target" id="sec-latest" style="margin-top:' + (isHome ? 26 : 20) + 'px">'
      + sectionHead('🗂', listTitle, listDesc, tabs)
      + (ps.length ? '<div class="cards">' + ps.map(cardHTML).join('') + '</div>'
        : '<div class="empty">' + (state.search ? '没有找到匹配的内容' : state.view === 'fav' ? '还没有收藏，点卡片右下角的星标试试 ✨' : '这里暂时没有内容') + '</div>')
      + '</section>';
    if (isHome) html += adHTML('inline', 'ad-inline');

    contentEl.innerHTML = html;
    $('#anchorbar').classList.toggle('hidden', !!state.search || state.view !== 'home');
    bindTabs(); countUp(); bindAnchors();
    $$('.card').forEach(function (c) {
      c.addEventListener('mousemove', function (e) {
        var r = c.getBoundingClientRect();
        c.style.setProperty('--mx', (e.clientX - r.left) + 'px');
        c.style.setProperty('--my', (e.clientY - r.top) + 'px');
      });
    });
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
  $('#search').addEventListener('input', function (e) { state.search = e.target.value.trim(); render(); });
  $('#themeBtn').onclick = function () {
    var cur = document.documentElement.getAttribute('data-theme');
    var next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
    toast(next === 'dark' ? '已切换到深色' : '已切换到浅色');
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

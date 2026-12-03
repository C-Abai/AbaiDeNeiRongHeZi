/* 内容盒子启动动画 v110 —— 图标弹出 → 花束撒落花瓣 → 标题逐字浮现 → 淡出进入首页
   仅每次「冷启动」播一次（sessionStorage 标记，页面内刷新 / 更新重载不重复）；
   浅色 / 暗调主题自动读取 body.dim；系统开启「减少动态效果」直接跳过。 */
(function () {
  var SC = 'LXZ6WX2ERL';
  // 只在公开端首页运行：admin/preview/watch/about 等页面不挂载
  var path = (location.pathname || '').toLowerCase();
  if (/admin|preview|watch/i.test(path)) return;
  try {
    if (new URLSearchParams(location.search).get('preview') === '1') return;
  } catch (e) {}
  try {
    if (sessionStorage.getItem('cb_splash_done') === '1') return;
  } catch (e) {}
  try {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  } catch (e) {}

  var ICON = 'splash-icon.jpg?sharecode=' + SC;
  var TITLE = '内容盒子', SUB = '一站式内容工具箱';
  // 花束锚点：图片横向 74% / 纵向 37%，图标 170px → 相对中心右 41 / 上 22
  var BX = 41, BY = -22;
  var DUR = 3200; // 动画时长（不含首页交接）

  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function seg(t, a, b) { return clamp((t - a) / (b - a), 0, 1); }
  function ease(p) { return p < .5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2; }
  function easeOut(p) { return 1 - Math.pow(1 - p, 3); }
  function easeBack(p) { var c1 = 1.9, c3 = c1 + 1; return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2); }
  function rnd(seed) { var x = Math.sin(seed * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }

  // ==== SVG 卡通花朵（与预览一致） ====
  function daisy(color, center) {
    var p = ''; for (var i = 0; i < 8; i++) p += '<ellipse cx="0" cy="-19" rx="8" ry="16" fill="' + color + '" stroke="#fff8f0" stroke-width="1.5" transform="rotate(' + (i * 45) + ')"/>';
    return '<svg width="76" height="76" viewBox="-38 -38 76 76">' + p + '<circle r="11" fill="' + center + '" stroke="#fff8f0" stroke-width="2"/><circle r="5" fill="' + center + '" opacity=".7"/></svg>';
  }
  function roundFlower(color, center) {
    var p = ''; for (var i = 0; i < 6; i++) p += '<ellipse cx="0" cy="-15" rx="11" ry="13" fill="' + color + '" stroke="#fff4ec" stroke-width="1.5" transform="rotate(' + (i * 60) + ')"/>';
    var dots = ''; for (var j = 0; j < 7; j++) { var a = j / 7 * 6.283, rr = 5 + rnd(j + color.length) * 2; dots += '<circle cx="' + (Math.cos(a) * rr).toFixed(1) + '" cy="' + (Math.sin(a) * rr).toFixed(1) + '" r="2.2" fill="' + center + '"/>'; }
    return '<svg width="72" height="72" viewBox="-36 -36 72 72">' + p + '<circle r="9" fill="#ffe9a8" stroke="#fff4ec" stroke-width="1.5"/>' + dots + '</svg>';
  }
  function bellFlower(color) {
    var p = ''; for (var i = 0; i < 5; i++) p += '<path d="M0 -20 C 12 -16 13 2 0 8 C -13 2 -12 -16 0 -20 Z" fill="' + color + '" stroke="#fff4ec" stroke-width="1.5" transform="rotate(' + (i * 72) + ')"/>';
    return '<svg width="70" height="70" viewBox="-35 -35 70 70">' + p + '<circle r="7" fill="#fff0b8" stroke="#fff8ee" stroke-width="1.5"/></svg>';
  }
  function petalSVG(color) { return '<svg width="34" height="34" viewBox="-17 -17 34 34"><path d="M0 -13 C 9 -10 10 6 0 12 C -10 6 -9 -10 0 -13 Z" fill="' + color + '" stroke="#fff6ee" stroke-width="1.5"/></svg>'; }
  var flowerDefs = [
    { t: 'daisy', c: '#ffd24a', ctr: '#f5a623' }, { t: 'round', c: '#ff7a94', ctr: '#e8556f' },
    { t: 'daisy', c: '#fffdf5', ctr: '#ffd24a' }, { t: 'bell', c: '#ff9bb0' },
    { t: 'daisy', c: '#ffe07a', ctr: '#f5a623' }
  ];
  function makeFlowerSVG(d) { return d.t === 'daisy' ? daisy(d.c, d.ctr) : d.t === 'round' ? roundFlower(d.c, d.ctr) : bellFlower(d.c); }

  // ==== 接管首屏内联遮罩（v111：遮罩已在 body 开头，不再由 JS 创建，消除白屏） ====
  var wrap = document.getElementById('cbSplash');
  if (!wrap) return;
  // 动画期间必须吞掉所有点击 / 触摸，绝不能穿透到下面的首页造成误触跳转。
  // 遮罩本身 pointer-events:auto，这里再加捕获阶段拦截做双保险。
  var swallow = function (e) { if (e.cancelable) e.preventDefault(); e.stopPropagation(); };
  ['pointerdown','pointerup','mousedown','mouseup','touchstart','touchend','touchcancel','click','dblclick','contextmenu','wheel'].forEach(function (t) {
    wrap.addEventListener(t, swallow, true);
  });
  wrap.style.pointerEvents = 'auto';
  // 主题 class 内联脚本已按 html.cb-dark 预判；这里按 app.js 渲染后的 body.dim 再校准一次
  try { if (document.body.classList.contains('dim')) wrap.classList.add('dark'); } catch (e) {}

  var bubbles = '', fh = '', ph = '', sh = '';
  var flowers = [], petals = [], sparkles = [], bubblesArr = [];
  for (var i = 0; i < 7; i++) {
    var sz = 26 + rnd(i + 31) * 40;
    bubbles += '<div class="cb-sp-bubble" style="width:' + sz + 'px;height:' + sz + 'px;left:' + (8 + rnd(i + 32) * 80) + '%;top:' + (30 + rnd(i + 33) * 55) + '%"></div>';
    bubblesArr.push({ delay: rnd(i + 34) * .6, rise: 60 + rnd(i + 35) * 90 });
  }
  flowerDefs.forEach(function (d, i) {
    fh += '<div class="cb-sp-flower" id="cbs-f' + i + '">' + makeFlowerSVG(d) + '</div>';
    var a = -2.2 + (i + .5) / flowerDefs.length * 2.9 + (rnd(i + 1) - .5) * .3;
    flowers.push({ id: 'cbs-f' + i, ang: a, dist: 78 + rnd(i + 2) * 58, size: .58 + rnd(i + 3) * .42, delay: rnd(i + 4) * .45, spin: (rnd(i + 5) - .5) * 240, fall: 24 + rnd(i + 6) * 30 });
  });
  var pc = ['#ff7a94', '#ffd24a', '#fffdf5', '#ffb0c0', '#ffe07a', '#ff8fa3'];
  for (var i = 0; i < 14; i++) {
    ph += '<div class="cb-sp-petal" id="cbs-p' + i + '">' + petalSVG(pc[i % pc.length]) + '</div>';
    petals.push({ id: 'cbs-p' + i, ang: -2.3 + rnd(i + 11) * 3.1, dist: 70 + rnd(i + 12) * 108, size: .45 + rnd(i + 13) * .6, delay: rnd(i + 14) * .6, spin: (rnd(i + 15) - .5) * 560, fall: 28 + rnd(i + 16) * 40 });
  }
  for (var i = 0; i < 8; i++) {
    sh += '<div class="cb-sp-star" id="cbs-s' + i + '"><svg width="20" height="20" viewBox="-10 -10 20 20"><path d="M0 -9 L2 -2 L9 0 L2 2 L0 9 L-2 2 L-9 0 L-2 -2 Z" fill="#fff6c8"/></svg></div>';
    sparkles.push({ id: 'cbs-s' + i, ang: -2.2 + rnd(i + 21) * 2.9, dist: 82 + rnd(i + 22) * 100, delay: rnd(i + 23) * .6, size: .45 + rnd(i + 24) * .8, fall: 26 + rnd(i + 25) * 30 });
  }
  var titleSpans = ''; for (var i = 0; i < TITLE.length; i++) titleSpans += '<span class="cb-sp-ch" id="cbs-c' + i + '">' + TITLE[i] + '</span>';

  wrap.innerHTML =
    '<div class="cb-sp-bubbles">' + bubbles + '</div>' +
    '<div class="cb-sp-core"><img src="' + ICON + '" alt=""></div>' +
    '<div class="cb-sp-flowers">' + fh + '</div>' +
    '<div class="cb-sp-petals">' + ph + '</div>' +
    '<div class="cb-sp-stars">' + sh + '</div>' +
    '<div class="cb-sp-title"><div class="cb-sp-big" id="cbs-big">' + titleSpans + '</div><div class="cb-sp-sub" id="cbs-sub">' + SUB + '</div></div>';
  document.body.appendChild(wrap);

  var coreEl = wrap.querySelector('.cb-sp-core');
  var titleEl = wrap.querySelector('.cb-sp-title');
  var bigEl = document.getElementById('cbs-big');
  var subEl = document.getElementById('cbs-sub');
  var chars = []; for (var i = 0; i < TITLE.length; i++) chars.push(document.getElementById('cbs-c' + i));
  flowers.forEach(function (f) { f.el = document.getElementById(f.id); });
  petals.forEach(function (p) { p.el = document.getElementById(p.id); });
  sparkles.forEach(function (s) { s.el = document.getElementById(s.id); });
  var bubbleEls = wrap.querySelectorAll('.cb-sp-bubble');

  function setXY(el, x, y, rot, scale, op) {
    el.style.transform = 'translate(' + x.toFixed(2) + 'px,' + y.toFixed(2) + 'px) rotate(' + rot.toFixed(2) + 'deg) scale(' + scale.toFixed(3) + ')';
    el.style.opacity = op.toFixed(3);
  }

  function frame(ms) {
    var t = ms / 1000; // 秒
    // 图标弹出
    var cp = seg(t, .12, .52), cs = easeBack(cp);
    coreEl.style.transform = 'scale(' + cs.toFixed(3) + ')';
    coreEl.style.opacity = seg(t, .12, .3).toFixed(3);
    // 花朵 / 花瓣 / 星光：从花束点撒落
    flowers.forEach(function (f) {
      var p = seg(t, .56 + f.delay, 1.48 + f.delay), e = ease(p);
      var d = f.dist * e, x = BX + Math.cos(f.ang) * d, y = BY + Math.sin(f.ang) * d + f.fall * e * e;
      var fade = 1 - seg(t, 1.74 + f.delay, 2.24 + f.delay);
      var sc = e < .001 ? 0 : f.size * easeOut(p);
      setXY(f.el, x, y, f.spin * e, sc, clamp(p * 4, 0, 1) * easeOut(p) * fade);
    });
    petals.forEach(function (p) {
      var q = seg(t, .52 + p.delay, 1.34 + p.delay), e = ease(q);
      var d = p.dist * e, x = BX + Math.cos(p.ang) * d, y = BY + Math.sin(p.ang) * d + p.fall * e * e;
      setXY(p.el, x, y, p.spin * e, p.size * easeOut(q), clamp(q * 4, 0, 1) * (1 - seg(t, 1.67 + p.delay, 2.12 + p.delay)));
    });
    sparkles.forEach(function (s) {
      var q = seg(t, .68 + s.delay, 1.44 + s.delay), e = ease(q);
      var d = s.dist * e, x = BX + Math.cos(s.ang) * d, y = BY + Math.sin(s.ang) * d + s.fall * e * e;
      setXY(s.el, x, y, 0, s.size * (.6 + .4 * Math.sin(t * 8 + s.ang)), (1 - seg(t, 1.67 + s.delay, 2.12 + s.delay)) * q);
    });
    for (var i = 0; i < bubbleEls.length; i++) {
      var b = bubblesArr[i], q = seg(t, .12, 2.5);
      bubbleEls[i].style.transform = 'translateY(' + (-b.rise * q).toFixed(1) + 'px)';
      bubbleEls[i].style.opacity = (.9 * seg(t, .12 + b.delay, .52 + b.delay) * (1 - seg(t, 2.2, 2.7))).toFixed(3);
    }
    // 标题：整体淡入 + 逐字从模糊落位 + 字距收拢
    var to = seg(t, 1.34, 1.64) * (1 - seg(t, 2.3, 2.7));
    titleEl.style.opacity = to.toFixed(3);
    titleEl.style.transform = 'translateY(' + ((1 - to) * 14).toFixed(1) + 'px)';
    bigEl.style.letterSpacing = ((1 - to) * 16 + 6).toFixed(1) + 'px';
    for (var i = 0; i < chars.length; i++) {
      var ch = seg(t, 1.4 + i * .075, 1.78 + i * .075), ce = easeOut(ch);
      chars[i].style.opacity = (to * ce).toFixed(3);
      chars[i].style.transform = 'translateY(' + ((1 - ce) * 22).toFixed(1) + 'px) scale(' + (.86 + .14 * ce).toFixed(3) + ')';
      chars[i].style.filter = 'blur(' + ((1 - ce) * 9).toFixed(1) + 'px)';
    }
    var sp = seg(t, 1.68, 2.12) * (1 - seg(t, 2.3, 2.7));
    subEl.style.opacity = sp.toFixed(3);
    subEl.style.transform = 'translateY(' + ((1 - sp) * 10).toFixed(1) + 'px)';
    subEl.style.letterSpacing = ((1 - sp) * 12 + 6).toFixed(1) + 'px';
    // 整体淡出交接给首页
    wrap.style.opacity = (1 - seg(t, 2.62, 3.05)).toFixed(3);
  }

  var start = null;
  function reveal() {
    // v111：等首页真正绘制完成再揭幕，避免动画结束露出空白页；
    // 最多再等约 0.7 秒，防止极端情况下标记缺失把遮罩卡死。
    var waited = 0;
    function step() {
      // v112：样式表已改为异步加载，揭幕前必须等它就绪，否则会闪一下无样式首页
      var pending = window.__cbHomeReady !== true || window.__cbStyleReady !== true;
      if (pending && waited < 120) {
        waited++;
        requestAnimationFrame(step);
        return;
      }
      if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
      // 异步样式可能在 paint() 之后才到位，揭幕时补一次布局测量
      try { window.dispatchEvent(new Event('resize')); } catch (e) {}
    }
    step();
  }
  function loop(ts) {
    if (start === null) start = ts;
    var ms = ts - start;
    frame(ms);
    if (ms < DUR) {
      requestAnimationFrame(loop);
    } else {
      try { sessionStorage.setItem('cb_splash_done', '1'); } catch (e) {}
      reveal();
    }
  }
  requestAnimationFrame(loop);
})();

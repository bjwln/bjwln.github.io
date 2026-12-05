---
title: 摸鱼
date: 2026-11-07 00:00:00
type: moyu
top_img: false
aside: false
comment: false
description: 忙里偷闲的角落——每日资讯、月下问运势，摸鱼小游戏
---

<link rel="stylesheet" href="/css/moyu.css?v=20261205b">

<div id="moyu-app">

<header class="m-header">
<svg class="m-fish" viewBox="0 0 64 40" width="46" height="29" aria-hidden="true">
<g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
<path d="M14 20 C22 8 44 8 50 20 C44 32 22 32 14 20 Z"/>
<path d="M50 20 L58 12 L58 28 Z"/>
<circle cx="24" cy="18" r="1.6" fill="currentColor"/>
<path d="M30 12 C34 14 34 26 30 28"/>
<path d="M12 20 L6 16 M12 20 L6 24"/>
</g>
</svg>
<h1 class="m-title">摸鱼</h1>
<span class="m-sub">MOYU · TAKE A BREAK</span>
<p class="m-motto">忙里偷闲的角落：玄学、小游戏，或者只是发发呆。</p>
</header>

<section class="m-brief" id="moyu-brief" aria-label="每日资讯">
<div class="m-brief-head">
<div class="m-brief-heading">
<h2 class="m-brief-title"><i class="fas fa-newspaper" aria-hidden="true"></i>每日资讯</h2>
<span class="m-brief-date" id="mb-date"></span>
</div>
<div class="m-brief-actions">
<span class="m-brief-updated" id="mb-updated"></span>
<button class="m-brief-refresh" id="mb-refresh" type="button" title="刷新数据" aria-label="刷新数据"><i class="fas fa-arrows-rotate" aria-hidden="true"></i></button>
<button class="m-brief-toggle" id="mb-toggle" type="button" title="收起每日资讯" aria-label="收起每日资讯" aria-expanded="true" aria-controls="mb-body"><i class="fas fa-chevron-up" aria-hidden="true"></i></button>
</div>
</div>

<div class="m-brief-mini" id="mb-mini">
<div class="mb-mini-weather" id="mb-mini-weather"><span class="mb-mini-dim">天气加载中…</span></div>
<div class="mb-mini-chips" id="mb-mini-market"><span class="mb-mini-dim">行情加载中…</span></div>
<div class="mb-mini-hint">展开查看国内外新闻、AI 解读与完整建议</div>
</div>

<div class="m-brief-body" id="mb-body">
<div class="m-brief-body-inner">

<div class="m-brief-grid">

<div class="mb-card mb-weather" id="mb-weather">
<div class="mb-loading"><i class="fas fa-spinner fa-spin"></i> 正在定位…</div>
</div>

<div class="mb-card mb-market" id="mb-market">
<div class="mb-loading"><i class="fas fa-spinner fa-spin"></i> 正在获取行情…</div>
</div>

<div class="mb-card mb-news">
<div class="mb-news-col">
<h3 class="mb-col-title"><i class="fas fa-flag" aria-hidden="true"></i>国内要闻</h3>
<div class="mb-news-list" id="mb-news-cn"><div class="mb-loading"><i class="fas fa-spinner fa-spin"></i> 加载中…</div></div>
</div>
<div class="mb-news-col">
<h3 class="mb-col-title"><i class="fas fa-globe" aria-hidden="true"></i>国际视野</h3>
<div class="mb-news-list" id="mb-news-world"><div class="mb-loading"><i class="fas fa-spinner fa-spin"></i> 加载中…</div></div>
</div>
</div>

<div class="mb-card mb-github">
<h3 class="mb-col-title"><i class="fab fa-github" aria-hidden="true"></i>GitHub 今日热门<span class="mb-gh-sub">TRENDING · TOP 10</span></h3>
<div class="mb-gh-grid" id="mb-github"><div class="mb-loading"><i class="fas fa-spinner fa-spin"></i> 加载中…</div></div>
</div>

<div class="mb-card mb-advice">
<h3 class="mb-col-title"><i class="fas fa-lightbulb" aria-hidden="true"></i>今日解读 · 原因与建议</h3>
<div class="mb-ai" id="mb-ai" hidden></div>
<ul class="mb-advice-list" id="mb-advice"></ul>
<p class="mb-note">解读由规则与 AI 依据公开行情和新闻生成，仅供参考，不构成投资建议。</p>
</div>

</div>

<p class="m-brief-quote" id="mb-quote"></p>

</div>
</div>

</section>

<section class="m-grid">

<a class="m-card m-featured" href="/fortune/">
<div class="m-card-body">
<span class="m-card-tag">玄学 · 生辰存本地</span>
<h2 class="m-card-title">月下问运</h2>
<span class="m-card-en">MOONLIT FORTUNE · 塔罗 × 八字</span>
<p class="m-card-desc">写下生辰，看四柱五行、大运流年与今日干支；再抽三张塔罗牌，让牌面和命盘互相应答。所有解读在本地完成，生辰只存在你自己的浏览器里。</p>
<span class="m-card-btn">带上问题，去问一卦 <i class="fas fa-arrow-right"></i></span>
</div>
<div class="m-card-art" aria-hidden="true">
<svg viewBox="0 0 210 150" width="210" height="150">
<g class="fan-card fan-left">
<rect x="1" y="1" width="62" height="88" rx="7"/>
<path d="M32 28 C39 38 44 42 44 50 A12 12 0 0 1 20 50 C20 42 25 38 32 28 Z"/>
<path d="M32 36 L32 58 M16 68 L48 68"/>
</g>
<g class="fan-card fan-mid">
<rect x="1" y="1" width="66" height="94" rx="7"/>
<path d="M34 24 C42 36 48 41 48 50 A14 14 0 0 1 20 50 C20 41 26 36 34 24 Z"/>
<path d="M34 34 L34 60 M15 72 L53 72 M23 80 L45 80"/>
<circle cx="34" cy="86" r="2"/>
</g>
<g class="fan-card fan-right">
<rect x="1" y="1" width="62" height="88" rx="7"/>
<circle cx="32" cy="44" r="13"/>
<path d="M32 31 L35 38 L32 44 L35 50 L32 57 M32 38 L28 42 M32 48 L28 52"/>
<path d="M19 68 L45 68"/>
</g>
</svg>
</div>
</a>

<a class="m-card m-featured m-train-card" href="/train/">
<div class="m-card-body">
<span class="m-card-tag">旅程 · Three.js WebGPU</span>
<h2 class="m-card-title">秋日无限列车</h2>
<span class="m-card-en">GOLDEN HOUR · AN ENDLESS RIDE</span>
<p class="m-card-desc">一列蒸汽火车驶过黄金时刻的欧式乡野——麦田、湖泊、松林、隧道与高架石桥，从黄昏一路开进亮起车灯的暮色。车厢、山水、蒸汽与汽笛全由代码生成；按 1–5 换机位，C 进驾驶室，D 交给导演剪片。</p>
<span class="m-card-btn m-btn-gold">检票上车 <i class="fas fa-arrow-right"></i></span>
</div>
<div class="m-card-art" aria-hidden="true">
<svg class="train-art" viewBox="0 0 210 150" width="210" height="150">
<path class="tr-hill" d="M140 92 C158 78 182 78 206 62"/>
<circle class="tr-sun-halo" cx="161" cy="46" r="20"/>
<circle class="tr-sun" cx="161" cy="46" r="11"/>
<path class="tr-bird" d="M40 30 q3 -3 6 0 q3 -3 6 0 M58 21 q2.5 -2.5 5 0 q2.5 -2.5 5 0"/>
<path class="tr-wire" d="M4 30 Q72 40 140 28 Q165 22 190 26 Q199 27 206 25"/>
<path class="tr-wire" d="M4 36 Q72 46 140 34 Q165 28 190 32 Q199 33 206 31"/>
<path class="tr-pole" d="M140 104 V20 M190 104 V18 M133 26 H147 M133 31 H147 M183 24 H197 M183 29 H197"/>
<g class="tr-train">
<g class="tr-smoke">
<circle class="tr-puff" style="--i:0" cx="116.5" cy="45" r="3"/>
<circle class="tr-puff" style="--i:1" cx="116.5" cy="45" r="3"/>
<circle class="tr-puff" style="--i:2" cx="116.5" cy="45" r="3"/>
<circle class="tr-puff" style="--i:3" cx="116.5" cy="45" r="3"/>
</g>
<circle class="tr-lamp-halo" cx="126" cy="69" r="6.5"/>
<circle class="tr-lamp" cx="126" cy="69" r="2"/>
<path class="tr-coach" d="M4 58 Q17.5 52 31 58"/>
<rect class="tr-coach" x="4" y="58" width="27" height="26" rx="3"/>
<path class="tr-coach" d="M7 91 H28"/>
<rect class="tr-window" x="8" y="63" width="6" height="7" rx="1"/>
<rect class="tr-window" x="15.5" y="63" width="6" height="7" rx="1"/>
<rect class="tr-window" x="23" y="63" width="6" height="7" rx="1"/>
<circle class="tr-wheel-sm" cx="10" cy="100" r="4"/>
<circle class="tr-wheel-sm" cx="25" cy="100" r="4"/>
<path class="tr-engine" d="M31 82 H34 M53 82 H57"/>
<rect class="tr-engine" x="34" y="66" width="19" height="18" rx="2"/>
<path class="tr-engine" d="M36 91 H51"/>
<circle class="tr-wheel-sm" cx="39" cy="100" r="4"/>
<circle class="tr-wheel-sm" cx="48" cy="100" r="4"/>
<path class="tr-engine" d="M55.5 54 Q67.5 50 79.5 54"/>
<rect class="tr-engine" x="57" y="54" width="21" height="30" rx="2"/>
<rect class="tr-cabwin" x="61" y="59" width="12" height="10" rx="1"/>
<path class="tr-engine" d="M60 91 H75"/>
<circle class="tr-wheel-sm" cx="67" cy="100" r="4"/>
<path class="tr-engine" d="M78 64 H118 a5 5 0 0 1 5 5 V79 a5 5 0 0 1 -5 5 H78"/>
<path class="tr-engine" d="M83 64 v-2.5 a5.5 5.5 0 0 1 11 0 V64 M113 64 l1 -12 h5 l1 12"/>
<rect class="tr-engine" x="111" y="48.5" width="11" height="3.5" rx="1"/>
<path class="tr-brass" d="M99 64 V84 M108 64 V84"/>
<path class="tr-engine" d="M55 84 H128 M128 84 V99 L135 102"/>
<circle class="tr-wheel-sm" cx="124" cy="100" r="4"/>
<circle class="tr-driver" cx="96" cy="96" r="8"/>
<circle class="tr-driver" cx="112" cy="96" r="8"/>
<path class="tr-spoke" d="M96 89.5 V102.5 M89.5 96 H102.5"/>
<path class="tr-spoke" d="M112 89.5 V102.5 M105.5 96 H118.5"/>
<path class="tr-rod" d="M99 96 H115"/>
</g>
<path class="tr-rail" d="M2 104 H208"/>
<path class="tr-sleepers" d="M2 110 H208"/>
</svg>
</div>
</a>

<a class="m-card m-featured m-jimao-card" href="/jimao/">
<div class="m-card-body">
<span class="m-card-tag">射击 · Three.js</span>
<h2 class="m-card-title">几猫港区</h2>
<span class="m-card-en">JIMAO PORT · FIRST-PERSON OPS</span>
<p class="m-card-desc">雨没停,天没亮。港区防御系统失控,武装巡逻封锁了泊位——五分钟内切断堆场、仓库、码头三处中继,然后登船撤离。锈犬巡地,夜鸥巡天,每断一处中继,增援都会循声而来。</p>
<span class="m-card-btn m-btn-orange">开始行动 <i class="fas fa-arrow-right"></i></span>
</div>
<div class="m-card-art" aria-hidden="true">
<svg class="jimao-art" viewBox="0 0 210 150" width="210" height="150">
<g class="jp-rain">
<line x1="26" y1="20" x2="22" y2="32"/>
<line x1="46" y1="14" x2="42" y2="26"/>
<line x1="66" y1="24" x2="62" y2="36"/>
<line x1="90" y1="16" x2="86" y2="28"/>
</g>
<circle class="jp-sun-halo" cx="108" cy="30" r="16"/>
<circle class="jp-sun-big" cx="108" cy="30" r="9"/>
<g class="jp-containers">
<rect x="16" y="78" width="52" height="16" rx="1.5"/>
<rect x="16" y="61" width="52" height="16" rx="1.5"/>
<rect x="22" y="44" width="40" height="16" rx="1.5"/>
<rect x="78" y="78" width="34" height="16" rx="1.5"/>
<rect x="78" y="61" width="34" height="16" rx="1.5"/>
</g>
<path d="M10 94 L200 94"/>
<g class="jp-crane">
<path d="M118 36 L198 36"/>
<path d="M124 36 L124 94 M192 36 L192 94"/>
<path d="M124 48 L192 48"/>
<rect class="jp-trolley" x="144" y="29" width="14" height="7" rx="1"/>
<g class="jp-swing">
<path d="M151 36 L151 58"/>
<rect x="137" y="58" width="30" height="13" rx="1.5"/>
</g>
</g>
<g class="jp-cross">
<circle cx="151" cy="64" r="18"/>
<path d="M151 38 L151 45 M151 83 L151 90 M129 64 L136 64 M171 64 L178 64"/>
</g>
</svg>
</div>
</a>

<a class="m-card m-tool" href="/moyu/pdf/">
<span class="m-tool-icon"><svg viewBox="0 0 48 56" width="30" height="35"><path d="M8 4 L30 4 L40 14 L40 52 L8 52 Z"/><path d="M30 4 L30 14 L40 14"/><path d="M15 24 L33 24 M15 31 L33 31 M15 38 L27 38"/></svg></span>
<div class="m-tool-body">
<h3 class="m-tool-title">PDF 工具箱</h3>
<span class="m-tool-en">PDF TOOLKIT · LOCAL</span>
<p class="m-tool-desc">合并、提取页面、删除页面、旋转、图片互转——文件不出浏览器，处理完即走。灵感来自 PDFCraft。</p>
</div>
<span class="m-tool-arrow"><i class="fas fa-arrow-right"></i></span>
</a>

<button class="m-card m-placeholder m-links-card" id="moyu-links-card" type="button" aria-haspopup="dialog">
<i class="fas fa-compass" aria-hidden="true"></i>
<h3 class="m-ph-title">实用工具 · 推荐</h3>
<p class="m-ph-desc">收藏夹里的好用网站，点开看看。<b id="moyu-links-count"></b></p>
</button>

</section>

<footer class="m-foot">摸鱼虽好，可不要耽误正经事哦。</footer>

<div class="m-modal" id="moyu-links-modal" role="dialog" aria-modal="true" aria-label="实用工具推荐">
<div class="m-modal-panel">
<div class="m-modal-head">
<div>
<h3 class="m-modal-title">实用工具 · 网址推荐</h3>
<span class="m-modal-sub">点开即用 · 新窗口打开</span>
</div>
<button class="m-modal-close" id="moyu-links-close" type="button" aria-label="关闭"><i class="fas fa-xmark"></i></button>
</div>
<div class="m-modal-list" id="moyu-links-list">
<div class="m-links-loading"><i class="fas fa-spinner fa-spin"></i> 加载中...</div>
</div>
<p class="m-links-empty" id="moyu-links-empty" hidden>还没有推荐，去后台管理「摸鱼链接」里加几个吧。</p>
</div>
</div>

</div>

<script src="/js/moyu-brief.js?v=20261110a" defer></script>
<script src="/js/moyulinks.js?v=20261108b" defer></script>

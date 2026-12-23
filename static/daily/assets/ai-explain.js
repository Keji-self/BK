// 低空经济日报 · AI 助读（个人使用，默认关闭，不依赖扩展）
// 启用：任意日报页加 ?ai=1（只写本机 localStorage）；关闭：?ai=0。
// 配置：选中正文文字 → 点「问 AI」→ 右上角「设置」。Key 只存本机 localStorage。
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.boot();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var ENABLED_KEY = 'daily.aiExplain.enabled';
  var CONFIG_KEY = 'daily.aiExplain.config';
  var DEFAULT_CONFIG = { baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', apiKey: '' };
  var MAX_SELECTION = 1000;
  var REQUEST_TIMEOUT_MS = 90000;
  var TEST_TIMEOUT_MS = 20000;
  var SYSTEM_PROMPT = [
    '你是《低空经济日报》的阅读助手，面向刚入门的读者。用户会选中文章中的一段文字并向你提问。',
    '回答要求：',
    '1. 先直接回答，再用通俗的话解释；必要时指出常见误解。',
    '2. 用词准确，不编造数据、来源或引文；不确定就明确说“不确定”。',
    '3. 用简洁的纯文本中文回答，不要使用 Markdown 标题、表格、代码块或加粗标记；需要列举时用「1. 2. 3.」。',
    '4. 一般控制在 300 字以内，除非用户要求更详细。'
  ].join('\n');
  var QUICK_ASKS = [
    { label: '通俗解释', q: '请用通俗的话解释一下这是什么意思。' },
    { label: '打个比方', q: '能打个比方帮我理解吗？' },
    { label: '为什么重要', q: '它为什么重要？和文章里说的有什么关系？' }
  ];

  // ---------- 纯函数（Node 测试可直接 require） ----------

  function normalizeBaseUrl(v) {
    var s = String(v == null ? '' : v).trim().replace(/\/+$/, '');
    if (!s || !/^https?:\/\//i.test(s)) return '';
    try {
      var u = new URL(s);
      return /^https?:$/.test(u.protocol) ? s : '';
    } catch (e) {
      return '';
    }
  }

  function chatEndpoint(baseUrl) {
    var s = normalizeBaseUrl(baseUrl);
    if (!s) return '';
    return /\/chat\/completions$/i.test(s) ? s : s + '/chat/completions';
  }

  function cleanSelectionText(text, maxLen) {
    var s = String(text == null ? '' : text)
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    var cap = Number(maxLen) > 0 ? Number(maxLen) : MAX_SELECTION;
    if (s.length > cap) s = s.slice(0, cap).replace(/\s+$/, '') + '…';
    return s;
  }

  function buildFirstUserPrompt(parts) {
    var p = parts || {};
    var head = '【文章】' + (p.title || '低空经济日报') + (p.date ? '（' + p.date + '）' : '');
    return [
      head,
      '【选中文字】\n' + String(p.selection || ''),
      '【我的问题】\n' + String(p.question || '')
    ].join('\n');
  }

  function extractTextPart(v) {
    if (typeof v === 'string') return v;
    if (Array.isArray(v)) {
      return v.map(function (p) {
        if (p && typeof p === 'object') return String(p.text != null ? p.text : (p.content != null ? p.content : ''));
        return String(p == null ? '' : p);
      }).join('');
    }
    return '';
  }

  function extractMessageContent(jsonText) {
    try {
      var j = JSON.parse(String(jsonText == null ? '' : jsonText));
      var c = j && j.choices && j.choices[0];
      if (!c) return '';
      return extractTextPart(c.message && c.message.content) || extractTextPart(c.text) || '';
    } catch (e) {
      return '';
    }
  }

  function createSseDecoder(onDelta) {
    var buf = '';
    var sawDone = false;
    var errText = '';
    function handleLine(rawLine) {
      var line = String(rawLine == null ? '' : rawLine).replace(/\r$/, '');
      if (!line || line.charAt(0) === ':') return;
      if (line.slice(0, 5) !== 'data:') return;
      var payload = line.slice(5).trim();
      if (!payload) return;
      if (payload === '[DONE]') { sawDone = true; return; }
      try {
        var j = JSON.parse(payload);
        if (j && j.error) {
          var em = j.error.message || j.error;
          if (!errText && typeof em === 'string') errText = em;
          return;
        }
        var c = j && j.choices && j.choices[0];
        if (!c) return;
        var t = extractTextPart(c.delta && c.delta.content);
        if (!t) t = extractTextPart(c.message && c.message.content);
        if (!t) t = extractTextPart(c.text);
        if (t) onDelta(t);
      } catch (e) { /* 忽略非 JSON 的 keepalive 行 */ }
    }
    return {
      push: function (chunk) {
        buf += String(chunk == null ? '' : chunk);
        var idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          handleLine(buf.slice(0, idx));
          buf = buf.slice(idx + 1);
        }
      },
      flush: function () {
        if (buf) { handleLine(buf); buf = ''; }
      },
      isDone: function () { return sawDone; },
      getError: function () { return errText; }
    };
  }

  function collectSseText(text) {
    var out = '';
    var sse = createSseDecoder(function (d) { out += d; });
    sse.push(text);
    sse.flush();
    return out;
  }

  function normalizeConfig(raw) {
    var s = raw && typeof raw === 'object' ? raw : {};
    return {
      baseUrl: typeof s.baseUrl === 'string' && s.baseUrl.trim() ? s.baseUrl.trim() : DEFAULT_CONFIG.baseUrl,
      model: typeof s.model === 'string' && s.model.trim() ? s.model.trim() : DEFAULT_CONFIG.model,
      apiKey: typeof s.apiKey === 'string' ? s.apiKey.trim() : ''
    };
  }

  function validateConfig(raw) {
    var o = raw && typeof raw === 'object' ? raw : {};
    var baseUrl = normalizeBaseUrl(o.baseUrl);
    var apiKey = String(o.apiKey == null ? '' : o.apiKey).trim();
    var model = String(o.model == null ? '' : o.model).trim();
    var errors = [];
    if (!baseUrl) errors.push('API 地址需以 http:// 或 https:// 开头');
    if (!apiKey) errors.push('请填写 API Key');
    if (!model) errors.push('请填写模型名');
    return { ok: errors.length === 0, errors: errors, value: { baseUrl: baseUrl, apiKey: apiKey, model: model } };
  }

  function apiErrorText(status, bodyText) {
    var detail = '';
    try {
      var j = JSON.parse(String(bodyText == null ? '' : bodyText));
      var e = j && (j.error || j);
      detail = e && (e.message || e.detail) ? String(e.message || e.detail) : '';
    } catch (err) { /* 非 JSON 错误体 */ }
    detail = detail.replace(/\s+/g, ' ').trim().slice(0, 140);
    var code = Number(status) || 0;
    if (code === 401) return 'API Key 无效或过期（401），请点右上角「设置」检查。';
    if (code === 403) return '请求被拒绝（403）' + (detail ? '：' + detail : '，请检查 Key 权限或额度。');
    if (code === 404) return '接口地址或模型名不对（404），请检查「设置」里的 API 地址和模型。';
    if (code === 429) return '请求太频繁或额度用完（429），请稍后再试。';
    if (code >= 500) return 'AI 服务暂时出错（' + code + '），请稍后重试。';
    return '请求失败（' + code + '）' + (detail ? '：' + detail : '。');
  }

  // ---------- 浏览器端 ----------

  var CSS = `
:host {
  all: initial;
  display: block;
  position: fixed;
  inset: 0;
  z-index: 2147483000;
  pointer-events: none;
  --ink: #111;
  --ink-soft: #444;
  --muted: #767676;
  --line: #e3e3e3;
  --bg: #fff;
  --bg-soft: #f7f7f6;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif;
  font-family: var(--sans);
  font-size: 16px;
  line-height: 1.6;
  color: var(--ink);
  -webkit-text-size-adjust: 100%;
}
*, *::before, *::after { box-sizing: border-box; }
button, input, textarea { font: inherit; color: inherit; margin: 0; }
[hidden] { display: none !important; }

.pill {
  position: fixed;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  background: #111;
  color: #fff;
  border: 1px solid #111;
  border-radius: 0;
  padding: 9px 15px;
  font-family: var(--sans);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.2;
  cursor: pointer;
  touch-action: manipulation;
  user-select: none;
  -webkit-user-select: none;
  white-space: nowrap;
}
.pill:hover { background: #2a2a2a; }
.pill .dot { width: 6px; height: 6px; background: #10b981; display: inline-block; flex: none; }
.pill[data-mode="mobile"] {
  left: 50%;
  bottom: calc(22px + env(safe-area-inset-bottom, 0px));
  transform: translateX(-50%);
  padding: 12px 22px;
  font-size: 15px;
  min-height: 46px;
  box-shadow: 0 2px 0 rgba(0, 0, 0, .1);
}

.backdrop {
  position: fixed;
  inset: 0;
  background: rgba(17, 17, 17, .42);
  pointer-events: auto;
}

.sheet {
  position: fixed;
  pointer-events: auto;
  background: var(--bg);
  color: var(--ink);
  border: 1px solid var(--ink);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
@media (max-width: 640px) {
  .sheet {
    left: 0;
    right: 0;
    bottom: 0;
    border-left: 0;
    border-right: 0;
    border-bottom: 0;
    max-height: 86vh;
    max-height: 86dvh;
    padding-bottom: env(safe-area-inset-bottom, 0px);
    animation: sheet-up .18s ease-out;
  }
}
@media (min-width: 641px) {
  .sheet {
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    width: min(620px, calc(100vw - 48px));
    max-height: min(80vh, 720px);
    animation: sheet-in .15s ease-out;
  }
}
@keyframes sheet-up { from { transform: translateY(14px); opacity: .7; } to { transform: none; opacity: 1; } }
@keyframes sheet-in { from { opacity: 0; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .sheet { animation: none !important; } }

.sheet-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 12px 10px 14px;
  border-bottom: 1px solid var(--line);
}
.eyebrow {
  flex: 1;
  min-width: 0;
  font-family: var(--mono);
  font-size: 11px;
  letter-spacing: .06em;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.head-btn {
  flex: none;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 0;
  min-height: 36px;
  padding: 6px 9px;
  font-size: 13px;
  color: var(--ink-soft);
  cursor: pointer;
}
.head-btn:hover { border-color: var(--ink); color: var(--ink); }
.head-btn:disabled { opacity: .35; cursor: default; }
.close-btn { width: 36px; padding: 0; font-size: 24px; line-height: 1; }

.chat-view { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.selbox {
  flex: none;
  margin: 12px 14px 0;
  border-left: 3px solid var(--ink);
  background: var(--bg-soft);
  padding: 8px 12px 9px;
  max-height: 104px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.sel-label {
  margin: 0 0 2px;
  font-family: var(--mono);
  font-size: 10.5px;
  letter-spacing: .05em;
  color: var(--muted);
}
.sel-text {
  margin: 0;
  font-size: 14px;
  line-height: 1.65;
  color: var(--ink-soft);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  padding: 14px 14px 4px;
}
.turn { margin: 0 0 16px; }
.turn-q {
  margin: 0 0 5px;
  font-family: var(--mono);
  font-size: 11.5px;
  letter-spacing: .02em;
  color: var(--muted);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.turn-q::before { content: "问 · "; color: var(--ink); }
.turn-a {
  font-size: 15.5px;
  line-height: 1.75;
  color: var(--ink);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.turn-a.streaming::after {
  content: "▍";
  display: inline-block;
  margin-left: 1px;
  animation: blink 1s steps(1) infinite;
}
@keyframes blink { 50% { opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .turn-a.streaming::after { animation: none; } }
.turn-a.error {
  color: #8a1c1c;
  background: #fbf3f2;
  border-left: 2px solid #8a1c1c;
  padding: 6px 10px;
  font-size: 14px;
}
.retry-btn {
  margin-top: 7px;
  background: #fff;
  border: 1px solid var(--ink);
  border-radius: 0;
  padding: 5px 12px;
  font-size: 13px;
  color: var(--ink);
  cursor: pointer;
  min-height: 34px;
}
.retry-btn:hover { background: var(--bg-soft); }

.composer {
  flex: none;
  border-top: 1px solid var(--line);
  padding: 10px 14px 12px;
  background: var(--bg);
}
.chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
.chip {
  background: #fff;
  border: 1px solid #d4d4d4;
  border-radius: 0;
  padding: 4px 10px;
  min-height: 32px;
  font-size: 13px;
  color: var(--ink-soft);
  cursor: pointer;
  touch-action: manipulation;
}
.chip:hover { border-color: var(--ink); color: var(--ink); }
.chip:disabled { opacity: .4; cursor: default; }
.input-row { display: flex; align-items: flex-end; gap: 8px; }
.q-input {
  flex: 1;
  min-width: 0;
  resize: none;
  border: 1px solid var(--ink);
  border-radius: 0;
  padding: 9px 10px;
  min-height: 46px;
  max-height: 120px;
  font-size: 16px;
  line-height: 1.5;
  background: #fff;
  color: var(--ink);
  outline: none;
}
.q-input:focus { box-shadow: 0 0 0 2px rgba(17, 17, 17, .12); }
.send {
  flex: none;
  background: var(--ink);
  color: #fff;
  border: 1px solid var(--ink);
  border-radius: 0;
  min-height: 46px;
  padding: 0 16px;
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  touch-action: manipulation;
}
.send:hover { background: #2a2a2a; }
.send:disabled { opacity: .4; cursor: default; }
.form-hint { margin: 6px 0 0; font-size: 11.5px; line-height: 1.5; color: var(--muted); }

.settings-view { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; }
.settings { padding: 14px 14px 16px; }
.settings h3 { margin: 0 0 4px; font-size: 16px; line-height: 1.4; }
.settings .note { margin: 0 0 14px; font-size: 12.5px; line-height: 1.65; color: var(--muted); }
.field { display: block; margin: 0 0 12px; }
.field span {
  display: block;
  margin-bottom: 4px;
  font-family: var(--mono);
  font-size: 11px;
  letter-spacing: .04em;
  color: var(--ink-soft);
}
.field input {
  width: 100%;
  border: 1px solid var(--ink);
  border-radius: 0;
  padding: 9px 10px;
  font-size: 16px;
  background: #fff;
  color: var(--ink);
  outline: none;
}
.field input:focus { box-shadow: 0 0 0 2px rgba(17, 17, 17, .12); }
.actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 14px; }
.btn {
  background: #fff;
  color: var(--ink);
  border: 1px solid var(--ink);
  border-radius: 0;
  padding: 8px 14px;
  min-height: 40px;
  font-size: 14px;
  cursor: pointer;
  touch-action: manipulation;
}
.btn:hover { background: var(--bg-soft); }
.btn.primary { background: var(--ink); color: #fff; }
.btn.primary:hover { background: #2a2a2a; }
.btn:disabled { opacity: .45; cursor: default; }
.status { margin: 10px 0 0; min-height: 1.4em; font-size: 13px; line-height: 1.55; white-space: pre-wrap; color: var(--ink-soft); }
.status.err { color: #8a1c1c; }
.status.ok { color: #0f6b43; }

.toast {
  position: fixed;
  left: 50%;
  bottom: calc(24px + env(safe-area-inset-bottom, 0px));
  transform: translateX(-50%);
  max-width: min(92vw, 420px);
  background: #111;
  color: #fff;
  padding: 10px 16px;
  font-size: 13.5px;
  line-height: 1.55;
  text-align: center;
  pointer-events: none;
  z-index: 2;
}
`;

  function storageGet(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function storageSet(key, val) {
    try { window.localStorage.setItem(key, val); return true; } catch (e) { return false; }
  }
  function storageRemove(key) {
    try { window.localStorage.removeItem(key); } catch (e) { /* ignore */ }
  }

  function handleActivationParam() {
    var params;
    try { params = new URLSearchParams(window.location.search); } catch (e) { return null; }
    var v = params.get('ai');
    if (v !== '1' && v !== '0') return null;
    if (v === '1') storageSet(ENABLED_KEY, '1');
    else storageRemove(ENABLED_KEY);
    params.delete('ai');
    var qs = params.toString();
    try {
      window.history.replaceState(null, '', window.location.pathname + (qs ? '?' + qs : '') + window.location.hash);
    } catch (e) { /* ignore */ }
    return v;
  }

  function getArticleContext() {
    var root = document.querySelector('article.issue');
    if (!root) return null;
    var h1 = root.querySelector('.masthead h1');
    var eyebrow = root.querySelector('.masthead .eyebrow');
    var m = eyebrow && /\d{4}-\d{2}-\d{2}/.exec(eyebrow.textContent || '');
    return {
      root: root,
      title: ((h1 && h1.textContent) || document.title || '').trim(),
      date: m ? m[0] : ''
    };
  }

  function createHost() {
    var host = document.createElement('daily-ai-explain');
    host.id = 'daily-ai-explain-host';
    document.body.appendChild(host);
    var shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<style>${CSS}</style>
<button class="pill" type="button" data-mode="mobile" hidden><span class="dot"></span><span>问 AI</span></button>
<div class="backdrop" hidden></div>
<section class="sheet" role="dialog" aria-modal="true" aria-label="AI 助读" hidden>
  <header class="sheet-head">
    <span class="eyebrow">AI 助读 · 低空经济日报</span>
    <button type="button" class="head-btn settings-btn">设置</button>
    <button type="button" class="head-btn close-btn" aria-label="关闭">×</button>
  </header>
  <div class="chat-view">
    <div class="selbox"><p class="sel-label">选中文字</p><div class="sel-text"></div></div>
    <div class="body"></div>
    <div class="composer">
      <div class="chips"></div>
      <form class="ask-form" novalidate>
        <div class="input-row">
          <textarea class="q-input" rows="2" maxlength="500" enterkeyhint="send" aria-label="你的问题" placeholder="你想问什么？例如：这和 XX 有什么区别？"></textarea>
          <button type="submit" class="send">发送</button>
        </div>
      </form>
      <p class="form-hint">回答由 AI 生成，可能有误；关键数字请回原文/来源核对。</p>
    </div>
  </div>
  <div class="settings-view" hidden>
    <div class="settings">
      <h3>API 设置</h3>
      <p class="note">支持 OpenAI 兼容的 Chat Completions 接口。Key 只保存在这台设备的浏览器 localStorage 里，只随请求发给你填写的 API 地址（默认 DeepSeek，已适配本站跨域）。</p>
      <form class="settings-form" novalidate>
        <label class="field"><span>API 地址</span><input class="cfg-base" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://api.deepseek.com"></label>
        <label class="field"><span>API Key</span><input class="cfg-key" type="password" autocomplete="off" spellcheck="false" placeholder="sk-..."></label>
        <label class="field"><span>模型</span><input class="cfg-model" type="text" autocomplete="off" spellcheck="false" placeholder="deepseek-chat"></label>
        <div class="actions">
          <button type="submit" class="btn primary save-btn">保存</button>
          <button type="button" class="btn test-btn">测试连接</button>
          <button type="button" class="btn back-btn">返回</button>
        </div>
        <p class="status" role="status" aria-live="polite"></p>
      </form>
    </div>
  </div>
</section>
<div class="toast" role="status" hidden></div>`;
    var q = function (sel) { return shadow.querySelector(sel); };
    var ui = {
      host: host,
      shadow: shadow,
      pill: q('.pill'),
      backdrop: q('.backdrop'),
      sheet: q('.sheet'),
      eyebrow: q('.eyebrow'),
      settingsBtn: q('.settings-btn'),
      closeBtn: q('.close-btn'),
      chatView: q('.chat-view'),
      selText: q('.sel-text'),
      body: q('.body'),
      chips: q('.chips'),
      askForm: q('.ask-form'),
      input: q('.q-input'),
      sendBtn: q('.send'),
      settingsView: q('.settings-view'),
      settingsForm: q('.settings-form'),
      cfgBase: q('.cfg-base'),
      cfgKey: q('.cfg-key'),
      cfgModel: q('.cfg-model'),
      testBtn: q('.test-btn'),
      backBtn: q('.back-btn'),
      settingsStatus: q('.status'),
      toastEl: q('.toast'),
      toastTimer: 0,
      chipBtns: []
    };
    QUICK_ASKS.forEach(function (item, idx) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.textContent = item.label;
      b.dataset.idx = String(idx);
      ui.chips.appendChild(b);
      ui.chipBtns.push(b);
    });
    return ui;
  }

  function showToast(ui, text, ms) {
    ui.toastEl.textContent = text;
    ui.toastEl.hidden = false;
    if (ui.toastTimer) clearTimeout(ui.toastTimer);
    ui.toastTimer = setTimeout(function () { ui.toastEl.hidden = true; }, ms || 3400);
  }

  function readConfig() {
    var raw = storageGet(CONFIG_KEY);
    if (raw) {
      try { return normalizeConfig(JSON.parse(raw)); } catch (e) { /* ignore broken config */ }
    }
    return normalizeConfig(null);
  }

  function writeConfig(cfg) {
    return storageSet(CONFIG_KEY, JSON.stringify(cfg));
  }

  function boot() {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    if (document.getElementById('daily-ai-explain-host')) return;

    var act = handleActivationParam();
    if (act === '0') {
      var uiOff = createHost();
      showToast(uiOff, 'AI 助读已在本机关闭（设置仍保留）。', 2800);
      return;
    }
    if (act !== '1' && storageGet(ENABLED_KEY) !== '1') return;

    var ui = createHost();
    if (act === '1') showToast(ui, 'AI 助读已在本设备开启：长按或选中正文文字试试。', 4200);
    var ctx = getArticleContext();
    if (!ctx) return;

    setup(ctx, ui);
  }

  function setup(ctx, ui) {
    var sheetOpen = false;
    var busy = false;
    var pending = null;
    var pillTimer = 0;
    var lastFocus = null;
    var prevOverflow = '';
    var session = null;
    var currentController = null;
    var testController = null;
    var mobileQuery = window.matchMedia('(max-width: 640px)');
    function isMobile() { return mobileQuery.matches; }

    function setBusy(b) {
      busy = !!b;
      ui.sendBtn.disabled = busy;
      ui.settingsBtn.disabled = busy;
      ui.chipBtns.forEach(function (b) { b.disabled = busy; });
    }

    function setSettingStatus(text, kind) {
      ui.settingsStatus.textContent = text || '';
      ui.settingsStatus.className = 'status' + (kind ? ' ' + kind : '');
    }

    function showSettings(initial) {
      ui.chatView.hidden = true;
      ui.settingsView.hidden = false;
      ui.settingsBtn.hidden = true;
      var cfg = readConfig();
      ui.cfgBase.value = cfg.baseUrl;
      ui.cfgKey.value = cfg.apiKey;
      ui.cfgModel.value = cfg.model;
      setSettingStatus('', '');
      ui.backBtn.hidden = !!initial;
      if (!isMobile()) {
        setTimeout(function () { if (sheetOpen && !ui.settingsView.hidden) ui.cfgKey.focus(); }, 0);
      }
    }

    function showChat() {
      ui.settingsView.hidden = true;
      ui.chatView.hidden = false;
      ui.settingsBtn.hidden = false;
      ui.settingsBtn.disabled = busy;
      if (!isMobile()) {
        setTimeout(function () { if (sheetOpen && !ui.chatView.hidden) ui.input.focus(); }, 0);
      }
    }

    function hidePill() { ui.pill.hidden = true; }

    function currentSelectionInfo() {
      if (sheetOpen) return null;
      var sel;
      try { sel = window.getSelection(); } catch (e) { return null; }
      if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
      var text = cleanSelectionText(sel.toString(), MAX_SELECTION);
      if (!text) return null;
      var range = sel.getRangeAt(0);
      var node = range.commonAncestorContainer;
      if (node && node.nodeType === 3) node = node.parentNode;
      if (!node || !node.closest || !ctx.root.contains(node)) return null;
      if (node.closest('input, textarea, select, button, .feedback, .pager, .issue-links')) return null;
      var r = range.getBoundingClientRect();
      return {
        text: text,
        rect: { left: r.left, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
      };
    }

    function showPill(info) {
      var pill = ui.pill;
      pill.hidden = false;
      if (isMobile()) {
        pill.dataset.mode = 'mobile';
        pill.style.left = '';
        pill.style.top = '';
        return;
      }
      pill.dataset.mode = 'desktop';
      var w = pill.offsetWidth || 92;
      var h = pill.offsetHeight || 40;
      var r = info.rect || { left: 0, top: 0, bottom: 0, width: 0 };
      var left = r.left + r.width / 2 - w / 2;
      var top = r.bottom + 8;
      left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
      if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 8);
      pill.style.left = Math.round(left) + 'px';
      pill.style.top = Math.round(top) + 'px';
    }

    function settleSelection(delay) {
      if (sheetOpen) return;
      if (pillTimer) { clearTimeout(pillTimer); pillTimer = 0; }
      hidePill();
      pillTimer = setTimeout(function () {
        pillTimer = 0;
        if (sheetOpen) return;
        var info = currentSelectionInfo();
        if (!info) { pending = null; hidePill(); return; }
        pending = info;
        showPill(info);
      }, typeof delay === 'number' ? delay : 400);
    }

    function abortCurrent() {
      if (currentController) {
        try { currentController.abort(); } catch (e) { /* ignore */ }
        currentController = null;
      }
    }

    function openSheet(info) {
      if (sheetOpen || !info) return;
      sheetOpen = true;
      hidePill();
      pending = info;
      session = { selection: info.text, title: ctx.title, date: ctx.date, history: [] };
      lastFocus = document.activeElement;
      prevOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      ui.body.innerHTML = '';
      ui.input.value = '';
      ui.input.placeholder = '你想问什么？例如：这和 XX 有什么区别？';
      ui.selText.textContent = info.text;
      setBusy(false);
      ui.backdrop.hidden = false;
      ui.sheet.hidden = false;
      var cfg = readConfig();
      if (!cfg.apiKey) showSettings(true);
      else showChat();
    }

    function closeSheet() {
      if (!sheetOpen) return;
      sheetOpen = false;
      if (pillTimer) { clearTimeout(pillTimer); pillTimer = 0; }
      abortCurrent();
      if (testController) {
        try { testController.abort(); } catch (e) { /* ignore */ }
        testController = null;
      }
      ui.backdrop.hidden = true;
      ui.sheet.hidden = true;
      ui.body.innerHTML = '';
      document.body.style.overflow = prevOverflow || '';
      session = null;
      pending = null;
      if (!isMobile() && lastFocus && lastFocus.focus && document.contains(lastFocus)) {
        try { lastFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
      }
      lastFocus = null;
    }

    async function requestAnswer(cfg, messages, onDelta, signal) {
      var endpoint = chatEndpoint(cfg.baseUrl);
      var res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + cfg.apiKey
        },
        body: JSON.stringify({ model: cfg.model, messages: messages, stream: true, temperature: 0.3 }),
        signal: signal
      });
      if (!res.ok) {
        var errBody = '';
        try { errBody = await res.text(); } catch (e) { /* ignore */ }
        throw new Error(apiErrorText(res.status, errBody));
      }
      var ctype = String(res.headers.get('content-type') || '').toLowerCase();
      if (!res.body || typeof res.body.getReader !== 'function') {
        var textOnly = await res.text();
        var contentOnly = extractMessageContent(textOnly) || collectSseText(textOnly);
        if (!contentOnly) throw new Error('AI 返回了空内容，请重试。');
        onDelta(contentOnly);
        return contentOnly;
      }
      if (ctype.indexOf('text/event-stream') === -1 && ctype.indexOf('json') >= 0) {
        var jsonText = await res.text();
        var contentJson = extractMessageContent(jsonText);
        if (!contentJson) throw new Error('AI 返回了空内容，请重试。');
        onDelta(contentJson);
        return contentJson;
      }
      var raw = '';
      var answer = '';
      var decoder = new TextDecoder();
      var sse = createSseDecoder(function (delta) { answer += delta; onDelta(delta); });
      var reader = res.body.getReader();
      while (true) {
        var chunk = await reader.read();
        if (chunk.done) break;
        var piece = typeof chunk.value === 'string' ? chunk.value : decoder.decode(chunk.value, { stream: true });
        raw += piece;
        sse.push(piece);
        if (sse.isDone()) {
          try { await reader.cancel(); } catch (e) { /* ignore */ }
          break;
        }
      }
      var tail = '';
      try { tail = decoder.decode(); } catch (e) { tail = ''; }
      if (tail) { raw += tail; sse.push(tail); }
      sse.flush();
      if (!answer) {
        var contentTail = extractMessageContent(raw) || collectSseText(raw);
        if (contentTail) { answer = contentTail; onDelta(contentTail); }
      }
      if (!answer) {
        var sseErr = sse.getError();
        if (sseErr) throw new Error('AI 返回错误：' + sseErr);
        throw new Error('AI 返回了空内容，请重试。');
      }
      return answer;
    }

    async function ask(question, cfg) {
      if (busy || !sheetOpen || !session) return;
      var mySession = session;
      var turn = document.createElement('div');
      turn.className = 'turn';
      var qEl = document.createElement('p');
      qEl.className = 'turn-q';
      qEl.textContent = question;
      var aEl = document.createElement('div');
      aEl.className = 'turn-a streaming';
      turn.appendChild(qEl);
      turn.appendChild(aEl);
      ui.body.appendChild(turn);
      ui.body.scrollTop = ui.body.scrollHeight;

      var historyPart = mySession.history.slice(-8);
      var userContent = historyPart.length === 0
        ? buildFirstUserPrompt({ title: mySession.title, date: mySession.date, selection: mySession.selection, question: question })
        : '【我的追问】\n' + question;
      var messages = [{ role: 'system', content: SYSTEM_PROMPT }].concat(historyPart, [{ role: 'user', content: userContent }]);

      setBusy(true);
      var controller = new AbortController();
      currentController = controller;
      var timedOut = false;
      var timer = setTimeout(function () {
        timedOut = true;
        try { controller.abort(); } catch (e) { /* ignore */ }
      }, REQUEST_TIMEOUT_MS);
      var answer = '';
      try {
        var finalAnswer = await requestAnswer(cfg, messages, function (delta) {
          if (session !== mySession || !sheetOpen) return;
          var stick = ui.body.scrollHeight - ui.body.scrollTop - ui.body.clientHeight < 120;
          answer += delta;
          aEl.textContent = answer;
          if (stick) ui.body.scrollTop = ui.body.scrollHeight;
        }, controller.signal);
        if (session !== mySession || !sheetOpen) return;
        answer = finalAnswer;
        aEl.textContent = answer;
        aEl.classList.remove('streaming');
        mySession.history.push({ role: 'user', content: userContent }, { role: 'assistant', content: answer });
        if (mySession.history.length > 8) mySession.history = mySession.history.slice(-8);
        ui.input.placeholder = '继续追问…';
        if (ui.body.scrollHeight - ui.body.scrollTop - ui.body.clientHeight < 160) ui.body.scrollTop = ui.body.scrollHeight;
      } catch (err) {
        if (session !== mySession || !sheetOpen) return;
        aEl.classList.remove('streaming');
        var msg;
        if (timedOut) msg = '请求超时（90 秒），请检查网络后重试。';
        else if (err && err.name === 'AbortError') return;
        else if (err instanceof TypeError) msg = '网络请求失败：可能断网，或该 API 不允许浏览器跨域（CORS）。';
        else msg = err && err.message ? err.message : String(err);
        aEl.textContent = answer ? (answer + '\n\n（回答中断：' + msg + '）') : msg;
        aEl.classList.add('error');
        var retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'retry-btn';
        retry.textContent = '重试';
        retry.addEventListener('click', function () {
          if (busy || session !== mySession) return;
          turn.remove();
          ask(question, readConfig());
        });
        turn.appendChild(retry);
        ui.body.scrollTop = ui.body.scrollHeight;
      } finally {
        clearTimeout(timer);
        if (currentController === controller) currentController = null;
        if (session === mySession && sheetOpen) setBusy(false);
      }
    }

    function submitQuestion(raw, fromChip) {
      if (busy || !sheetOpen) return;
      var q = String(raw == null ? '' : raw).trim();
      if (!q) {
        if (!fromChip) ui.input.focus();
        return;
      }
      var cfg = readConfig();
      if (!cfg.apiKey || !validateConfig(cfg).ok) {
        showSettings(true);
        return;
      }
      if (!fromChip) ui.input.value = '';
      ask(q, cfg);
    }

    function pressPill() {
      if (sheetOpen) return;
      var info = null;
      try { info = currentSelectionInfo(); } catch (e) { info = null; }
      if (!info) info = pending;
      if (info) openSheet(info);
    }

    // 选词 → 松手 400ms 后出按钮；手机固定底部，电脑贴近选区
    document.addEventListener('selectionchange', function () { settleSelection(400); });
    document.addEventListener('touchend', function () { settleSelection(320); }, { passive: true });
    document.addEventListener('mouseup', function (e) {
      var t = e.target;
      if (t === ui.host || (t && t.closest && t.closest('daily-ai-explain'))) return;
      settleSelection(160);
    });
    window.addEventListener('scroll', function () { if (!sheetOpen) hidePill(); }, { passive: true });
    window.addEventListener('resize', function () { if (!sheetOpen) hidePill(); });

    ui.pill.addEventListener('pointerdown', function (e) { e.preventDefault(); pressPill(); });
    ui.pill.addEventListener('click', function (e) { e.preventDefault(); pressPill(); });
    ui.pill.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pressPill(); }
    });
    ui.backdrop.addEventListener('click', closeSheet);
    ui.closeBtn.addEventListener('click', closeSheet);
    document.addEventListener('keydown', function (e) {
      if (sheetOpen && e.key === 'Escape') { e.preventDefault(); closeSheet(); }
    });

    ui.settingsBtn.addEventListener('click', function () { if (!busy) showSettings(false); });
    ui.backBtn.addEventListener('click', showChat);

    ui.settingsForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var v = validateConfig({ baseUrl: ui.cfgBase.value, apiKey: ui.cfgKey.value, model: ui.cfgModel.value });
      if (!v.ok) { setSettingStatus(v.errors.join('；'), 'err'); return; }
      if (!writeConfig(v.value)) { setSettingStatus('浏览器禁止写入本地存储，无法保存。', 'err'); return; }
      setSettingStatus('', '');
      showToast(ui, '设置已保存。', 2000);
      showChat();
    });

    ui.testBtn.addEventListener('click', async function () {
      var v = validateConfig({ baseUrl: ui.cfgBase.value, apiKey: ui.cfgKey.value, model: ui.cfgModel.value });
      if (!v.ok) { setSettingStatus(v.errors.join('；'), 'err'); return; }
      if (testController) { try { testController.abort(); } catch (e) { /* ignore */ } }
      var ctrl = new AbortController();
      testController = ctrl;
      var timedOut = false;
      var timer = setTimeout(function () {
        timedOut = true;
        try { ctrl.abort(); } catch (e) { /* ignore */ }
      }, TEST_TIMEOUT_MS);
      ui.testBtn.disabled = true;
      ui.testBtn.textContent = '测试中…';
      setSettingStatus('正在测试连接…', '');
      try {
        var res = await fetch(chatEndpoint(v.value.baseUrl), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + v.value.apiKey },
          body: JSON.stringify({ model: v.value.model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, stream: false }),
          signal: ctrl.signal
        });
        var bodyText = '';
        try { bodyText = await res.text(); } catch (e) { /* ignore */ }
        if (!res.ok) throw new Error(apiErrorText(res.status, bodyText));
        if (sheetOpen) setSettingStatus('连接正常，可以保存并开始提问。', 'ok');
      } catch (err) {
        if (!sheetOpen) return;
        var msg;
        if (timedOut) msg = '连接超时（20 秒），请检查网络或 API 地址。';
        else if (err && err.name === 'AbortError') msg = '测试已取消。';
        else if (err instanceof TypeError) msg = '网络请求失败：断网，或该 API 不允许浏览器跨域（CORS）。';
        else msg = '连接失败：' + (err && err.message ? err.message : String(err));
        setSettingStatus(msg, 'err');
      } finally {
        clearTimeout(timer);
        if (testController === ctrl) testController = null;
        ui.testBtn.disabled = false;
        ui.testBtn.textContent = '测试连接';
      }
    });

    ui.askForm.addEventListener('submit', function (e) {
      e.preventDefault();
      submitQuestion(ui.input.value, false);
    });
    ui.input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !isMobile()) {
        e.preventDefault();
        submitQuestion(ui.input.value, false);
      }
    });
    ui.chipBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (busy) return;
        var item = QUICK_ASKS[Number(btn.dataset.idx)];
        if (item) submitQuestion(item.q, true);
      });
    });
  }

  return {
    boot: boot,
    normalizeBaseUrl: normalizeBaseUrl,
    chatEndpoint: chatEndpoint,
    cleanSelectionText: cleanSelectionText,
    buildFirstUserPrompt: buildFirstUserPrompt,
    extractMessageContent: extractMessageContent,
    createSseDecoder: createSseDecoder,
    collectSseText: collectSseText,
    normalizeConfig: normalizeConfig,
    validateConfig: validateConfig,
    apiErrorText: apiErrorText,
    SYSTEM_PROMPT: SYSTEM_PROMPT,
    QUICK_ASKS: QUICK_ASKS
  };
});

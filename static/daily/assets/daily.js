// 低空经济日报：图片点击放大灯箱。纯静态；无 JS 时点击直接打开原图。
(function () {
  var links = document.querySelectorAll('a.fig-zoom');
  if (!links.length) return;
  var box = document.createElement('div');
  box.className = 'lightbox';
  box.hidden = true;
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', '图片预览');
  box.innerHTML = '<button type="button" class="lightbox-close" aria-label="关闭预览">×</button>'
    + '<div class="lightbox-inner"><img alt=""><p class="lightbox-cap"></p>'
    + '<p class="lightbox-actions"><a class="lightbox-download" download>下载图片</a></p></div>';
  document.body.appendChild(box);
  var imgEl = box.querySelector('img');
  var capEl = box.querySelector('.lightbox-cap');
  var dlEl = box.querySelector('.lightbox-download');
  var closeBtn = box.querySelector('.lightbox-close');
  var lastFocus = null;

  function open(href, caption) {
    lastFocus = document.activeElement;
    imgEl.src = href;
    imgEl.alt = caption || '';
    capEl.textContent = caption || '';
    dlEl.href = href;
    dlEl.setAttribute('download', href.split('?')[0].split('/').pop());
    box.hidden = false;
    document.body.classList.add('lightbox-open');
    closeBtn.focus();
  }
  function close() {
    box.hidden = true;
    imgEl.removeAttribute('src');
    document.body.classList.remove('lightbox-open');
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  for (var i = 0; i < links.length; i++) {
    links[i].addEventListener('click', function (e) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      open(this.getAttribute('href'), this.getAttribute('data-caption') || '');
    });
  }
  closeBtn.addEventListener('click', close);
  box.addEventListener('click', function (e) { if (e.target === box) close(); });
  document.addEventListener('keydown', function (e) {
    if (box.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); }
  });
})();

// 低空经济日报：反馈框（预填 GitHub Issue + 复制兜底）。纯静态，无后端、无 token。
(function () {
  var form = document.getElementById('feedback-form');
  if (!form) return;
  var statusEl = document.getElementById('feedback-status');

  function field(name) {
    // 不用 form.elements[name]：item 等名字与 HTMLFormControlsCollection 的内置方法重名
    return form.querySelector('[name="' + name + '"]');
  }
  function value(name) {
    var el = field(name);
    return el ? String(el.value || '').trim() : '';
  }
  function setStatus(msg) {
    if (statusEl) statusEl.textContent = msg;
  }
  function build() {
    var date = form.getAttribute('data-date') || '';
    var repo = form.getAttribute('data-repo') || '';
    var prefix = form.getAttribute('data-prefix') || '[低空日报反馈]';
    var page = form.getAttribute('data-page') || window.location.href;
    var block = value('block') || '其他';
    var item = value('item');
    var type = value('type');
    var detail = value('detail');
    var title = prefix + ' ' + date + ' · ' + block + ' · ' + (item || '整体');
    var body = [
      '页面：' + page,
      '板块：' + block,
      '条目：' + (item || '未指定'),
      '类型：' + type,
      '说明：',
      detail,
      '佐证：',
      '',
      '提交时间：' + new Date().toISOString()
    ].join('\n');
    var url = 'https://github.com/' + repo + '/issues/new?title=' + encodeURIComponent(title) + '&body=' + encodeURIComponent(body);
    return { title: title, text: title + '\n\n' + body, url: url };
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (!value('detail')) {
      setStatus('请先填写“哪里不对 / 应该是什么 / 佐证链接”。');
      return;
    }
    var b = build();
    window.open(b.url, '_blank', 'noopener');
    setStatus('已在新标签打开 GitHub 新建议题页：请登录 GitHub 并手动点提交（本站没有替你提交）。');
  });

  var copyBtn = document.getElementById('copy-feedback');
  if (copyBtn) {
    copyBtn.addEventListener('click', function () {
      if (!value('detail')) {
        setStatus('请先填写反馈内容，再复制。');
        return;
      }
      var b = build();
      function fallback() {
        var ta = document.createElement('textarea');
        ta.value = b.text;
        ta.setAttribute('readonly', 'readonly');
        ta.style.position = 'absolute';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        var ok = false;
        try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
        document.body.removeChild(ta);
        setStatus(ok ? '已复制反馈内容。可粘贴到 MCode 对话或 GitHub Issue。' : '复制失败：请手动选中反馈内容复制。');
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(b.text).then(function () {
          setStatus('已复制反馈内容。可粘贴到 MCode 对话或 GitHub Issue。');
        }, fallback);
      } else {
        fallback();
      }
    });
  }

  var links = document.querySelectorAll('.fb-link');
  for (var i = 0; i < links.length; i++) {
    links[i].addEventListener('click', function () {
      var block = this.getAttribute('data-block') || '';
      var item = this.getAttribute('data-item') || '';
      var blockEl = field('block');
      var itemEl = field('item');
      var blockIdEl = field('blockId');
      var detailEl = field('detail');
      if (blockEl) blockEl.value = block;
      if (itemEl) itemEl.value = item;
      if (blockIdEl) blockIdEl.value = item;
      var box = document.getElementById('feedback');
      if (box && box.scrollIntoView) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (detailEl) detailEl.focus();
    });
  }
})();

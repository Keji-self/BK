// 单风格站点：主题 coder.js 会优先读 localStorage 里的旧明暗偏好，这里强制回暗色
(function () {
  try { localStorage.removeItem('colorscheme'); } catch (e) {}
  var b = document.body;
  if (b) { b.classList.remove('colorscheme-light'); b.classList.add('colorscheme-dark'); }
  document.documentElement.style.colorScheme = 'dark';
})();
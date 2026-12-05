// 单风格站点：主题 coder.js 会优先读 localStorage 里的旧明暗偏好，这里强制回浅色（白底）
(function () {
  try { localStorage.removeItem('colorscheme'); } catch (e) {}
  var b = document.body;
  if (b) { b.classList.remove('colorscheme-dark'); b.classList.add('colorscheme-light'); }
  document.documentElement.style.colorScheme = 'light';
})();
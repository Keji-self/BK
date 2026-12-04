// 单风格站点：主题 coder.js 会优先读 localStorage 里的旧明暗偏好，这里强制回暗色
(function () {
  try { localStorage.removeItem('colorscheme'); } catch (e) {}
  var b = document.body;
  if (b) { b.classList.remove('colorscheme-light'); b.classList.add('colorscheme-dark'); }
  document.documentElement.style.colorScheme = 'dark';
})();
(function () {
  var items = document.querySelectorAll('[data-reveal]');
  if (!items.length) return;
  if (!('IntersectionObserver' in window)) {
    for (var i = 0; i < items.length; i++) items[i].classList.add('is-visible');
    return;
  }
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      if (entry.isIntersecting) {
        entry.target.classList.add('is-visible');
        io.unobserve(entry.target);
      }
    });
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
  for (var i = 0; i < items.length; i++) {
    items[i].style.transitionDelay = (Math.min(i, 6) * 60) + 'ms';
    io.observe(items[i]);
  }
})();
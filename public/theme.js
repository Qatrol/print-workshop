(function () {
  try {
    var t = localStorage.getItem('pw-theme');
    if (!t) t = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    document.documentElement.dataset.theme = t;
  } catch (e) { /* тема не критична */ }
})();

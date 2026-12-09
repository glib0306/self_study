/* Reader page script: renders math with the bundled KaTeX (no network). */
(function () {
  function renderMath() {
    if (!window.katex) return;
    var nodes = document.querySelectorAll('[data-latex]');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      try {
        window.katex.render(el.getAttribute('data-latex'), el, {
          displayMode: el.className.indexOf('math-block') >= 0,
          throwOnError: false,
          trust: false,
          strict: 'ignore',
          maxSize: 50,
          maxExpand: 500
        });
      } catch (e) {
        el.className += ' math-error';
      }
    }
  }
  renderMath();
})();

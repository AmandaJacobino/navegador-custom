document.getElementById('show-all').addEventListener('click', () => window.downloadsAPI.showAll());

// A view não cresce sozinha: avisa o processo principal quando o conteúdo muda.
new ResizeObserver(() => window.downloadsAPI.resize(document.body.offsetHeight)).observe(document.body);

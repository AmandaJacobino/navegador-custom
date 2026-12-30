// Painel de configurações. Por enquanto: os atalhos para outros painéis.
document.querySelectorAll('.link-row').forEach((row) => {
  row.addEventListener('click', () => window.settingsAPI.openPanel(row.dataset.panel));
});

// Painel de configurações. Por enquanto: o tema e os atalhos para outros painéis.
const themeRadios = Array.from(document.querySelectorAll('input[name="theme"]'));
const systemNow = document.getElementById('system-now');

const SYSTEM_LABELS = { dark: 'escuro', light: 'claro' };

// A opção "Sistema" mostra o que o sistema pede agora, mesmo com o tema fixado
// em outro: assim dá para saber o que acontece ao voltar pra ela.
function renderTheme(state) {
  themeRadios.forEach((radio) => { radio.checked = radio.value === state.mode; });
  systemNow.textContent = SYSTEM_LABELS[state.system] ?? '';
}

themeRadios.forEach((radio) => {
  radio.addEventListener('change', () => {
    if (!radio.checked) return;
    // Se o processo principal recusar a escolha, volta a mostrar a que vale.
    window.settingsAPI.setThemeMode(radio.value)
      .catch(() => window.settingsAPI.getTheme().then(renderTheme));
  });
});

document.querySelectorAll('.link-row').forEach((row) => {
  row.addEventListener('click', () => window.settingsAPI.openPanel(row.dataset.panel));
});

window.settingsAPI.onThemeUpdate(renderTheme);
window.settingsAPI.getTheme().then(renderTheme);

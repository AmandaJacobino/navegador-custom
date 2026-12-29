const fs = require('fs');
const path = require('path');

// Versão do formato do arquivo. Quando o formato mudar, aumente este número e
// registre em MIGRATIONS a função que leva os dados da versão N para a N+1.
const SCHEMA_VERSION = 1;
const MIGRATIONS = {
  // 1: (data) => ({ ...data, newKey: 'default' }), // leva a versão 1 para a 2
};

function emptyData() {
  return { version: SCHEMA_VERSION, values: {} };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function migrate(data) {
  let current = data;
  while (current.version < SCHEMA_VERSION) {
    const step = MIGRATIONS[current.version];
    if (!step) throw new Error(`No migration from settings version ${current.version}`);
    const next = step(current);
    current = { ...next, version: current.version + 1 };
  }
  return current;
}

// Preferências do usuário num único arquivo JSON. Cada funcionalidade guarda
// as próprias chaves quando precisar; o store não conhece nenhuma delas.
function createSettingsStore(file) {
  let data = load();

  function load() {
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return emptyData();
      throw err;
    }
    try {
      const parsed = JSON.parse(raw);
      if (!isPlainObject(parsed) || !Number.isInteger(parsed.version) || !isPlainObject(parsed.values)) {
        throw new Error('Unexpected settings format');
      }
      // Um arquivo de uma versão mais nova (app antigo aberto sobre dados
      // novos) é tratado como ilegível: não dá pra entendê-lo sem risco.
      if (parsed.version > SCHEMA_VERSION) throw new Error(`Settings version ${parsed.version} is newer than supported`);
      return migrate(parsed);
    } catch (err) {
      // Nunca sobrescreve um arquivo que não conseguiu ler: guarda uma cópia
      // ao lado, pra análise, e começa vazio.
      const aside = `${file}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(file, aside);
        console.error(`Settings file unreadable (${err.message}); moved to ${aside}`);
      } catch (renameErr) {
        console.error('Settings file unreadable and could not be moved aside:', renameErr);
      }
      return emptyData();
    }
  }

  // Grava num arquivo temporário e renomeia: o rename é atômico, então uma
  // queda no meio da escrita nunca deixa um settings.json pela metade.
  function save() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  }

  return {
    get(key, fallback = undefined) {
      return Object.prototype.hasOwnProperty.call(data.values, key) ? structuredClone(data.values[key]) : fallback;
    },
    set(key, value) {
      data.values[key] = structuredClone(value);
      save();
    },
    all() {
      return structuredClone(data.values);
    },
  };
}

module.exports = { createSettingsStore, SCHEMA_VERSION };

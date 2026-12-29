// Regras puras do modelo de favoritos, sem Electron nem disco, para poderem
// ser testadas com `bun test`.
//
// O modelo é plano: uma pasta fica sempre na raiz (parentId null) e guarda só
// favoritos; um favorito fica na raiz ou dentro de uma pasta.

// Converte uma lista do modelo antigo (pastas dentro de pastas, marcação
// speedDial) para o modelo plano. Não altera a lista recebida.
//  - pastas aninhadas e tudo o que há dentro delas são removidos;
//  - o campo speedDial sai de todos os itens;
//  - um favorito cuja pasta não existe mais vai para a raiz.
// Devolve { items, changed, removed }; `changed` é falso quando a lista já
// estava no modelo plano, o que torna a migração segura de repetir.
function migrateToFlatFolders(list) {
  const byId = new Map(list.map((item) => [item.id, item]));
  const isRootFolder = (item) => item?.type === 'folder' && item.parentId == null;

  const items = [];
  let removed = 0;
  let changed = false;
  for (const original of list) {
    const item = { ...original };
    if (item.type === 'folder') {
      if (item.parentId != null) { removed++; continue; }
    } else if (item.parentId != null) {
      const parent = byId.get(item.parentId);
      if (!parent) {
        item.parentId = null;
        changed = true;
      } else if (!isRootFolder(parent)) {
        // A pasta pai está aninhada (ou nem é uma pasta): o favorito vai junto.
        removed++;
        continue;
      }
    }
    if ('speedDial' in item) {
      delete item.speedDial;
      changed = true;
    }
    items.push(item);
  }
  return { items, changed: changed || removed > 0, removed };
}

// Um favorito só pode ir para a raiz ou para uma pasta da raiz; pastas não se
// movem (já estão na raiz e não podem ficar dentro de nada).
function canMoveTo(list, id, parentId) {
  const item = list.find((b) => b.id === id);
  if (!item || item.type !== 'bookmark') return false;
  if (parentId == null) return true;
  return isRootFolderIn(list, parentId);
}

function isRootFolderIn(list, id) {
  const target = list.find((b) => b.id === id);
  return target?.type === 'folder' && target.parentId == null;
}

module.exports = { migrateToFlatFolders, canMoveTo };

export const DESKTOP_RAIL_WIDTH = 64;
export const DESKTOP_INDEX_WIDTH = 280;

export function desktopSection(path) {
  if (path.startsWith('/notas')) return 'notas';
  if (path.startsWith('/gimnasio')) return 'gimnasio';
  if (path.startsWith('/mazos') || path.startsWith('/carpetas') || path === '/biblioteca') return 'biblioteca';
  if (path.startsWith('/crear')) return 'biblioteca';
  if (path.startsWith('/progreso')) return 'progreso';
  if (path.startsWith('/ajustes')) return 'ajustes';
  return 'inicio';
}

export function hasLibraryIndex(path) {
  return desktopSection(path) === 'biblioteca' && !path.endsWith('/estudiar');
}

export function hasNotesIndex(path) {
  return desktopSection(path) === 'notas';
}

export function isStudyRoute(path) {
  return path === '/repaso' || /^\/mazos\/[^/]+\/estudiar$/.test(String(path || ''));
}

export function libraryTree(folders, decks, query = '') {
  const normalize = (text) => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const needle = normalize(query.trim());
  const matches = (item) => normalize(item.name).includes(needle);
  const branch = (parentId, inheritedMatch = false) => folders.filter((folder) => (folder.parent_id ?? null) === parentId).map((folder) => {
    const matched = inheritedMatch || matches(folder);
    const nested = branch(folder.id, matched);
    return {
      ...folder,
      children: decks.filter((deck) => deck.folder_id === folder.id && (!needle || matched || matches(deck))),
      ...(nested.length ? { folders: nested } : {}),
    };
  }).filter((folder) => !needle || inheritedMatch || matches(folder) || folder.children.length || folder.folders?.length);
  const roots = branch(null);
  const folderIds = new Set(folders.map((folder) => folder.id));
  return { folders: roots, loose: decks.filter((deck) => !folderIds.has(deck.folder_id) && (!needle || matches(deck))) };
}

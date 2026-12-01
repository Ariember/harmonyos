// The host returns normalized absolute paths. Only Windows has a level above a drive root.
export function folderQuery(path: string, windows: boolean): string {
  const separator = windows ? '\\' : '/';
  return path.endsWith(separator) ? path : path + separator;
}

export function parentFolder(path: string, windows: boolean): string | undefined {
  if (!path || path === '~') return undefined;
  if (!windows) return path === '/' ? undefined : path.slice(0, path.lastIndexOf('/')) || '/';
  if (/^[a-z]:\\?$/i.test(path)) return '';
  const root = path.match(/^\\\\[^\\]+\\[^\\]+/)?.[0];
  if (root && (path === root || path === root + '\\')) return undefined;
  const parent = path.slice(0, path.lastIndexOf('\\'));
  return /^[a-z]:$/i.test(parent) ? parent + '\\' : parent;
}

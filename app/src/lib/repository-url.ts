import { notePathKey } from './note-document';

/** Build a file link without copying credentials from the Git remote. */
export function repositoryNoteUrl(remote: string, branch: string, folder: string, path: string): string | null {
  const scp = remote.match(/^git@([^/:]+):(.+)$/);
  let url: URL;
  try {
    url = new URL(scp ? `ssh://git@${scp[1]}/${scp[2]}` : remote);
  } catch {
    return null;
  }
  if (!['http:', 'https:', 'ssh:'].includes(url.protocol)) return null;
  const repo = url.pathname.replace(/\/+$/, '').replace(/\.git$/, '');
  if (repo.split('/').filter(Boolean).length < 2) return null;
  const root = folder.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!notePathKey(path).startsWith(notePathKey(root) + '/')) return null;
  const relative = path.replace(/\\/g, '/').slice(root.length + 1);
  const encodePath = (value: string) => value.split('/').map(encodeURIComponent).join('/');
  const blob = /gitlab/i.test(url.hostname) ? '/-/blob/' : '/blob/';
  const origin = url.protocol === 'ssh:' ? `https://${url.hostname}` : url.origin;
  return `${origin}${repo}${blob}${encodePath(branch)}/${encodePath(relative)}`;
}

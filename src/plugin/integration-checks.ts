export function hasControlChar(s:string) {
  for(const c of s) if(c.charCodeAt(0)<32) return true;
  return false;
}

// A bare -- is consumed by PowerShell when an npm-installed CLI resolves to
// its .ps1 shim. Pass it as a literal so -y belongs to npx, including on PS 5.1.
export function registrationPrefix(win: boolean, codex: boolean) {
  const client = codex ? 'codex mcp add handnote' : 'claude mcp add --transport stdio --scope user handnote';
  return client + (win ? " '--' " : " -- ");
}

// Desktop only. Never run the command preview or inspect a client's private config.
type Stat = { isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean; size: number; mtimeMs: number; nlink: number };
export interface ProbeFS {
  stat(path: string): Promise<Stat>;
  lstat(path: string): Promise<Stat>;
  access(path: string, mode: number): Promise<void>;
  realpath(path: string): Promise<string>;
}
type Env = Record<string, string | undefined>;

export function desktopSystem(platform: {isWin:boolean; isMacOS:boolean; isLinux:boolean}) {
  if (platform.isWin) return 'Windows';
  if (platform.isMacOS) return 'macOS';
  if (platform.isLinux) return 'Linux';
  return undefined;
}
type System = NonNullable<ReturnType<typeof desktopSystem>>;

export async function inspectEnvironment(fs: ProbeFS, env: Env, system: System, vault: string) {
  const win = system === 'Windows';
  const path = (env.PATH ?? env.Path ?? '').split(win ? ';' : ':')
    .map(s => s.replace(/^"|"$/g, '').replace(/[\\/]$/, ''))
    .filter(p => win ? /^[A-Za-z]:[\\/]/.test(p) : p.startsWith('/'));
  const extra = system === 'macOS' ? ['/opt/homebrew/bin','/usr/local/bin'] :
    system === 'Linux' ? ['/usr/local/bin','/usr/bin','/snap/bin'] : [];
  const dirs = [...new Set([...path,...extra])];
  async function executable(files: string[]) {
    for (const file of files) {
      try {
        if (!(await fs.stat(file)).isFile()) continue;
        await fs.access(file, win ? 0 : 1);
        return file;
      } catch { /* Try the next location. */ }
    }
    return '';
  }
  const binary = (name: string) => executable(dirs.map(p => p + '/' + name));
  const chrome = win ? [env.PROGRAMFILES, env['ProgramFiles'], env['ProgramFiles(x86)'], env.LOCALAPPDATA]
    .filter(Boolean).map(p => p + '/Google/Chrome/Application/chrome.exe') :
    system === 'macOS' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      ...(env.HOME ? [env.HOME + '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'] : [])] :
      ['/opt/google/chrome/chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'];
  const [node, npm, npx, browser] = await Promise.all([
    binary(win ? 'node.exe' : 'node'), binary(win ? 'npm.cmd' : 'npm'), binary(win ? 'npx.cmd' : 'npx'),
    executable(env.HANDNOTE_CHROMIUM ? [env.HANDNOTE_CHROMIUM] : chrome),
  ]);
  let readable = false;
  try {
    await fs.access(vault, win ? 4 : 5);
    readable = (await fs.stat(vault)).isDirectory();
  } catch { /* Report a missing or inaccessible directory. */ }
  return { readable, node, npm, npx, browser };
}

// A package beside npm.cmd can differ from the CLI selected by its launcher.
// Accept only the two output lines from npm --version and the read-only --check.
export function runtimeReport(input: string, version: string) {
  const lines = input.trim().split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (lines.length !== 2 || !/^\d+\.\d+\.\d+$/.test(lines[0])) return;
  try {
    const r = JSON.parse(lines[1]) as Record<string,unknown>;
    if (!r || r.version !== version || r.access !== 'read' || r.vault !== 'accessible' || r.canvas !== true ||
      typeof r.node !== 'string' || !/^v\d+\.\d+\.\d+$/.test(r.node) ||
      typeof r.chromium !== 'string' || !/^\d+(\.\d+){1,3}$/.test(r.chromium)) return;
    const [major,minor] = r.node.slice(1).split('.').map(Number);
    return { node:r.node, npm:lines[0], browser:r.chromium,
      valid:(major > 22 || major === 22 && minor >= 13) && parseInt(lines[0],10) >= 10 };
  } catch { return; }
}

// Match one list_notes result without indexing the vault, opening a note, or creating a probe file.
// The response comes from an external client. Never use it as a command or an absolute path.
export async function verifyListing(fs: ProbeFS, root: string, token: string, reply: string) {
  const line = reply.trim().replace(/^`([^`\r\n]*)`$/, '$1');
  if (line === token + ' EMPTY') return 'empty';
  if (!line.startsWith(token + ' ')) return 'invalid';
  const match = /^(\d{1,16}) +(\d{1,16}) +(.+\.handnote)$/i.exec(line.slice(token.length + 1));
  if (!match || match[3].length > 1024) return 'invalid';
  const parts = match[3].split('/');
  if (parts.length > 64 || parts.some(p => !p || p.startsWith('.') || hasControlChar(p) || /[\\:*?"<>|]|[. ]$/.test(p) ||
    /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p))) return 'invalid';
  try {
    let path = await fs.realpath(root);
    const base = path.replace(/[\\/]$/, '');
    for (const [i, part] of parts.entries()) {
      path = path.replace(/[\\/]$/, '') + '/' + part;
      const stat = await fs.lstat(path);
      if (stat.isSymbolicLink()) return 'mismatch';
      if (i < parts.length - 1) {
        if (!stat.isDirectory()) return 'mismatch';
      } else {
        if (!stat.isFile() || stat.nlink !== 1 || stat.size !== Number(match[2]) ||
          Math.trunc(stat.mtimeMs) !== Number(match[1])) return 'mismatch';
        const real = await fs.realpath(path);
        if (real.startsWith(base + '/') || real.startsWith(base + '\\')) return 'matched';
      }
    }
  } catch { /* Wrong vault, incomplete sync or no access. */ }
  return 'mismatch';
}

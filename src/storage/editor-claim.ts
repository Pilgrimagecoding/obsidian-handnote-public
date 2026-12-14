import type { Receive } from './local-append';
import { Platform, type DataAdapter } from 'obsidian';

declare function require(name:'fs'):import('./editor-inbox').DesktopFS;
declare function require(name:'os'):{hostname():string};

// Pair with tools/headless/safety.ts. An editor announces itself before
// checking for a writer. The writer announces itself before checking editors.
// One unique zero-byte marker per view, never a persistent lock on mobile.
export interface LiveAccess {
  enabled: boolean;
  listeners: Set<() => void>;
}

export async function openEditor(adapter: DataAdapter, path: string, receive:Receive, access?:LiveAccess): Promise<() => Promise<void>> {
  const noop = async () => {};
  const native = adapter as DataAdapter & { getFullPath?(p: string): string; getBasePath?():string };
  if (!Platform.isDesktopApp || !native.getFullPath || typeof require !== 'function') return noop;
  const desktop = require('fs'), fs = desktop.promises;
  const full = native.getFullPath(path);
  const split = Math.max(full.lastIndexOf('/'), full.lastIndexOf('\\')) + 1;
  const dir = full.slice(0, split), base = full.slice(split);
  const proc = (window as typeof window & {
    process?: { pid: number; env: Record<string, string>; kill(pid: number, signal: number): void }
  }).process;
  const host:string=require('os').hostname();
  const sha = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(Platform.isWin ? host.toUpperCase() : host));
  const machine = Array.from(new Uint8Array(sha, 0, 8), b => b.toString(16).padStart(2, '0')).join('');
  const prefix = '.' + base + '.hn-';
  const session=crypto.randomUUID();
  const marker = dir + prefix + machine + '-' + (proc?.pid || 0) + '-' + session + '.open';
  try {
    await fs.writeFile(marker, '', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    // An absent folder for a new annotation or a read-only volume cannot
    // host a cooperating writer either. Disk comparisons still apply.
    if (['ENOENT','EROFS','EACCES','EPERM'].includes((error as {code:string}).code)) return noop;
    throw error;
  }
  const release = async () => { await fs.unlink(marker).catch(noop); };
  try {
    for (const name of await fs.readdir(dir)) {
      if (!name.toLowerCase().startsWith(prefix.toLowerCase())) continue;
      const m = /^([a-f0-9]{16})-(\d+)-[a-f0-9-]{36}\.lock$/.exec(name.slice(prefix.length));
      if (!m) continue;
      if (m[1] === machine && proc?.kill) {
        // Signal zero tests PID existence only. It never sends a signal.
        try { proc.kill(Number(m[2]), 0); }
        catch (e) { if ((e as {code:string}).code === 'ESRCH') continue; }
      }
      throw new Error('HandNote MCP is saving. Reopen after sync.');
    }
    const vault = native.getBasePath?.();
    // Retain the open marker even when live editing is off. A writer must
    // never fall back to replacing a file that the editor still owns.
    if (!proc || !vault || !access) return release;
    let closed = false;
    let stop: (() => Promise<void>) | undefined;
    let pending = Promise.resolve();
    const refresh = () => {
      pending = pending.then(async () => {
        await stop?.();
        stop = undefined;
        if (closed || !access.enabled) return;
        const {editorInbox} = await import('./editor-inbox');
        if (closed || !access.enabled) return;
        stop = await editorInbox(desktop,proc,vault,dir,prefix,machine,session,receive);
      }).catch(noop);
    };
    access.listeners.add(refresh);
    if (access.enabled) refresh();
    await pending;
    return async () => {
      closed = true;
      access.listeners.delete(refresh);
      try { await pending; await stop?.(); } finally { await release(); }
    };
  } catch (error) { await release(); throw error; }
}

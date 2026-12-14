// Desktop only, called from the Test connection click handler. No shell,
// package installation, client-configured command execution or shared reports.
import { inspectEnvironment, desktopSystem, hasControlChar, type ProbeFS } from './integration-checks';

export const mcpVersion = '0.3.0';
// npm 10/11: first 16 hex characters of SHA-512("handnote-mcp@0.3.0").
// Pin the extracted server.js bytes as well as the version it advertises.
const cacheKey = 'bb948e3618abb2c4';
const digest = '529b2f67605b8d02c3333b7595e3e2bdf903d223970b0e478e3b4482fe261903';
// Narrow desktop types keep Node globals out of the mobile TypeScript project.
export type CheckFS = ProbeFS & {readFile(path:string):Promise<Uint8Array>};
type Stream = {on(event:'error', cb:()=>void):void};
type Child = Stream & {
  stdin: Stream & {write(text:string):void; end():void};
  stdout: Stream & {setEncoding(encoding:'utf8'):{on(event:'data', cb:(chunk:string)=>void):void}};
  stderr: {resume():void};
  exitCode:number|null;
  signalCode:string|null;
  on(event:'close', cb:(code:number|null)=>void):void;
  kill(signal:'SIGKILL'):void;
};
export type Spawn = (exe:string,args:string[],options:{cwd:string;env:Env;windowsHide:true;shell:false})=>Child;
type Env = Record<string,string|undefined>;
type System = NonNullable<ReturnType<typeof desktopSystem>>;
type Result = 'read'|'write'|'edit'|'ok'|'config'|'client'|'node'|'missing'|'unsafe'|'start'|'handshake'|'tools'|'list'|'timeout'|'cancelled'|'denied'|'limit'|'offline'|'folder';
const required = ['list_notes','get_note_info','get_objects','get_page_overview','render_page','render_region'];

type Reply = {
  jsonrpc?:unknown; id?:unknown; error?:unknown;
  result?:{serverInfo?:{name?:unknown; version?:unknown}; tools?:{name?:unknown}[];
           isError?:unknown; content?:{type?:unknown; text?:unknown}[]};
};
function listStatus(r:Reply['result']): Result {
  const content = r?.content?.[0];
  if (content?.type !== 'text' || typeof content.text !== 'string') return 'list';
  if (r?.isError) {
    if (content.text.startsWith('Request cancelled')) return 'cancelled';
    if (content.text.startsWith('Execution timed out')) return 'timeout';
    if (content.text.startsWith('Access denied')) return 'denied';
    if (content.text.startsWith('File offline or unavailable')) return 'offline';
    if (content.text.startsWith('Directory too large')) return 'limit';
    return 'list';
  }
  const data = JSON.parse(content.text) as {total?:unknown;notes?:unknown};
  return data?.total === 0 && Array.isArray(data.notes) && data.notes.length === 0 ? 'ok' : 'list';
}

// No write flags, even when the user has granted editing to their client.
// Only successful completion of all three responses counts as a connection.
function handshake(child:Child, signal:AbortSignal) {
  return new Promise<Result>(resolve => {
    let state:Result = 'handshake', buffer = '', bytes = 0, expected = 1;
    let done = false;
    const stop = (result:Result) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      signal.removeEventListener('abort',abort);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      resolve(result);
    };
    const abort = () => stop('cancelled');
    const timer = window.setTimeout(()=>stop('timeout'),30000);
    signal.addEventListener('abort',abort,{once:true});
    child.on('error',()=>stop('start'));
    child.stdin.on('error',()=>stop('start'));
    child.stdout.on('error',()=>stop('start'));
    child.stderr.resume();
    child.on('close',code=>stop(state === 'ok' && code !== 0 ? 'start' : state));
    const send = (method:string, params?:unknown, id?:number) =>
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
    child.stdout.setEncoding('utf8').on('data',(chunk:string)=>{
      if (done) return;
      bytes += chunk.length;
      if (bytes > 512*1024) return stop('start');
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n')) >= 0 && !done && expected <= 3) {
        const line = buffer.slice(0,end);
        buffer = buffer.slice(end+1);
        try {
          const msg = JSON.parse(line) as Reply;
          if (msg.jsonrpc !== '2.0' || msg.id !== expected) continue;
          if (msg.error) return stop(state);
          const result = msg.result;
          if (expected === 1) {
            if (result?.serverInfo?.name !== 'handnote' || result.serverInfo.version !== mcpVersion) return stop('handshake');
            state = 'tools';
            send('notifications/initialized');
            send('tools/list',{},++expected);
          } else if (expected === 2) {
            const names = result?.tools?.map(tool=>tool.name);
            if (names?.length !== required.length || !required.every(name=>names.includes(name))) return stop('tools');
            state = 'list';
            send('tools/call',{name:'list_notes',arguments:{limit:1,since:Number.MAX_SAFE_INTEGER}},++expected);
          } else {
            state = listStatus(result);
            expected++;
            // EOF cancels requests. Close only after the list response.
            child.stdin.end();
          }
        } catch { return stop(state); }
      }
    });
    if (signal.aborted) return abort();
    send('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'handnote-check',version:'1'}},1);
  });
}

export async function probeConnection(fs:CheckFS, spawn:Spawn, env:Env, system:System, appVault:string,
    root:string, registration:string[] | undefined, signal:AbortSignal): Promise<Result> {
  const win = system === 'Windows';
  const absolute = (p:string) => !hasControlChar(p) && (win ? /^[A-Za-z]:[\\/]/.test(p) : p.startsWith('/'));
  const normalize = (s:string) => (win || system==='macOS' ? s.toLowerCase() : s).replaceAll('\\','/').replace(/\/+$/,'');
  const dir = (s:string)=>s.slice(0,Math.max(s.lastIndexOf('/'),s.lastIndexOf('\\')));
  try {
    const found = await inspectEnvironment(fs,env,system,root);
    if (!found.readable) return 'folder';
    if (!found.node) return 'node';
    const vaults = (await Promise.all([fs.realpath(appVault),fs.realpath(root)])).map(normalize);
    // Never discover a program through a note directory or a relative PATH entry.
    const trusted = async (p:string) => {
      if (!absolute(p)) return '';
      const real = await fs.realpath(p).catch(()=>'');
      if (!real || !absolute(real) || vaults.some(v=>normalize(real).startsWith(v+'/'))) return '';
      return real;
    };
    const node = await trusted(found.node);
    if (!node) return 'unsafe';
    const cwd = dir(node);
    // Only pass OS paths needed by the local CLIs. No keys, NODE_OPTIONS or
    // package lifecycle hooks. Neither the vault nor a client command is cwd.
    const clean:Env = {};
    for (const k of ['HOME','USERPROFILE','SystemRoot','APPDATA','LOCALAPPDATA','TMPDIR','TEMP','TMP','CODEX_HOME','XDG_CACHE_HOME','XDG_CONFIG_HOME','npm_config_cache']) {
      if (env[k]) clean[k] = env[k];
    }
    clean.PATH = win ? cwd+';'+env.SystemRoot+'\\System32' : cwd+':/usr/bin:/bin';
    const options = {cwd,env:clean,windowsHide:true,shell:false} as const;
    // All callers below use fixed argv. Never evaluate or log client output.
    const query = (exe:string,args:string[]) => new Promise<string>(resolve=>{
      if (signal.aborted) return resolve('');
      const child = spawn(exe,args,options);
      let data = '', done = false;
      const finish = (value='')=>{
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        signal.removeEventListener('abort',abort);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        resolve(value);
      };
      const abort = ()=>finish();
      const timer = window.setTimeout(abort,6000);
      signal.addEventListener('abort',abort,{once:true});
      child.on('error',abort);
      child.stdout.on('error',abort);
      child.stdin.on('error',abort);
      child.stderr.resume();
      child.stdin.end();
      child.stdout.setEncoding('utf8').on('data',(chunk:string)=>{
        data += chunk;
        if (data.length>32768) finish();
      });
      child.on('close',code=>finish(code===0 ? data.trim() : ''));
    });

    let cache = env.npm_config_cache || env.NPM_CONFIG_CACHE;
    if (!cache && found.npm) {
      const npm = await trusted(win ? dir(found.npm)+'/node_modules/npm/bin/npm-cli.js' : found.npm);
      if (npm && /[\\/]npm-cli\.js$/.test(npm)) {
        cache = await query(node,[npm,'config','get','cache','--offline','--ignore-scripts','--logs-max=0']);
      }
    }
    cache ||= win ? env.LOCALAPPDATA+'/npm-cache' : env.HOME+'/.npm';
    if (signal.aborted) return 'cancelled';
    if (!absolute(cache)) return 'missing';
    const file = cache+'/_npx/'+cacheKey+'/node_modules/handnote-mcp/dist/server.js';
    const server = await trusted(file);
    if (!server) return 'missing';
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== 175185) return 'unsafe';
    const hash = await crypto.subtle.digest('SHA-256',new Uint8Array(await fs.readFile(server)));
    if (Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('') !== digest) return 'unsafe';
    if (signal.aborted) return 'cancelled';
    const result = await handshake(spawn(node,[server,'--vault',root],options),signal);
    if (signal.aborted) return 'cancelled';
    if (result!=='ok' || !registration) return result;
    const args = ['mcp','get','handnote','--json'];
    const dirs = (env.PATH ?? env.Path ?? '').split(win?';':':').map(p=>p.replace(/^"|"$/g,''));
    if (!win) dirs.push('/opt/homebrew/bin','/usr/local/bin','/usr/bin');
    for (const p of new Set(dirs.filter(absolute))) {
      if (signal.aborted) return 'cancelled';
      const exe = await trusted(p+(win?'/codex.exe':'/codex'));
      const js = !exe && win ? await trusted(p+'/node_modules/@openai/codex/bin/codex.js') : '';
      if (!exe && !js) continue;
      const raw = await query(exe || node,exe ? args : [js,...args]);
      if (signal.aborted) return 'cancelled';
      if (!raw) return 'config';
      const service = JSON.parse(raw) as {enabled?:unknown;transport?:{command?:unknown;args?:unknown}};
      const argsInUse = service?.transport?.args;
      if (service?.enabled !== true || service.transport?.command !== (win?'npx.cmd':'npx') || !Array.isArray(argsInUse) ||
          JSON.stringify(argsInUse.slice(0,4)) !== JSON.stringify(registration.slice(0,4))) return 'config';
      const flags = JSON.stringify(argsInUse.slice(4));
      if (flags === '[]') return 'read';
      if (flags === '["--write"]') return 'write';
      if (flags === '["--write","--edit"]') return 'edit';
      return 'config';
    }
    return 'client';
  } catch { return signal.aborted ? 'cancelled' : 'start'; }
}

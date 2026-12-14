// The user runs this block in their terminal. Obsidian neither launches a process nor
// reads client configuration. Save only the outcome, never config, stderr or notes.
const lifetime = 10 * 60 * 1000;
const methods = [
  { id:1, method:'initialize', params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'handnote-check',version:'1'}} },
  { method:'notifications/initialized' },
  { id:2, method:'tools/list', params:{} },
  // Verify access and enumeration without returning any note paths, even in a nonempty vault.
  { id:3, method:'tools/call', params:{name:'list_notes',arguments:{limit:1,since:Number.MAX_SAFE_INTEGER}} },
];
const required = ['list_notes','get_note_info','get_objects','get_page_overview','render_page','render_region'];

function filename(id: string) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw Error('Invalid check ID');
  return 'handnote-check-' + id + '.json';
}

// A bare -- is consumed by PowerShell when an npm-installed CLI resolves to
// its .ps1 shim. Pass it as a literal so -y belongs to npx, including on PS 5.1.
export function registrationPrefix(win: boolean, codex: boolean) {
  const client = codex ? 'codex mcp add handnote' : 'claude mcp add --transport stdio --scope user handnote';
  return client + (win ? " '--' " : " -- ");
}

export function setupCheck(folder: string, id: string, args: string[], version: string, codex: boolean, register = true) {
  const file = reportPath(folder,id);
  const win = !folder.startsWith('/');
  const command = registrationPrefix(win,codex) + (win ? 'npx.cmd' : 'npx');
  if (!win) return unixCheck(file, id, args, version, codex, register ? command : '');

  const request = methods.map(m => "'" + JSON.stringify({jsonrpc:'2.0',...m}) + "'").join(',\n    ');
  // Data only. Never execute a command read from a client profile or a note.
  const values = args.map(arg => "'" + arg.replaceAll("'", "''") + "'").join(', ');
  const registration = !register ? '' : `
    ${command} @hnArgs
    if ($LASTEXITCODE -ne 0) { throw 'Registration failed.' }`;
  const registered = codex ? `
    $step = 'config'
    $service = codex mcp get handnote --json | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or !$service.enabled -or $service.transport.command -ne 'npx.cmd' -or ($service.transport.args -join [char]0) -cne ($hnArgs -join [char]0)) { throw 'Check the Codex configuration.' }` : '';
  return `& {
  $ErrorActionPreference = 'Stop'
  $step = 'register'
  $hnArgs = @(${values})
  try {${registration}${registered}
    $readArgs = $hnArgs[0..3]
    $step = 'start'
    $messages = @(
    ${request}
    ) | npx.cmd @readArgs | ForEach-Object { ConvertFrom-Json -InputObject $_ }
    if ($LASTEXITCODE -ne 0) { throw 'Cannot start HandNote MCP.' }
    $step = 'handshake'
    $hello = ($messages | Where-Object id -eq 1).result.serverInfo
    if ($hello.name -ne 'handnote' -or $hello.version -ne '${version}') { throw 'Unexpected MCP server.' }
    $step = 'tools'
    $tools = ($messages | Where-Object id -eq 2).result.tools.name
    if (Compare-Object @('${required.join("','")}') $tools) { throw 'Unexpected tools.' }
    $step = 'list'
    $result = ($messages | Where-Object id -eq 3).result
    if ($result.isError -or !$result.content) { throw 'Cannot list notes.' }
    $listing = $result.content[0].text | ConvertFrom-Json
    if ($null -eq $listing.total -or $listing.total -ne 0 -or $listing.notes -isnot [array] -or $listing.notes.Count) { throw 'Invalid result.' }
    $step = 'ok'
  } finally {
    $file = Join-Path $env:TEMP '${filename(id)}'
    $report = @{id='${id}'; step=$step; time=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()} | ConvertTo-Json -Compress
    $outFile = [IO.File]::Open($file, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    try { $bytes = [Text.Encoding]::UTF8.GetBytes($report); $outFile.Write($bytes,0,$bytes.Length) } finally { $outFile.Dispose() }
  }
  Write-Output 'HandNote MCP OK. Click Test connection in HandNote.'
}`;
}

function reportPath(folder: string, id: string) {
  if (!/^(?:[a-z]:[\\/]|\/)/i.test(folder) || hasControlChar(folder)) throw Error('Invalid temp folder');
  return folder.replace(/[\\/]$/, '') + (folder.startsWith('/') ? '/' : '\\') + filename(id);
}

// bash and zsh both support positional arguments and pipefail in a subshell.
// Only fixed code is passed to node. Paths remain separate, quoted arguments.
function unixCheck(file: string, id: string, args: string[], version: string, codex: boolean, command: string) {
  const quote = (s: string) => "'" + s.replaceAll("'", "'\"'\"'") + "'";
  const request = methods.map(m => quote(JSON.stringify({jsonrpc:'2.0',...m}))).join(' \\\n      ');
  const register = command ? `
    ${command} "$@" || return 1` : '';
  const config = codex ? `
    step=config
    codex mcp get handnote --json | node -e '
      try {
        const s = JSON.parse(require("fs").readFileSync(0, "utf8"))
        if (s.enabled && s.transport.command === "npx" &&
            JSON.stringify(s.transport.args) === JSON.stringify(process.argv.slice(1))) process.exit(0)
      } catch {}
      process.exit(1)
    ' -- "$@" || return 1` : '';
  return `(
  set -o pipefail
  umask 077
  step=register
  hn_test() {${register}${config}
    step=start
    result=$(printf '%s\\n' ${request} |
      npx "$1" "$2" "$3" "$4" | node -e '
        const replies = require("fs").readFileSync(0, "utf8").trim().split(/\\r?\\n/).map(line => JSON.parse(line))
        const reply = id => replies.find(r => r.id === id)?.result
        const server = reply(1)?.serverInfo
        let step = "handshake"
        if (server?.name === "handnote" && server.version === "${version}") {
          step = "tools"
          if (reply(2)?.tools?.map(t => t.name).sort().join() === "${[...required].sort().join()}") {
            step = "list"
            if (reply(3)?.isError !== true) {
              const data = JSON.parse(reply(3)?.content?.[0]?.text || "null")
              if (data?.total === 0 && Array.isArray(data.notes) && data.notes.length === 0) step = "ok"
            }
          }
        }
        console.log(step)
      ') || return 1
    step=$result
  }
  hn_test ${args.map(quote).join(' ')} || :
  node -e '
    const [, file, id, step] = process.argv
    require("fs").writeFileSync(file, JSON.stringify({id,step,time:Date.now()}), {flag:"wx",mode:0o600})
  ' -- ${quote(file)} '${id}' "$step" || exit 1
  printf 'HandNote MCP %s. Click Test connection in HandNote.\\n' "$step"
  [ "$step" = ok ]
)`;
}

export function hasControlChar(s:string) {
  for(const c of s) if(c.charCodeAt(0)<32) return true;
  return false;
}

export type CheckFS = {
  lstat(file: string): Promise<{isFile():boolean; nlink:number; size:number}>;
  readFile(file: string, encoding:'utf8'): Promise<string>;
  unlink(file: string): Promise<void>;
};
export type Step = 'register'|'config'|'start'|'handshake'|'tools'|'list'|'ok';
export async function readCheck(fs:CheckFS, folder:string, id:string, now=Date.now()) {
  const file = reportPath(folder,id);
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256) throw Error('Invalid report');
  const data = JSON.parse(await fs.readFile(file,'utf8')) as Record<string,unknown>;
  if (!data || data.id !== id || typeof data.time!=='number' || typeof data.step!=='string' || !Number.isSafeInteger(data.time) || data.time > now + 5000 ||
      !['register','config','start','handshake','tools','list','ok'].includes(data.step)) throw Error('Invalid report');
  await fs.unlink(file).catch(()=>{});
  return {step:data.step as Step, time:data.time, expired:now-data.time>lifetime};
}

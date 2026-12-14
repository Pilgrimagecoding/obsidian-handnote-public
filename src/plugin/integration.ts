import { FileSystemAdapter, Notice, Platform, setIcon, type App } from 'obsidian';
import type HandNotePlugin from './main';
import { currentLanguage } from '../ui/i18n';
import { hasControlChar, readCheck, registrationPrefix, setupCheck, type CheckFS } from './terminal-check';
import { desktopSystem, inspectEnvironment, runtimeReport, verifyListing, type ProbeFS } from './integration-checks';

declare const require: (name: 'fs') => { promises: ProbeFS & CheckFS };
const version = '0.3.0';
const pkg = 'handnote-mcp@' + version;
const tr = (zh: string, en: string) => currentLanguage() === 'zh' ? zh : en;

// Only build instructions. The user chooses where to run them.
function launchArgs(win: boolean, vault: string, mode: string) {
  if (!(win ? /^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/ : /^\//).test(vault) ||
      hasControlChar(vault) || vault.length > 4096) return;
  const command = win ? 'npx.cmd' : 'npx';
  const args = ['-y', pkg];
  if (win && /[&|<>^()%!'"`$\u2018-\u201f]|\\$/.test(vault)) {
    const path = btoa(String.fromCharCode(...new TextEncoder().encode(vault))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/, '');
    args.push('--vault64', path);
  } else args.push('--vault', vault);
  if (mode === 'write' || mode === 'edit') args.push('--write');
  if (mode === 'edit') args.push('--edit');
  const shell = [command, ...args].map(s => /^[a-zA-Z0-9@._-]+$/.test(s) ? s :
    "'" + s.replaceAll("'", win ? "''" : "'\"'\"'") + "'").join(' ');
  return { command, args, shell };
}

export function connection(win: boolean, client: string, vault: string, mode: string) {
  const config = launchArgs(win, vault, mode);
  if (!config) return;
  const { command, args, shell } = config;
  if (client === 'codex' || client === 'code') return registrationPrefix(win,client === 'codex') + shell;
  return JSON.stringify({ mcpServers: { handnote: { command, args } } }, null, 2);
}

function copyButton(parent: HTMLElement, label: string, value: string, primary = false) {
  const b = parent.createEl('button', {cls:primary ? 'hn-ai-copy mod-cta' : 'hn-ai-copy', type:'button'});
  setIcon(b.createSpan(), 'copy');
  b.createSpan({text:label});
  b.onclick = async () => {
    try { await navigator.clipboard.writeText(value); new Notice(tr('已复制','Copied')); }
    catch { new Notice(tr('无法访问剪贴板，请选中文字手动复制。','Clipboard unavailable. Select the text and copy it manually.')); }
  };
  return b;
}

function instructions(parent: HTMLElement, steps: string[]) {
  const list = parent.createEl('ol');
  for (const text of steps) list.createEl('li', {text});
}

export function integrationSettings(parent: HTMLElement, app: App, plugin: HandNotePlugin) {
  const el = parent.createEl('details', {cls:'hn-settings-fold hn-ai-setup'});
  const title = el.createEl('summary');
  setIcon(title.createSpan(), 'notebook-pen');
  const heading = title.createSpan({text:tr('AI 集成','AI integration')});
  heading.createEl('small', {text:'AI-Native Handwriting for Obsidian'});
  if (!Platform.isDesktopApp || !(app.vault.adapter instanceof FileSystemAdapter)) {
    el.createEl('p', {text:tr('在平板或手机上照常书写。将手记和附件同步到电脑，再到电脑端 HandNote 设置 → AI 集成，连接你的 AI 客户端。',
      'Write on your phone or tablet. Sync notes and attachments to a computer, then open HandNote settings → AI integration on desktop to connect your client.')});
    return;
  }
  const system = desktopSystem(Platform);
  if (!system) {
    el.createEl('p',{text:tr('未能识别桌面系统，暂不生成终端命令。','Unrecognized desktop OS. No command generated.')});
    return;
  }
  const win = system === 'Windows';
  const terminal = win ? 'PowerShell' : system === 'macOS' ? tr('终端（zsh）','Terminal (zsh)') : tr('终端（bash）','Terminal (bash)');
  const env = (window as typeof window & {process?:{env:Record<string,string>}}).process?.env ?? {};
  const temp = win ? env.TEMP : env.TMPDIR || '/tmp';
  const fs = () => require('fs').promises;
  const step = (n: number, label: string) => {
    const h = el.createEl('h4');
    h.createSpan({text:String(n)});
    h.createSpan({text:label});
    return h;
  };
  step(1, tr('检查本机环境','Check this computer'));
  el.createEl('p',{cls:'hn-ai-requires',text:tr(`已识别 ${system} · ${terminal}`,`Detected ${system} · ${terminal}`)});
  const path = el.createEl('label', {text:tr('允许 AI 访问的知识库或文件夹','Vault or folder the AI may access')}).createEl('input', {type:'text'});
  path.value = app.vault.adapter.getBasePath();
  el.createEl('p',{cls:'hn-ai-requires',text:tr('需要 Node.js 22.13+、npm 10+ 和 Chrome 或 Chromium。','Requires Node.js 22.13+, npm 10+ and Chrome or Chromium.')});
  const row = el.createDiv({cls:'hn-ai-actions'});
  const detect = row.createEl('button', {text:tr('检测环境','Check environment'),type:'button'});
  row.createSpan({text:tr('检查文件夹权限和程序位置，不安装软件。','Checks folder access and program locations. No installation.')});
  const results = el.createDiv({attr:{role:'status','aria-live':'polite'}});
  const advanced = el.createEl('details', {cls:'hn-ai-more'});
  advanced.createEl('summary', {text:tr('进一步核对版本和渲染（可选）','Check versions and rendering (optional)')});
  advanced.createEl('p', {text:tr(`在 ${terminal} 运行下方命令，复制输出的 npm 版本号和下一行 JSON，粘贴到结果框。首次运行可能联网下载组件。`,
    `Run this in ${terminal}. Paste the npm version and the JSON line below it into the result box. First use may download the package.`)});
  const diagnostic = advanced.createDiv();
  advanced.createEl('p', {text:tr('找不到 Chrome 时，可将 HANDNOTE_CHROMIUM 设为 Chromium 的完整路径，再重启客户端。',
    'For Chromium, set HANDNOTE_CHROMIUM to its full path and restart the client.')});
  let generation = 0;
  const invalid = tr('请填写有效的文件夹绝对路径。','Enter an absolute folder path.');
  const updatePath = () => {
    ++generation;
    results.empty();
    diagnostic.empty();
    const config = launchArgs(win, path.value, 'read');
    detect.disabled = !config;
    detect.setText(tr('检测环境','Check environment'));
    path.setAttribute('aria-invalid',String(!config));
    if (!config) { results.setText(invalid); return; }
    const command = `${win ? 'npm.cmd' : 'npm'} --version; ${config.shell} --check`;
    diagnostic.createEl('pre', {text:command});
    copyButton(diagnostic,tr('复制检测命令','Copy check command'),command);
    const output = diagnostic.createEl('label',{text:tr('终端结果','Terminal output')}).createEl('textarea');
    output.rows = 3;
    output.maxLength = 2048;
    output.spellcheck = false;
    const status = diagnostic.createDiv({attr:{role:'status','aria-live':'polite'}});
    output.oninput = () => {
      const report = runtimeReport(output.value,version);
      status.className = output.value.trim() ? 'hn-ai-result ' + (report?.valid ? 'is-found' : 'is-check') : '';
      if (!output.value.trim()) { status.empty(); return; }
      if (!report) { status.setText(tr('需要两行检测结果。请只粘贴版本号和完整的 JSON。','Paste only the npm version and the complete JSON on two lines.')); return; }
      status.setText(`Node.js ${report.node} · npm ${report.npm} · Chromium ${report.browser}` +
        (report.valid ? tr('。版本符合要求，浏览器渲染通过。',' · Versions and rendering passed.') :
          tr('。请升级至 Node.js 22.13+、npm 10+。',' · Update to Node.js 22.13+ and npm 10+.')));
    };
  };
  detect.onclick = async () => {
    const id = ++generation;
    detect.disabled = true;
    detect.setText(tr('正在检测…','Checking…'));
    results.empty();
    try {
      const found = await inspectEnvironment(fs(),env,system,path.value);
      if (id !== generation) return;
      const table = results.createDiv({cls:'hn-ai-checks'});
      const check = (label: string, ok: boolean, value: string, hint: string) => {
        const line = table.createDiv({cls:ok ? 'is-found' : 'is-check'});
        setIcon(line.createSpan(), ok ? 'check-circle' : 'alert-triangle');
        line.createSpan({text:label});
        line.createSpan({text:ok ? value : hint});
      };
      const located = tr('已找到程序','Program found');
      const missing = tr('未在 PATH 找到，安装 Node.js 后重启。','Not on PATH. Install Node.js and restart.');
      check(tr('知识库','Vault'),found.readable,tr('可读取','Readable'),tr('检查路径和读取权限。','Check the path and read access.'));
      check('Node.js',!!found.node,located,missing);
      check('npm',!!found.npm,located,missing);
      check(win ? 'npx.cmd' : 'npx',!!found.npx,located,missing);
      check('Chrome / Chromium',!!found.browser,located,tr('未找到，查看下方渲染检查。','Not found. See rendering check below.'));
      results.createEl('p',{text:tr('初检只确认程序位置。实际版本和渲染能力可在下方验证。','Use the optional check below to verify versions and rendering.')});
    } catch {
      if (id === generation) results.setText(tr('当前环境无法访问本机程序，请用下方命令检测。','Cannot inspect installed programs. Use the commands below.'));
    } finally {
      if (id === generation) { detect.disabled = false; detect.setText(tr('重新检测','Check again')); }
    }
  };

  step(2, tr('配置 AI 客户端','Set up your AI client'));
  function options(name:string, label:string, choices:Record<string,string>, initial=Object.keys(choices)[0]) {
    const group = el.createEl('fieldset', {cls:'hn-ai-' + name});
    group.createEl('legend', {text:label});
    const key = 'hn-mcp-' + name + '-' + Math.random().toString(36).slice(2);
    for (const [value,text] of Object.entries(choices)) {
      const row = group.createEl('label');
      const choice = row.createEl('input', {type:'radio',attr:{name:key,value}});
      choice.checked = value === initial;
      row.createSpan({text});
    }
    return () => group.querySelector<HTMLInputElement>('input:checked')!.value;
  }
  const clients: Record<string,string> = {codex:'Codex',code:'Claude Code',desktop:'Claude Desktop',json:tr('通用 MCP 客户端','Other MCP client')};
  const client = options('client',tr('AI 客户端','AI client'),clients);
  const access = options('access',tr('访问权限','Access'),{read:tr('只读','Read only'),write:tr('读取、创建及追加批注','Read, create and append'),edit:tr('读取与受控编辑','Read and edit selected objects')});
  const accessInfo = el.createEl('p',{cls:'hn-ai-access-info'});
  const liveLabel = el.createEl('label',{cls:'hn-ai-live'});
  const live = liveLabel.createEl('input',{type:'checkbox'});
  live.checked = plugin.liveAccess.enabled;
  liveLabel.createSpan({text:tr('在本机允许与打开的手记协作','Enable collaboration on open notes on this computer')});
  el.createEl('p',{cls:'hn-ai-access-info',text:tr(
    '默认关闭。开启后，HandNote 在知识库外监听本机请求。仍需为客户端单独授权写入。关闭只停止打开手记的协作。',
    'Off by default. HandNote watches a local request folder outside the vault only while enabled. Your client still needs write access. This switch only controls open notes.')});
  live.onchange = () => {
    app.saveLocalStorage('handnote:liveAccess', live.checked);
    plugin.setLiveAccess(live.checked);
  };
  const policy = options('approval',tr('人机协作 · 已打开手记的写入确认','Collaboration · Confirm additions to open notes'),{
    ask:tr('每次询问（默认）','Always ask (default)'),
    session:tr('本次编辑会话内允许','Allow for this session'),
    auto:tr('自动允许追加','Automatically allow additions'),
  },plugin.appendMode);
  const details = el.createEl('p',{cls:'hn-ai-access-info'});
  const revoke = el.createEl('button',{text:tr('撤销所有手记的会话授权','Revoke all session approvals')});
  const explain = () => {
    const mode = plugin.appendMode;
    details.classList.toggle('is-warning',mode === 'auto');
    details.setText((mode === 'auto' ?
      tr('本机所有已获写权限的 MCP 客户端均可向此库打开的普通手记或内嵌 PDF 页面追加内容，无需确认。改选「每次询问」即可关闭。',
         'All write-enabled local MCP clients may add items or pages to open notebooks or embedded PDF pages in this vault without asking. Select Always ask to turn this off.') :
      mode === 'session' ?
      tr('每篇手记首次追加需确认。仅在当前标签页有效，关闭手记或重启后失效。',
         'Approve once per open note and tab. Closing the note or restarting ends the grant.') :
      tr('在目标手记中核对每次追加。25 秒内未确认将取消。',
         'Review each addition in the target note. Unanswered requests expire after 25 seconds.')) +
      tr(' 仅限本机配套版本。不会授予只读客户端写权限，追加授权不涵盖改删。',
         ' Requires matching local versions. Addition approval does not grant write access, editing or deletion.'));
    if (mode === 'session') details.after(revoke);
    else revoke.remove();
  };
  explain();
  revoke.onclick = () => {
    plugin.resetAppendGrants();
    new Notice(tr('已撤销会话授权，下次追加需重新确认。','Session approvals revoked. The next addition requires approval.'));
  };
  const waitLabel=el.createEl('label',{text:tr('正在书写时等待 ','Wait for input to finish ')});
  const wait=waitLabel.createEl('select');
  for(const seconds of [0,5,15]) wait.createEl('option',{value:String(seconds*1000),
    text:seconds?seconds+tr(' 秒',' s'):tr('立即返回','Return immediately')});
  wait.value=String(plugin.appendWait);
  wait.onchange=()=>{
    plugin.appendWait=Number(wait.value);
    app.saveLocalStorage('handnote:appendWait',plugin.appendWait);
    plugin.resetAppendGrants();
  };
  el.createEl('p',{text:tr('等待计入 25 秒有效期。修改或删除已有对象、追加 Markdown 批注均需单独确认。','Waiting counts toward the 25-second deadline. Updates, deletions and Markdown additions always require approval.')});
  const setup = el.createDiv({cls:'hn-ai-instructions'});
  step(3, tr('测试连接','Test connection'));
  const test = el.createDiv();
  const update = () => {
    const selected = client(), mode = access(), config = launchArgs(win,path.value,mode);
    const value = connection(win,selected,path.value,mode);
    accessInfo.classList.toggle('is-warning',mode !== 'read');
    accessInfo.setText(mode === 'read' ? tr('AI 可以查看手记，不能写入。','The AI can view notes without changing them.') :
      (mode === 'edit' ? tr('允许修改或删除指定对象。','Allows changing or removing selected objects. ') :
        tr('允许创建手记、追加页面和批注。','Allows creating notes and appending pages and annotations. ')) +
        tr('请先完成同步。使用旧版插件时，请先保存并关闭手记。','Finish syncing first. Save and close notes in older plugin versions.'));
    setup.empty();
    test.empty();
    if (!config || !value) { setup.setText(invalid); return; }
    const name = selected === 'json' ? tr('AI 客户端','your AI client') : clients[selected];
    const cli = selected === 'codex' || selected === 'code';
    if (cli && temp && (win ? /^[a-z]:[\\/]/i : /^\//).test(temp) && !hasControlChar(temp)) {
      if (config.args.includes('--vault64')) setup.createEl('p',{text:tr('路径包含特殊字符，命令中已用 --vault64 编码。','The command uses --vault64 for special characters in the path.')});
      terminalSetup(setup,test,config.args,selected==='codex',name,temp,terminal,fs);
      return;
    }
    const merge = tr('已有配置时，只把 handnote 这一项合并到 mcpServers 内，保留其他服务。','If configured, merge only handnote into mcpServers. Keep other servers.');
    const restart = tr(`保存后完全退出并重新打开 ${name}，新建对话。`,`Save, quit and reopen ${name}, then start a new chat.`);
    setup.createEl('strong',{text:cli ? tr(`在 ${terminal} 运行`,`Run in ${terminal}`) :
      selected === 'desktop' ? tr('编辑 Claude Desktop 配置','Edit Claude Desktop configuration') : tr('添加本地 MCP 服务','Add a local MCP server')});
    if (cli) {
      instructions(setup,[
        tr(`复制下方命令，打开 ${terminal}，粘贴后按回车。`,`Copy the command below, open ${terminal}, paste and press Enter.`),
        selected === 'codex' ? tr('运行 codex mcp get handnote，确认已登记 handnote。','Run codex mcp get handnote to verify registration.') :
          tr('运行 claude mcp get handnote 查看服务状态。','Run claude mcp get handnote to check the server status.'),
        tr(`重新打开 ${name}，新建对话测试连接。`,`Reopen ${name} and use a new chat for step 3.`),
      ]);
    } else if (selected === 'desktop') {
      instructions(setup,[tr('打开设置 → 开发者 → 编辑配置，找到 claude_desktop_config.json。','Open Settings → Developer → Edit Config to edit claude_desktop_config.json.'),
        tr('配置文件为空时，粘贴下方完整 JSON。','For an empty file, paste the full JSON below.') + ' ' + merge, restart]);
    } else {
      instructions(setup,[tr('打开客户端的 MCP 设置，选择「添加服务器」→ 本地命令（stdio）。仅支持 URL 的客户端无法使用此方式。',
        'In MCP settings, add a local command (stdio) server. URL-only clients cannot use this setup.'),
        tr('按下表填写，每行参数单独添加。支持 JSON 导入时也可以直接复制完整配置。','Use the fields below, one argument per entry. For JSON import, copy the full configuration instead.'), restart]);
      const grid = setup.createEl('dl');
      for (const [label,text] of [[tr('名称','Name'),'handnote'],[tr('类型','Type'),'stdio'],[tr('命令','Command'),config.command],
        [tr('参数','Arguments'), config.args.join('\n')]]) {
        grid.createEl('dt',{text:label});
        grid.createEl('dd',{text});
      }
    }
    if (config.args.includes('--vault64')) setup.createEl('p',{text:tr('路径包含特殊字符，已用 --vault64 编码。请保留完整参数。','The folder path uses --vault64 for special characters. Keep the full argument.')});
    const block = selected === 'json' ? setup.createEl('details',{cls:'hn-ai-more'}) : setup;
    if (block !== setup) { block.createEl('summary',{text:tr('使用 JSON 导入','Import with JSON')}); block.createEl('p',{text:merge}); }
    block.createEl('pre',{text:value});
    copyButton(block,cli ? tr('复制连接命令','Copy command') : tr('复制 JSON 配置','Copy JSON configuration'), value,true);
    setup.createEl('p',{text:tr('更改路径或权限后需重新配置客户端。首次连接可能联网下载，云端 AI 可能接收文字和图像。','Reconfigure the client after changing access or path. First use may download the package. Cloud AI may receive text and images.')});
    renderTest(test,name,path.value,fs,selected === 'codex');
  };
  path.addEventListener('input', () => { plugin.resetAppendGrants(); updatePath(); update(); });
  el.addEventListener('change', e => {
    const target = e.target as HTMLElement;
    if (target.closest('.hn-ai-approval')) {
      const value = policy();
      if (value === 'ask' || value === 'session' || value === 'auto') plugin.resetAppendGrants(value);
      explain();
      return;
    }
    if (target.closest('.hn-ai-access')) plugin.resetAppendGrants();
    if (target.matches('input[type=radio]')) update();
  });
  updatePath();
  update();
}

// The terminal runs the probe on the user's computer. The button checks that run,
// not an unrelated copy of the server or an existing AI conversation.
function terminalSetup(setup: HTMLElement, test: HTMLElement, args: string[], codex: boolean, name: string, temp: string, terminal: string, fs: () => CheckFS) {
  const id = crypto.randomUUID();
  const command = setupCheck(temp,id,args,version,codex);
  instructions(setup,[
    tr(`保持本页打开。复制下方命令，粘贴到 ${terminal} 并按回车。`,`Keep this page open. Copy the command and run it in ${terminal}.`),
    tr('等终端运行完，直接点击下方「测试连接」。','When the terminal finishes, click Test connection below.'),
    tr(`测试通过后，重启 ${name} 开始使用。`,`After a successful check, restart ${name}.`),
  ]);
  copyButton(setup,tr('复制配置和检测命令','Copy setup and check command'),command,true);
  const show = setup.createEl('details',{cls:'hn-ai-more'});
  show.createEl('summary',{text:tr('查看完整命令','Review the full command')});
  show.createEl('pre',{text:command});
  setup.createEl('p',{text:tr('命令会注册服务并立即做一次只读测试。首次运行可能下载组件，云端 AI 可能收到文字和图像。',
    'This command registers the server and runs a read-only test. First use may download the package. Cloud AI may receive text and images.')});
  const status = test.createDiv({attr:{role:'status','aria-live':'polite'}});
  const button = test.createEl('button',{type:'button',text:tr('测试连接','Test connection')});
  const retry = test.createEl('details',{cls:'hn-ai-more'});
  retry.createEl('summary',{text:tr('已配置过？仅重新检测','Already configured? Retest only')});
  retry.createEl('p',{text:tr('在终端运行此命令，再点「测试连接」。不更改客户端配置。','Run this in the terminal, then click Test connection. Your client settings stay unchanged.')});
  const only = setupCheck(temp,id,args,version,codex,false);
  copyButton(retry,tr('复制仅检测命令','Copy check only'),only);
  const preview = retry.createEl('details',{cls:'hn-ai-more'});
  preview.createEl('summary',{text:tr('查看检测命令','Review check command')});
  preview.createEl('pre',{text:only});
  const messages = {
    register:tr('注册失败。确认终端中可以运行客户端命令。','Registration failed. Check the client CLI in the terminal.'),
    config:tr('Codex 配置与所选路径或权限不符。请重新运行上方配置命令。','Codex settings do not match the selected path or access. Rerun setup.'),
    start:tr('服务未启动。请检查 npx、下载网络和知识库路径。','Startup failed. Check npx, network access and the folder.'),
    handshake:tr('服务握手失败。请检查终端报错和 MCP 版本。','Handshake failed. Check the terminal and MCP version.'),
    tools:tr('服务返回的只读工具不完整。请核对 MCP 版本。','Unexpected read-only tool list. Check the MCP version.'),
    list:tr('无法列出手记。请检查文件夹权限，或选择较小的目录。','Cannot list notes. Check permissions or choose a smaller folder.'),
    ok:(codex ? tr('Codex 配置匹配。','Codex settings match. ') : tr('仅测试所选服务，未核对 Claude Code 配置。','Server only. Claude Code configuration was not verified. ')) +
      tr('MCP 握手、六个只读工具和知识库列表检查通过。','MCP handshake, six read-only tools and vault listing passed.'),
  };
  let lastChecked = '';
  button.onclick = async () => {
    button.disabled = true;
    status.className = 'hn-ai-result is-check';
    status.empty();
    try {
      const {step, time, expired} = await readCheck(fs(),temp,id);
      if (expired) {
        status.setText(tr('结果已超过 10 分钟。请使用「仅重新检测」。','Result older than 10 minutes. Use Retest only.'));
      } else {
        status.classList.toggle('is-check',step !== 'ok');
        status.classList.toggle('is-found',step === 'ok');
        lastChecked = new Date(time).toLocaleTimeString();
        status.setText(lastChecked + ' · ' + messages[step]);
      }
    } catch (error) {
      if (lastChecked && (error as {code?:string})?.code === 'ENOENT') {
        status.setText(tr(`${lastChecked} 的结果已核对。请用「仅重新检测」获取新结果。`,`Already checked at ${lastChecked}. Use Retest only for a new result.`));
        return;
      }
      status.setText(tr('没有本次检测结果。请先运行本页命令，等终端结束后再点。已注册可用「仅重新检测」。',
        'No result for this setup. Run the command on this page and wait for the terminal to finish. If registered, use Retest only.'));
    } finally { button.disabled = false; }
  };
  test.createEl('p',{text:tr('核对 10 分钟内的终端实测结果。不会打开笔记正文、测试写入或检查正在进行的 AI 对话。',
    'Checks the last terminal run within 10 minutes. No note content, writes or active AI conversations are tested.')});
}

function renderTest(parent: HTMLElement, name: string, root: string, fs: () => ProbeFS, codex: boolean) {
  parent.createEl('p',{text:tr(`用 ${name} 读取一条手记的文件名、修改时间和大小，核对是否连到了这个知识库。不会读取正文或测试写入。`,
    `Use ${name} to match a note’s path, timestamp and size to this folder. No note content or write test is needed.`)});
  const start = parent.createEl('button',{text:tr('测试连接','Test connection'),type:'button'});
  const panel = parent.createDiv({cls:'hn-ai-test'});
  start.onclick = () => {
    panel.empty();
    start.setText(tr('重新生成测试指令','New test prompt'));
    const token = 'HN-' + crypto.getRandomValues(new Uint16Array(1))[0].toString(16).padStart(4,'0');
    const prompt = tr(
      `只调用 handnote MCP 的 list_notes，参数 {"limit":1}。不要使用其他工具或打开笔记。若成功，仅用一行纯文本回复 ${token} 后接 notes[0] 的 modified、bytes、path 三个原始值，字段间用一个空格，路径保留空格。没有手记只回复 ${token} EMPTY。失败时请说明原因，不猜测结果。`,
      `Only call handnote MCP list_notes with {"limit":1}. Do not open notes or use other tools. On success reply on one plain line with ${token} followed by the raw modified, bytes and path values of notes[0], separated by spaces. Preserve spaces in the path. If empty reply ${token} EMPTY. Report errors instead of guessing.`);
    instructions(panel,[tr(`保持此页打开。复制测试指令，粘贴到 ${name} 的新对话中并发送。`,`Keep this page open. Send the copied test prompt in a new chat in ${name}.`),
      tr(`复制以 ${token} 开头的整行回复，粘贴到下面核验。`,`Paste the entire reply starting with ${token} below.`)]);
    copyButton(panel,tr('复制测试指令','Copy test prompt'),prompt,true);
    const manual = panel.createEl('details',{cls:'hn-ai-more'});
    manual.createEl('summary',{text:tr('查看测试指令','View prompt')});
    manual.createEl('pre',{text:prompt});
    const input = panel.createEl('label',{text:tr('客户端回复','Client reply')}).createEl('input',{type:'text',placeholder:token+' …'});
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.maxLength = 1200;
    const status = panel.createDiv({attr:{role:'status','aria-live':'polite'}});
    let seq = 0;
    input.oninput = async () => {
      const id = ++seq;
      status.className = '';
      status.empty();
      if (!input.value.trim()) return;
      let result: Awaited<ReturnType<typeof verifyListing>>;
      try { result = await verifyListing(fs(),root,token,input.value); }
      catch { result = 'mismatch'; }
      if (seq !== id) return;
      status.className = 'hn-ai-result ' + (result === 'matched' ? 'is-found' : 'is-check');
      status.setText({
        matched:tr('核验通过。客户端返回的手记信息与本机一致。仅验证读取，未测试写入和渲染。','Match confirmed. The returned note metadata matches this folder. Writing and rendering were not tested.'),
        empty:tr('客户端返回空列表，暂时无法核对路径。请同步一篇手记后重试。','No notes returned. Sync a note and retry to confirm the folder.'),
        invalid:tr(`请粘贴本次以 ${token} 开头的完整一行。`,`Paste the full line starting with ${token} for this test.`),
        mismatch:tr('文件信息不一致。请核对客户端的知识库路径，等待同步完成后重新测试。','No match. Check the client’s vault path, finish syncing and retry.'),
      }[result]);
    };
    input.focus({preventScroll:true});
  };
  const help = parent.createEl('details',{cls:'hn-ai-more'});
  help.createEl('summary',{text:tr('找不到工具或连接超时？','Missing tools or connection timeout?')});
  help.createEl('p',{text:tr('确认客户端启用了 handnote 和本地 stdio，检查终端能否运行 npx，重启客户端后再试。',
    'Enable handnote and local stdio in the client. Check that npx runs in a terminal and restart the client.')});
  if (codex) {
    help.createEl('p',{text:tr('首次下载超时，可在 Codex 的 config.toml 中找到 [mcp_servers.handnote]，在其下添加或修改这一行，再重启 Codex。',
      'If the first download times out, set this line under [mcp_servers.handnote] in Codex config.toml, then restart Codex.')});
    help.createEl('pre',{text:'startup_timeout_sec = 90'});
  }
}

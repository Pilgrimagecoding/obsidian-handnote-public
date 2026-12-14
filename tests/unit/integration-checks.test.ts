import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupCheck, readCheck } from '../../src/plugin/terminal-check';
import { desktopSystem, inspectEnvironment, runtimeReport, verifyListing, type ProbeFS } from '../../src/plugin/integration-checks';

const note = '课程/数学 01.handnote';
const token = 'HN-0af2';
const reply = token + ' 1234567890123 321 ' + note;
const file = (dir = false) => ({
  isFile: () => !dir, isDirectory: () => dir, isSymbolicLink: () => false,
  nlink: 1, mtimeMs: 1234567890123.8, size: 321,
});
const fs: ProbeFS = {
  async realpath(path) { return path; },
  async stat(path) { return file(path === '/vault'); },
  async access() {},
  async lstat(path) {
    if (path === '/vault/课程') return file(true);
    if (path === '/vault/' + note) return file();
    throw Error('missing');
  },
};

test('client verification needs a matching test code, size, path and timestamp', async () => {
  const check = (line: string) => verifyListing(fs,'/vault',token,line);
  assert.equal(await check(reply),'matched');
  assert.equal(await check('`' + reply + '`'),'matched');
  assert.equal(await check(token + ' EMPTY'),'empty');
  assert.equal(await check(reply.replace(token,'HN-ffff')),'invalid');
  assert.equal(await check(reply.replace('321','322')),'mismatch');
  assert.equal(await check(reply.replace('1234567890123','1234567890122')),'mismatch');
  assert.equal(await check(reply.replace('数学','物理')),'mismatch');
});

test('invalid client replies never probe outside the displayed folder', async () => {
  const noAccess = { ...fs, async realpath():Promise<string> { throw Error('must not resolve'); } };
  for (const path of ['../x.handnote','a/.obsidian/x.handnote','/abs.handnote','C:/x.handnote',
    'x\\y.handnote','NUL.handnote','x.md','a//b.handnote','x.handnote\nextra','x.handnote:stream']) {
    assert.equal(await verifyListing(noAccess,'/vault',token,reply.replace(note,path)),'invalid',path);
  }
  for (const link of [{isSymbolicLink:()=>true},{nlink:2}]) {
    const linked = {...fs, async lstat(path:string) { return {...await fs.lstat(path), ...link}; }};
    assert.equal(await verifyListing(linked,'/vault',token,reply),'mismatch');
  }
});

test('desktop detection checks npx separately, handles missing paths', async () => {
  const files = new Set(['X:/node/node.exe','X:/node/npm.cmd','X:/chrome.exe']);
  const probe = {...fs,
    async stat(p:string) { if (!files.has(p)) throw Error('missing'); return file(); },
  };
  const found = await inspectEnvironment(probe,{Path:'relative;X:/node',HANDNOTE_CHROMIUM:'X:/chrome.exe'},'Windows','Z:/missing');
  assert.equal(found.readable,false);
  assert.equal(found.node,'X:/node/node.exe');
  assert.equal(found.npx,'');
  assert.equal(found.browser,'X:/chrome.exe');
  const unix = await inspectEnvironment(fs,{PATH:'/usr/local/bin:/usr/bin'},'Linux','/vault');
  assert.equal(unix.readable,true);
  assert.equal(unix.npx,'/usr/local/bin/npx');
});

test('only an actual, compatible, read-only --check report passes the runtime check', () => {
  const version = '0.2.0';
  const ok = {version,node:'v22.13.0',chromium:'158.0.1234.10',canvas:true,vault:'accessible',access:'read'};
  const run = (extra = {}, npm = '10.0.0') => runtimeReport(npm + '\r\n' + JSON.stringify({...ok,...extra}), version);
  assert.equal(run()?.valid,true);
  assert.equal(run({node:'v24.20.0'},'11.6.4')?.valid,true);
  assert.equal(run({node:'v22.12.0'})?.valid,false);
  assert.equal(run({},'9.0.1')?.valid,false);
  for (const value of [{version:'0.1.0'},{canvas:false},{access:'edit'},{vault:'missing'},{node:22},{chromium:'unknown'}]) {
    assert.equal(run(value),undefined);
  }
  assert.equal(runtimeReport('10.0.0\nnot-json',version),undefined);
});

test('use the desktop OS, never guess Windows or Linux for an unknown platform', async () => {
  const platform = {isWin:false,isMacOS:false,isLinux:false};
  assert.equal(desktopSystem(platform),undefined);
  assert.equal(desktopSystem({...platform,isWin:true}),'Windows');
  assert.equal(desktopSystem({...platform,isMacOS:true}),'macOS');
  assert.equal(desktopSystem({...platform,isLinux:true}),'Linux');
  const mac = await inspectEnvironment(fs,{},'macOS','/vault');
  assert.equal(mac.node,'/opt/homebrew/bin/node');
  assert.match(mac.browser,/^\/Applications\//);
  const linux = await inspectEnvironment(fs,{},'Linux','/vault');
  assert.equal(linux.npx,'/usr/local/bin/npx');
  assert.match(linux.browser,/^\/opt\//);
});

const id = 'b1c56ee4-027c-42a9-9c98-ef668bbb9f96';
test('terminal setup registers the selected access, but the probe only gets the four read arguments', () => {
  const flags = ['-y','handnote-mcp@0.2.0','--vault','X:\\手记 Vault','--write','--edit'];
  const ps = setupCheck('C:\\Temp',id,flags,'0.2.0',true);
  assert.match(ps,/codex mcp add handnote '--' npx\.cmd @hnArgs/);
  assert.match(ps,/codex mcp get handnote --json/);
  assert.match(ps,/'--write', '--edit'/);
  assert.match(ps,/\$readArgs = \$hnArgs\[0\.\.3\]/);
  assert.match(ps,/npx\.cmd @readArgs/);
  flags[3] = "/a'b $(touch BAD)!";
  for (const folder of ['/tmp','/var/folders/my mac/T/']) {
    const script = setupCheck(folder,id,flags,'0.2.0',true);
    assert.match(script,/codex mcp add handnote -- npx "\$@"/);
    assert.ok(script.includes("'/a'\"'\"'b $(touch BAD)!'"));
    assert.ok(script.includes('npx "$1" "$2" "$3" "$4"'));
    assert.doesNotMatch(script,/npx\.cmd|PowerShell/);
    assert.match(setupCheck(folder,id,flags,'0.2.0',false),/claude mcp add --transport stdio --scope user handnote -- npx /);
  }
  for (const folder of ['X:\\Temp','/tmp']) {
    for (const codex of [true,false]) {
      const only = setupCheck(folder,id,flags,'0.2.0',codex,false);
      assert.doesNotMatch(only,/mcp add/);
      assert.equal(only.includes('codex mcp get'),codex);
      assert.match(only,/"method":"tools\/call".+"name":"list_notes"/);
      assert.doesNotMatch(only,/create_note|edit_note/);
    }
  }
});

test('terminal check consumes only a bounded, local result for the current settings', async () => {
  const now = 1797216000000;
  let deleted = '';
  const report = {step:'ok',id,time:now};
  const stub = (data:unknown, extra={}) => ({
    async lstat(){return {...file(), size:96, ...extra};},
    async readFile(){return JSON.stringify(data);},
    async unlink(path:string){deleted = path;},
  });
  for (const invalid of [stub({...report,id:'other'}),stub({...report,step:'arbitrary'}),stub({...report,time:now+6000}),
    stub(report,{isFile:()=>false}),stub(report,{nlink:2}),stub(report,{size:500})]) {
    await assert.rejects(readCheck(invalid,'/tmp',id,now));
  }
  await assert.rejects(readCheck(stub(report),'/tmp','../not-a-report',now));
  assert.equal(deleted,'');
  assert.deepEqual(await readCheck(stub(report),'/tmp/',id,now),{step:'ok',time:now,expired:false});
  assert.equal(deleted,'/tmp/handnote-check-'+id+'.json');
  assert.equal((await readCheck(stub(report),'C:\\Temp',id,now+600001)).expired,true);
  assert.equal(deleted,'C:\\Temp\\handnote-check-'+id+'.json');
  assert.equal((await readCheck(stub({...report,step:'config'}),'/tmp',id,now)).step,'config');
});

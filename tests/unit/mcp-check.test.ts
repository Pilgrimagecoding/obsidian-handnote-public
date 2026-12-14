import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { probeConnection, type CheckFS, type Spawn } from '../../src/plugin/mcp-check';

// In the desktop app timers belong to the settings window.
Object.defineProperty(globalThis,'window',{value:globalThis,configurable:true});

// Exercise the actual stdio exchange, without requiring a package, an Obsidian
// instance or client credentials in CI. The real cached entry is pinned in production.
const root = '/notes/中文 & $(touch BAD) (1)';
const registration = ['-y','handnote-mcp@0.3.0','--vault',root,'--write','--edit'];
const env = { PATH:'.:/bin', HOME:'/home/demo', npm_config_cache:'/cache',
  NODE_OPTIONS:'--require=untrusted', SECRET:'sensitive' };
const entry = '/cache/_npx/bb948e3618abb2c4/node_modules/handnote-mcp/dist/server.js';
const fs:CheckFS = {
  async stat(p) {return {isFile:()=>p!==root,isDirectory:()=>p===root} as never;},
  async lstat() {return {isFile:()=>true,size:175185,nlink:1} as never;},
  async access(){}, async realpath(p){return p;},
  async readFile(){return new Uint8Array(175185);},
};
function fixture(t:TestContext) {
  const digest=Buffer.from('529b2f67605b8d02c3333b7595e3e2bdf903d223970b0e478e3b4482fe261903','hex');
  t.mock.method(crypto.subtle,'digest',async()=>Uint8Array.from(digest).buffer);
  const state={calls:0,lookups:0,killed:0,error:'',spoof:false,stall:false,wrongVersion:false};
  const spawn:Spawn = (exe,args,opts)=>{
    assert.equal(opts.shell,false);
    assert.equal(opts.windowsHide,true);
    assert.equal(opts.env.NODE_OPTIONS,undefined);
    assert.equal(opts.env.SECRET,undefined);
    assert.equal(opts.cwd,'/bin');
    const stdin=new PassThrough(),stdout=new PassThrough(),stderr=new PassThrough();
    const proc=Object.assign(new EventEmitter(),{stdin,stdout,stderr,exitCode:null as null|number,signalCode:null,
      kill(){state.killed++; return true;}});
    const close=()=>{proc.exitCode=0;proc.emit('close',0);};
    if (exe==='/bin/codex') {
      state.lookups++;
      assert.deepEqual(args,['mcp','get','handnote','--json']);
      stdin.on('finish',()=>{
        stdout.write(JSON.stringify({enabled:true,transport:{command:state.spoof?'never-execute-me':'npx',args:registration}}));
        close();
      });
    } else {
      state.calls++;
      assert.equal(exe,'/bin/node');
      assert.deepEqual(args,[entry,'--vault',root]);
      let answered=false;
      const send=(id:number,result:unknown)=>stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n');
      stdin.on('data',data=>{
        const msg=JSON.parse(data.toString());
        switch (msg.method) {
          case 'initialize':
            if (!state.stall) queueMicrotask(()=>send(1,{serverInfo:{name:'handnote',version:state.wrongVersion?'0.2.0':'0.3.0'}}));
            break;
          case 'notifications/initialized': break;
          case 'tools/list':
            queueMicrotask(()=>send(2,{tools:['get_note_info','list_notes','render_page','get_page_overview','get_objects','render_region'].map(name=>({name}))}));
            break;
          case 'tools/call':
            assert.deepEqual(msg.params,{name:'list_notes',arguments:{limit:1,since:Number.MAX_SAFE_INTEGER}});
            stdout.write('{"jsonrpc":"2.0","method":"notifications/message"}\n');
            setTimeout(()=>{
              answered=true;
              send(3,{isError:!!state.error,content:[{type:'text',text:state.error||'{"total":0,"notes":[]}'}]});
            },10);
            break;
          default: assert.fail('Unexpected MCP method');
        }
      });
      stdin.on('finish',()=>{assert.ok(answered,'closed before list_notes completed');close();});
    }
    return proc;
  };
  const run=(signal=new AbortController().signal)=>probeConnection(fs,spawn,env,'Linux',root,root,registration,signal);
  return {run,state};
}

test('every click starts a new read-only exchange; errors never replay a green check',async t=>{
  const {run,state}=fixture(t);
  assert.equal(await run(),'edit');
  assert.equal(await run(),'edit');
  state.error='Request cancelled.';
  assert.equal(await run(),'cancelled');
  state.error='Access denied. private detail';
  assert.equal(await run(),'denied');
  state.error='';
  assert.equal(await run(),'edit');
  assert.deepEqual([state.calls,state.lookups,state.killed],[5,3,0]);
});

test('an untrusted configured command is never executed and old server versions fail',async t=>{
  const {run,state}=fixture(t);
  state.spoof=true;
  assert.equal(await run(),'config');
  state.wrongVersion=true;
  assert.equal(await run(),'handshake');
  assert.deepEqual([state.calls,state.lookups,state.killed],[2,1,1]);
});

test('changing the selection or closing the panel cancels a live probe',async t=>{
  const {run,state}=fixture(t);
  state.stall=true;
  const controller=new AbortController();
  const result=run(controller.signal);
  await new Promise(resolve=>setTimeout(resolve,10));
  controller.abort();
  assert.equal(await result,'cancelled');
  assert.equal(state.killed,1);
});

test('reject missing, linked, modified and vault-provided programs before launch',async()=>{
  let calls=0;
  const run=(files:CheckFS)=>probeConnection(files,()=>{calls++;throw Error();},env,'Linux',root,root,registration,new AbortController().signal);
  assert.equal(await run({...fs,async realpath(p){return p===entry?'':p;}}),'missing');
  assert.equal(await run({...fs,async realpath(p){return p==='/bin/node'?root+'/node':p;}}),'unsafe');
  assert.equal(await run({...fs,async lstat(p){return {...await fs.lstat(p),nlink:2};}}),'unsafe');
  assert.equal(await run(fs),'unsafe');
  assert.equal(calls,0);
});

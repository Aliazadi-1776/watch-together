// Standalone mode only ever writes to a new temporary SQLite database.
// The installer test also calls the HTTP checks for its own loopback fixture.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const secret=()=>randomBytes(20).toString('hex');
async function check(port,password,phase){
  const base='http://127.0.0.1:'+port+'/watch/';
  const headers={'Content-Type':'application/json',Origin:'http://localhost:'+port};
  async function api(endpoint,method='GET',body,status=200){
    const res=await fetch(base+'api/'+endpoint,{method,headers,body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
    assert.equal(res.status,status,method+' '+endpoint+' returned '+res.status);
    if(endpoint==='login' && status===200) headers.Cookie=res.headers.get('set-cookie').split(';')[0];
    return res.json();
  }
  assert.equal((await api('health')).ok,true);
  for(const path of ['','admin','pwa/manifest.webmanifest','sw.js']){
    const res=await fetch(base+path);
    assert.equal(res.status,200,path);
    if(path===''){
      assert.match(res.headers.get('permissions-policy') ?? '', /display-capture=\(self\)/);
      assert.match(await res.text(),/\/watch\/assets\//);
    }
  }
  assert.equal((await api('login','POST',{username:'admin',password})).user.role,'admin');
  assert.match(headers.Cookie,/^watch_sid=[a-f0-9]{64}$/);
  const settings=await api('admin/settings');
  const label='اتاق سینما';
  if(phase==='first'){
    assert.equal((await api('admin/overview')).totalUsers,1);
    const member={username:'reader',displayName:'کاربر آزمایشی',password:secret()};
    const result=await api('admin/users','POST',member,201);
    assert.equal(result.displayName,member.displayName);
    assert.equal(result.role,'member');
    assert.ok(!result.passwordHash);
    await api('admin/users','POST',member,409);
    assert.equal((await api('admin/users/'+result.id,'PATCH',{enabled:false,displayName:'عضو'})).enabled,false);
    await api('login','POST',{username:member.username,password:member.password},401);
    delete settings.turnConfigured;
    await api('admin/settings','PUT',{...settings,name:label});
  }else{
    assert.equal(settings.name,label);
    const users=await api('admin/users');
    assert.equal(users.length,2);
    const member=users.find(user=>user.username==='reader');
    assert.equal(member.enabled,false);
    assert.equal(member.displayName,'عضو');
    await api('admin/users/'+member.id,'DELETE',{});
    assert.equal((await api('admin/overview')).totalUsers,1);
  }
  await api('logout','POST',{});
  assert.equal((await api('session')).user,null);
}

if (process.argv[2]==='--fixture'){
  let data='';
  for await (const part of process.stdin) data+=part;
  const {port,password,phase}=JSON.parse(data);
  assert.ok(Number.isInteger(port) && port>=1024 && port<=65535 && ['first','resume'].includes(phase));
  await check(port,password,phase);
}else{
  const dir=await mkdtemp(join(tmpdir(),'watch-qa-'));
  const server=createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  await new Promise(resolve=>server.close(resolve));
  const env={PATH:process.env.PATH,WATCH_DB:'sqlite',WATCH_SQLITE_FILE:join(dir,'test.sqlite'),
    WATCH_HISTORY_DIR:dir,HOST:'127.0.0.1',PORT:String(port),PUBLIC_ORIGIN:'http://localhost:'+port};
  const password=secret();
  const cli=(...args)=>execFileSync(process.execPath,['backend/dist/cli.js',...args],{env,input:password+'\n',encoding:'utf8'}).trim();
  try{
    assert.equal(cli('admin-status'),'empty');
    cli('bootstrap','admin','آزمون');
    for(const phase of ['first','resume']){
      assert.equal(cli('admin-status'),'present');
      cli('bootstrap','another','Ignored');
      const app=spawn(process.execPath,['backend/dist/main.js'],{env,stdio:['ignore','inherit','inherit']});
      try{
        for(let i=0;i<100;i++){
          if(app.exitCode!=null) throw Error('Server exited');
          if(await fetch('http://127.0.0.1:'+port+'/watch/api/health').then(r=>r.ok,()=>false)) break;
          await delay(100);
        }
        await check(port,password,phase);
      }finally{
        if(app.exitCode===null){
          const closed=once(app,'exit');
          app.kill('SIGTERM');
          await closed;
        }
      }
    }
    console.log('SQLite fresh installation, login, account changes, settings and restart passed.');
  }finally{await rm(dir,{recursive:true,force:true});}
}

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {syncBuiltinESMExports} from 'node:module';
import http,{request as httpRequest} from 'node:http';
import https,{request as httpsRequest} from 'node:https';
import dns,{lookup} from 'node:dns/promises';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {upstream} from '../dist/media-reader.js';
import {ccloudMediaLink} from '../dist/ccloud-media.js';

test('offline origin reader pins each hop, preserves signed query and validates bytes before decoding',async t=>{
  // No network or public name resolution. All requests terminate in these streams.
  const calls=[];
  const responses=[];
  const fake=(options,accept)=>{
    calls.push(options);
    const request=new EventEmitter();
    request.end=()=>{
      const {statusCode,headers,body}=responses.shift();
      accept(Object.assign(Readable.from(body?[Buffer.from(body)]:[]),{statusCode,headers}));
    };
    return request;
  };
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports()});
  t.mock.method(dns,'lookup',async host=>({address:host==='locked.example'?'10.10.0.5':'8.8.8.8',family:4}));
  t.mock.method(https,'request',fake);
  t.mock.method(http,'request',fake);
  syncBuiltinESMExports();
  assert.equal(lookup,dns.lookup);
  assert.equal(httpRequest,http.request);
  assert.equal(httpsRequest,https.request);

  const stop=new AbortController();
  const read=upstream('https://media.example/file.mp4?token=example');
  const ok={statusCode:206,headers:{'content-type':'video/mp4','content-range':'bytes 5-8/9'},body:'abcd'};
  responses.push({statusCode:302,headers:{location:'https://cdn.example/video?a=3'}},ok);
  assert.deepEqual(await read(5,10,stop.signal),{data:Buffer.from('abcd'),size:9});
  assert.equal(calls[0].hostname,'8.8.8.8');
  assert.equal(calls[0].path,'/file.mp4?token=example');
  assert.deepEqual(calls[1].headers,{Host:'cdn.example',Range:'bytes=5-10','Accept-Encoding':'identity'});
  assert.equal(calls[1].servername,'cdn.example');
  assert.equal(calls[1].path,'/video?a=3');
  responses.push({statusCode:301,headers:{location:'https://locked.example/clip'}});
  await assert.rejects(read(5,10,stop.signal),/origin_unavailable/);
  assert.equal(calls.length,3);
  for(const response of [{...ok,statusCode:200},{...ok,body:'abc'},{...ok,body:'abcde'},
    {...ok,headers:{...ok.headers,'content-type':'text/html'}},
    {...ok,headers:{...ok.headers,'content-range':'bytes 0-3/9'}},
    {statusCode:307,headers:{location:'http://cdn.example/unsafe'}}]){
    responses.push(response);
    await assert.rejects(read(5,10,stop.signal));
  }
  const signed=ccloudMediaLink('http://abc.dlserver9090.info/path/clip.mkv');
  responses.push({...ok,headers:{...ok.headers,'content-type':'application/octet-stream'}});
  assert.equal((await upstream(signed)(5,10,stop.signal)).size,9);
  assert.equal(calls.at(-1).headers.Host,'abc.dlserver9090.info');
  assert.equal(calls.at(-1).path,'/path/clip.mkv');
  stop.abort();
  await assert.rejects(read(5,10,stop.signal),{name:'AbortError'});
  assert.equal(responses.length,0);
});

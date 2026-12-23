import test from 'node:test';
import assert from 'node:assert/strict';
import { completedFile, prepareFile } from '../assets/youtube-save.js';
import handler from '../api/youtube-job.js';

test('Turnstile validates the action and hostname before creating a job', async t => {
  process.env.TURNSTILE_SITE_KEY = 'public-test';
  process.env.TURNSTILE_SECRET_KEY = 'private-test';
  t.after(() => {
    delete process.env.TURNSTILE_SITE_KEY;
    delete process.env.TURNSTILE_SECRET_KEY;
  });
  const host = 'clipharbor.maadhuapps.tech';
  const req = {headers:{host},method:'POST',body:{format:'video', quality:'720p',
    url:'https://www.youtube.com/watch?v=LpXSjf0qD74'}};
  const res = {setHeader(){},status(code){this.code=code;return this;},json(data){return data;}};
  let verifiedHost = 'another.example';
  let jobs = 0;
  t.mock.method(globalThis,'fetch',async (url, options) => {
    if (url.includes('siteverify')) {
      assert.equal(options.body.get('secret'),'private-test');
      return Response.json({success:true,hostname:verifiedHost,action:'youtube_save'});
    }
    jobs++;
    assert.ok(!options.body.includes('private-test'));
    return Response.json({success:true,data:{downloadId:'test-123456'}});
  });
  assert.deepEqual(await handler({...req,method:'GET'},res),{siteKey:'public-test'});
  await handler(req,res);
  assert.equal(res.code,403);
  req.body.token='test-token';
  await handler(req,res);
  assert.equal(res.code,403);
  assert.equal(jobs,0);
  verifiedHost=host;
  await handler(req,res);
  assert.equal(res.code,200);
  assert.equal(jobs,1);
  req.body.browserFirst = true;
  assert.deepEqual(await handler(req,res), {success:true,data:{browserJob:true}});
  assert.equal(jobs,1);
  req.body.token = '';
  await handler(req,res);
  assert.equal(res.code,403);
});

const id = 'job-123456';
const href = 'https://save.brianrianrehan.com/api/download/' + id + '/file?token=example';
const ready = {status:'completed', sizeBytes:49205616, fileAvailable:true, downloadUrl:href};

test('verified fallback creates one browser job without forwarding the Cloudflare token', async t => {
  t.mock.method(globalThis,'setTimeout', fn => { queueMicrotask(fn); });
  const calls = [];
  t.mock.method(globalThis,'fetch',async (url, options) => {
    calls.push(url);
    if (url === '/api/youtube-job') {
      assert.equal(JSON.parse(options.body).token, 'token-test');
      return Response.json({success:true,data:{browserJob:true}});
    }
    if (options.method === 'POST') {
      assert.ok(!options.body.includes('token-test'));
      return Response.json({success:true,data:{downloadId:id}});
    }
    return Response.json({success:true,data:ready});
  });
  const file = await prepareFile('f7gmSKgWknM','video','720p',()=>{},()=>true,'token-test');
  assert.equal(file.href,href);
  assert.equal(calls.length,3);
});

test('never start a download for an empty, unfinished or unavailable job', () => {
  for (const change of [{sizeBytes:0},{sizeBytes:undefined},{status:'converting'},{fileAvailable:false},
    {downloadUrl:href.split('?')[0]}, {downloadUrl:href.replace(id, 'another')},
    {downloadUrl:href.replace('save.brianrianrehan.com','invalid.example')}]) {
    assert.equal(completedFile({...ready,...change}, id), null);
  }
  assert.deepEqual(completedFile(ready, id), {href,bytes:49205616});
});

for (const type of ['audio','video']) {
  test('YouTube ' + type + ' waits for the completed file', async t => {
    t.mock.method(globalThis,'setTimeout', fn => { queueMicrotask(fn); });
    const jobs = [{downloadId:id}, {...ready,status:'converting'}, ready];
    t.mock.method(globalThis,'fetch',async (url, options) => {
      if (options.method === 'POST') {
        const body = JSON.parse(options.body);
        assert.equal(body.url,'https://www.youtube.com/watch?v=LpXSjf0qD74');
        assert.equal(body.outputFormat,type === 'video' ? 'mp4' : 'mp3');
        assert.equal(body.quality,type === 'video' ? '720p' : undefined);
      } else assert.ok(url.endsWith('/' + id));
      return Response.json({success:true, data:jobs.shift()});
    });
    const file = await prepareFile('LpXSjf0qD74', type, '720p', () => {}, () => true);
    assert.equal(jobs.length,0);
    assert.equal(file.href,href);
  });
}

test('a temporary widget failure can recover without losing the waiting download', async t => {
  const {verificationToken} = await import('../assets/youtube-save.js?check=retry');
  t.mock.method(globalThis, 'fetch', async () => Response.json({siteKey:'test'}));
  let removed = false;
  globalThis.window = {turnstile:{
    render(container, settings) {
      settings['error-callback']('300001');
      queueMicrotask(() => settings.callback('recovered'));
      return 1;
    },
    remove(){removed = true;}
  }};
  t.after(() => {delete globalThis.window;});
  assert.equal(await verificationToken({},()=>{},()=>true),'recovered');
  assert.ok(removed);
});

test('an expired challenge releases the widget for the next Save', async t => {
  const {verificationToken} = await import('../assets/youtube-save.js?check=expire');
  t.mock.method(globalThis, 'fetch', async () => Response.json({siteKey:'test'}));
  let attempt = 0;
  globalThis.window = {turnstile:{
    render(container, settings) {
      if (++attempt === 1) settings['timeout-callback']();
      else settings.callback('fresh');
      return attempt;
    }, remove(){}
  }};
  t.after(() => {delete globalThis.window;});
  await assert.rejects(verificationToken({},()=>{},()=>true),/expired/);
  assert.equal(await verificationToken({},()=>{},()=>true),'fresh');
});

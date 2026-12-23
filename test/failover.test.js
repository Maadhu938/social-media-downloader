import test from 'node:test';
import assert from 'node:assert/strict';

const primary = 'https://primary.example';
const secondary = 'https://secondary.example';
process.env.YTDLP_BACKEND_URL = primary;
process.env.YTDLP_BACKEND_URL_2 = secondary;
process.env.RAPIDAPI_KEY = 'local-test';
process.env.RAPIDAPI_HOST = 'test.p.rapidapi.com';

const urls = {
  youtube: 'https://youtu.be/_biL-Rm6H-Y',
  instagram: 'https://www.instagram.com/reel/example/',
  facebook: 'https://www.facebook.com/watch/?v=123456789',
  pinterest: 'https://www.pinterest.com/pin/123456789/',
  tiktok: 'https://www.tiktok.com/@creator/video/123456789',
  twitter: 'https://x.com/creator/status/123456789'
};

let moduleId = 0;
async function setup(t, respond) {
  // Start with a cold serverless instance so every case exercises the primary.
  const { default: handler } = await import('../api/download.js?test=' + (++moduleId));
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const u = new URL(url);
    const source = u.origin === primary ? 'primary' : u.origin === secondary ? 'secondary'
      : u.hostname.endsWith('.rapidapi.com') ? 'rapid' : 'native';
    calls.push(source + (u.pathname === '/health' ? '-health' : ''));
    return respond(source, u, opts);
  });
  return {calls, run: (url, platform, retry=false) => handler({method:'POST', body:{url, platform, retry}}, {
    setHeader() {}, status() { return this; }, json(result) { return result; }
  })};
}

const rejected = () => Response.json({detail:'Temporarily offline'}, {status:503});
const cdn = 'https://r1.googlevideo.com/videoplayback?sig=foo%2Fbar%26baz&';
const video = cdn + 'itag=134&mime=video%2Fmp4';
const audio = cdn + 'itag=140&mime=audio%2Fmp4';
const sample = {success:true, data:{id:'clip', downloadOptions:[
  {type:'video', quality:'360p', url:video, hasAudio:false},
  {type:'audio', quality:'129kbps', url:audio, format:'m4a'}
]}};

for (const [name, url] of Object.entries(urls)) {
  for (const mode of ['auto',name]) {
    test(name + ' in ' + mode + ' mode uses the right order and recovers from primary 503', async t => {
      const {calls,run} = await setup(t, source => {
        if (source === 'native' || source === 'primary') return rejected();
        if (source === 'rapid') return Response.json({success:true,data:{medias:[{url:'bad'}]},medias:[{url:'bad'}]});
        if (name === 'youtube') return Response.json(sample);
        return Response.json({success:true,data:{id:'clip',downloadOptions:[
          {url:'https://media.fbcdn.net/demo.mp4',format:'mp4'}
        ]}});
      });
      const result = await run(url,mode);
      assert.equal(result.success,true);
      assert.equal(result.data.platform,name);
      const route = calls.filter(c => !c.includes('health'));
      assert.deepEqual(route, [...(name === 'instagram' ? ['native','native'] : []),
        ...(name === 'youtube' ? [] : ['rapid']), 'primary','secondary']);
      const track = result.data.downloadOptions.find(o => o.type === 'audio');
      assert.equal(new URL(track.proxyUrl).origin,secondary);
      assert.equal(track.fallbackBackend,primary);
      if(name === 'youtube') {
        const mux = new URL(result.data.downloadOptions[0].url);
        assert.equal(mux.origin,secondary);
        assert.equal(mux.searchParams.get('audio_url'),audio);
      }
    });
  }
}

test('a warm instance switches back when the secondary goes offline', async t => {
  let online = 'secondary';
  const {run, calls} = await setup(t, source => source === online ? Response.json(sample) : rejected());
  const first = await run(urls.youtube, 'auto');
  assert.equal(new URL(first.data.previewMuxUrl).origin, secondary);
  online = 'primary';
  const second = await run(urls.youtube, 'youtube');
  assert.deepEqual(calls.filter(c => c !== 'rapid'), ['primary', 'secondary', 'secondary', 'primary']);
  assert.equal(new URL(second.data.previewMuxUrl).origin, primary);
  for (const option of second.data.downloadOptions) {
    assert.equal(new URL(option.proxyUrl).origin, primary);
    assert.equal(option.fallbackBackend, secondary);
  }
});

test('Instagram can use RapidAPI before yt-dlp in both modes', async t => {
  const {run, calls} = await setup(t, (source, u) => {
    if (source === 'native') return rejected();
    if (source === 'rapid') return Response.json({success:true, data:{
      medias:[{type:'video', url:'https://cdn.cdninstagram.com/reel.mp4'}]
    }});
    return u.pathname === '/health' ? Response.json({has_ffmpeg:true}) : rejected();
  });
  for (const mode of ['auto', 'instagram']) {
    const result = await run(urls.instagram + '?test=rapid', mode);
    assert.equal(result.data.videoUrl, 'https://cdn.cdninstagram.com/reel.mp4');
  }
  assert.deepEqual(calls, ['native','native','rapid','primary-health','native','native']);
});

test('RapidAPI split streams keep the original signature, prefer AVC and AAC and deduplicate DRC tracks', async t => {
  const {calls,run} = await setup(t, source => {
    if (source === 'primary') return rejected();
    if (source === 'secondary') return Response.json({has_ffmpeg:true});
    return Response.json({medias:[
      {quality:'360p',url:cdn+'itag=243&mime=video%2Fwebm',type:'video'},
      {quality:'360p',url:video,type:'video'},
      {quality:'129kbps',url:audio,type:'audio',extension:'mp4'},
      {quality:'129kbps',url:audio+'&xtags=drc%3D1',type:'audio',extension:'m4a'},
      {quality:'108kbps',url:cdn+'itag=251&mime=audio%2Fwebm',type:'audio',extension:'opus'}
    ]});
  });
  for(const mode of ['auto','youtube']){
    const {data} = await run(urls.youtube,mode);
    assert.equal(data.id,'_biL-Rm6H-Y');
    assert.equal(data.videoUrl,video);
    assert.equal(data.previewAudioUrl,audio);
    assert.equal(data.externalTracks,true);
    assert.deepEqual(data.downloadOptions.map(o=>o.format),['mp4','m4a','webm','mp3']);
    const [v,a]=data.downloadOptions;
    const mux = new URL(v.proxyUrl);
    assert.equal(mux.origin,secondary);
    assert.equal(mux.searchParams.get('require_audio'),'1');
    assert.equal(mux.searchParams.get('video_url'),video);
    assert.equal(mux.searchParams.get('audio_url'),audio);
    assert.equal(new URL(a.proxyUrl).searchParams.get('url'),audio);
    assert.match(a.alternateUrl,/^\/api\/proxy/);
  }
  assert.deepEqual(calls, ['primary','secondary','rapid','primary-health','secondary-health','secondary','primary']);
});

test('early Instagram success selects a healthy audio processor without trying yt-dlp', async t => {
  const {run,calls}=await setup(t,(source,u)=>{
    if(source==='native')return Response.json({items:[{video_versions:[{url:'https://cdn.cdninstagram.com/test.mp4',height:640}]}]});
    if(source==='primary')return rejected();
    return Response.json({has_ffmpeg:true});
  });
  const {data}=await run(urls.instagram,'auto');
  assert.deepEqual(calls,['native','primary-health','secondary-health']);
  assert.equal(new URL(data.downloadOptions.find(o=>o.type==='audio').proxyUrl).origin,secondary);
});

test('when both backends fail, Facebook can still use its native extractor', async t => {
  const {run,calls}=await setup(t,source=>source==='native'
    ? new Response('<meta property="og:video" content="https://v.fbcdn.net/clip.mp4">') : rejected());
  const {data}=await run(urls.facebook,'facebook');
  assert.equal(data.videoUrl,'https://v.fbcdn.net/clip.mp4');
  assert.deepEqual(calls.slice(0,4),['rapid','primary','secondary','native']);
});

test('unusable 200 responses cannot prevent the second backend from answering', async t => {
  const {run,calls}=await setup(t,source=>source==='primary'
    ? Response.json({success:true,data:{downloadOptions:[{url:video,type:'video',hasAudio:false}]}})
    : Response.json(sample));
  assert.ok((await run('https://youtu.be/LpXSjf0qD74','youtube')).success);
  assert.deepEqual(calls,['primary','secondary']);
});

test('a platform mismatch fails before contacting providers', async t => {
  const {run,calls}=await setup(t,rejected);
  assert.equal((await run(urls.instagram,'youtube')).success,false);
  assert.deepEqual(calls,[]);
});

test('temporary empty results can be retried and nested provider responses are accepted', async t => {
  let online = false;
  const {run} = await setup(t, source => source === 'rapid' && online
    ? Response.json({data:{medias:[{url:'https://video.twimg.com/test.mp4',type:'video'}]}})
    : rejected());
  const url = urls.twitter + '?retry=test';
  assert.equal((await run(url,'auto')).retryable,true);
  online = true;
  assert.equal((await run(url,'twitter',true)).data.videoUrl,'https://video.twimg.com/test.mp4');
});

test('private responses do not trigger automatic retries', async t => {
  const {run} = await setup(t, source => source === 'rapid' ? rejected()
    : Response.json({detail:'Private account'}, {status:400}));
  const response = await run(urls.twitter + '?private=test','auto');
  assert.equal(response.success,false);
  assert.equal(response.retryable,false);
});

test('slow YouTube extraction allows a usable backup before Render finishes', async t => {
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  const {run, calls} = await setup(t, (source, u) => {
    if (u.pathname === '/health') return Response.json({has_ffmpeg:true});
    if (source !== 'rapid') return slow;
    return Response.json({medias:[
      {type:'video', quality:'2160p', url:cdn+'itag=401&mime=video%2Fmp4'},
      {type:'audio', quality:'129kbps', url:audio, extension:'m4a'}
    ]});
  });
  const watchdog = setTimeout(() => release(rejected()), 5000);
  try {
    const result = await run('https://youtu.be/f7gmSKgWknM', 'auto');
    assert.equal(result.data.downloadOptions[0].quality, '2160p');
    assert.equal(new URL(result.data.downloadOptions[0].proxyUrl).searchParams.get('audio_url'), audio);
    assert.deepEqual(calls, ['primary','rapid','primary-health']);
  } finally {
    clearTimeout(watchdog);
    release(Response.json(sample));
  }
});

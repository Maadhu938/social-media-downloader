import test from 'node:test';
import assert from 'node:assert/strict';
import { detectPlatform, prepareDownloads, sanitizeError } from '../api/download.js';
import { getYouTubeMedia } from '../api/youtube.js';
import proxy from '../api/proxy.js';
import { Writable } from 'node:stream';
import { once } from 'node:events';

const signed = 'https://cdn.cdninstagram.com/video.mp4?sig=a%2Fb%26c%3D&x=2';

test('old video links labeled audio are replaced with a real extraction request', () => {
  const { downloadOptions } = prepareDownloads({ id: 'test', downloadOptions: [
    { url: signed, format: 'mp4', label: 'HD Video (Audio Included)' },
    { url: signed, format: 'mp4', label: 'Audio Track (Original Sound)' },
    { url: signed, format: 'mp3', label: 'Audio Track (MP3)' }
  ] }, 'instagram');
  assert.deepEqual(downloadOptions.map(o => o.type), ['video', 'audio']);
  const audio = downloadOptions[1];
  assert.equal(audio.label, 'Audio Only');
  assert.equal(audio.format, 'mp3');
  assert.equal(new URL(audio.proxyUrl).pathname, '/audio');
  assert.equal(new URL(audio.proxyUrl).searchParams.get('url'), signed);
});

test('silent videos and images do not acquire an audio option', () => {
  for (const opt of [{ format: 'mp4', hasAudio: false }, { format: 'jpg' }]) {
    const result = prepareDownloads({ downloadOptions: [{ url: signed, ...opt }] }, 'instagram');
    assert.equal(result.downloadOptions.length, 1);
    assert.notEqual(result.downloadOptions[0].type, 'audio');
  }
});

test('standalone YouTube audio keeps its real container and bitrate', async t => {
  for (const [mimeType, ext] of [['audio/mp4; codecs="mp4a.40.2"', 'm4a'], ['audio/webm; codecs="opus"', 'webm']]) {
    t.mock.method(globalThis, 'fetch', async () => Response.json({
      streamingData: { adaptiveFormats: [
        { mimeType: 'video/mp4', url: 'https://v.googlevideo.com/video', height: 720 },
        { mimeType, url: 'https://v.googlevideo.com/audio', bitrate: 160000 }
      ] }
    }));
    const media = await getYouTubeMedia('https://youtu.be/jNQXAC9IVRw');
    const [video, audio] = prepareDownloads(media, 'youtube').downloadOptions;
    assert.match(video.proxyUrl, /\/mux\?/);
    assert.equal(audio.label, 'Audio Only');
    assert.equal(audio.quality, '160 kbps');
    assert.equal(audio.format, ext);
    assert.ok(audio.filename.endsWith('.' + ext));
    t.mock.restoreAll();
  }
});

test('proxy preserves signed parameters and the audio MIME type', async t => {
  let requested;
  t.mock.method(globalThis, 'fetch', async url => {
    requested = url;
    return new Response(new Uint8Array([1, 2]));
  });
  const res = new Writable({ write(chunk, enc, done) { done(); } });
  const headers = {};
  res.setHeader = (key, value) => { headers[key] = value; };
  const finished = once(res, 'finish');
  await proxy({ method: 'GET', query: { url: signed, filename: 'track_audio.m4a' } }, res);
  await finished;
  assert.equal(requested, signed);
  assert.equal(headers['Content-Type'], 'audio/mp4');
  assert.match(headers['Content-Disposition'], /track_audio\.m4a/);
});

import { instagramLink, instagramItems, getInstagramMedia, buildInstagramCookieHeader, resolveInstagramUrl } from '../api/instagram.js';
import { fetchFromRapidApi } from '../api/rapidapi.js';

test('YouTube videos must use a required audio map even if a fallback claims sound', () => {
  const url = 'https://v.googlevideo.com/watch';
  const media = prepareDownloads({downloadOptions: [
    {url, format:'mp4', label:'360p Video'},
    {url:url + '2', format:'mp4', hasAudio:false}
  ]}, 'youtube');
  const videos = media.downloadOptions.filter(o => o.type === 'video');
  assert.equal(videos.length, 1);
  assert.equal(new URL(videos[0].proxyUrl).searchParams.get('require_audio'), '1');
  assert.equal(new URL(videos[0].proxyUrl).pathname, '/mux');
  assert.equal(videos[0].url, videos[0].proxyUrl);
});

const photo = {media_type:1, image_versions2:{candidates:[
  {url:'https://cdn.cdninstagram.com/thumb.jpg',width:150,height:100},
  {url:'https://cdn.cdninstagram.com/photo.jpg',width:1500,height:1000}
]}};

test('Instagram carousel preserves order, largest photos and per-clip audio', () => {
  const link = instagramLink('https://www.instagram.com/p/abc123/?img_index=2');
  const post = instagramItems({carousel_media:[photo,{video_versions:[{url:signed,height:720}]},photo]},link);
  const {items} = prepareDownloads(post,'instagram');
  assert.deepEqual(items.map(i => i.downloadOptions.map(o=>o.type)), [['image'],['video','audio'],['image']]);
  assert.match(items[0].downloadOptions[0].url, /photo\.jpg/);
  assert.notEqual(items[0].downloadOptions[0].filename,items[2].downloadOptions[0].filename);
});

test('a direct Story link uses the precise numeric ID and supports still images', async t => {
  const url = 'https://www.instagram.com/stories/creator.name/1234567890123456789/?igsh=abcd';
  let requested;
  t.mock.method(globalThis,'fetch',async endpoint => {
    requested = endpoint;
    return Response.json({items:[{...photo,user:{username:'creator.name'}}]});
  });
  const item = await getInstagramMedia(url);
  assert.match(requested, /\/1234567890123456789\/info\//);
  assert.equal(item.downloadOptions[0].type,'image');
  assert.equal(instagramLink('https://instagram.com/stories/creator/'),null);
  assert.equal(instagramItems({...photo,expiring_at:1},instagramLink(url)),null);
  assert.equal(instagramItems({...photo,user:{is_private:true}},instagramLink(url)),null);
});

test('YouTube audio enforcement follows the host regardless of the query string', () => {
  assert.equal(detectPlatform('https://m.youtube.com/watch?v=abc&ref=instagram.com'), 'youtube');
  assert.equal(detectPlatform('youtu.be/abc?ref=facebook.com'), 'youtube');
  assert.equal(detectPlatform('https://www.pinterest.co.uk/pin/123'), 'pinterest');
  assert.equal(detectPlatform('https://example.org/?ref=youtube.com'), null);
  assert.equal(detectPlatform('https://notyoutube.com/watch?v=abc'), null);
});

test('sanitizeError never leaks cookies, session IDs, tokens, or temp paths', () => {
  const fakeSecret = '34807193816%3AFAKE_SECRET_VALUE%3A19';
  const cases = [
    `ERROR: invalid Netscape format cookies file '/tmp/cookies.txt': 'instagram.com\\tTRUE\\t/\\tTRUE\\t1829411986\\tsessionid\\t${fakeSecret}'`,
    `Header error: sessionid=${fakeSecret}`,
    'Authorization: Bearer super_secret_bearer_value',
    'Failed calling https://cdn.example.com/clip?sig=super_secret_sig&token=abc'
  ];
  for (const input of cases) {
    const out = sanitizeError(input);
    assert.ok(!out.includes(fakeSecret));
    assert.ok(!out.includes('super_secret'));
    assert.ok(!out.includes('/tmp/cookies.txt'));
    assert.ok(!/sessionid|bearer|sig=/i.test(out));
  }
});

test('buildInstagramCookieHeader parses Netscape, escaped, JSON, key-value, and bare session tokens safely', () => {
  const token = 'fake_ig_token_12345';
  assert.equal(buildInstagramCookieHeader(token), `sessionid=${token}`);
  assert.equal(buildInstagramCookieHeader(`sessionid=${token}; ds_user_id=99; Path=/; Secure`), `sessionid=${token}; ds_user_id=99`);
  assert.equal(buildInstagramCookieHeader(`instagram.com\\tTRUE\\t/\\tTRUE\\t1829411986\\tsessionid\\t${token}`), `sessionid=${token}`);
  assert.equal(buildInstagramCookieHeader(`#HttpOnly_.instagram.com\tTRUE\t/\tTRUE\t1829411986\tsessionid\t${token}\n.youtube.com\tTRUE\t/\tTRUE\t1829411986\tSID\tyt_secret`), `sessionid=${token}`);
  assert.equal(buildInstagramCookieHeader(JSON.stringify([
    { domain: '.instagram.com', name: 'sessionid', value: token },
    { domain: '.youtube.com', name: 'SID', value: 'yt_secret' }
  ])), `sessionid=${token}`);
});

test('prepareDownloads maps YouTube AAC itags 140/141 to m4a and Opus itag 251 to webm', () => {
  const m4a = prepareDownloads({ id: 'yt1', downloadOptions: [
    { url: 'https://r1.googlevideo.com/videoplayback?itag=140', format: 'mp4', label: 'HD Video' }
  ] }, 'instagram').downloadOptions.find(o => o.type === 'audio');
  assert.equal(m4a.format, 'm4a');

  const webm = prepareDownloads({ id: 'yt2', downloadOptions: [
    { url: 'https://r1.googlevideo.com/videoplayback?itag=251', format: 'mp4', label: 'HD Video' }
  ] }, 'instagram').downloadOptions.find(o => o.type === 'audio');
  assert.equal(webm.format, 'webm');
});

test('only known combined MP4 skips muxing, with original audio and MP3 available', () => {
  const root = 'https://v.googlevideo.com/videoplayback?itag=';
  const {downloadOptions} = prepareDownloads({id:'abc', downloadOptions:[
    {type:'video',url:root+'18',quality:'360p',format:'mp4'},
    {type:'video',url:root+'137',quality:'1080p',format:'mp4',hasAudio:true},
    {type:'audio',url:root+'140&mime=audio%2Fmp4',format:'m4a'}
  ]}, 'youtube');
  const [fast, hd, audio, mp3] = downloadOptions;
  assert.equal(fast.instant,true);
  assert.equal(new URL(fast.proxyUrl).pathname,'/stream');
  assert.equal(new URL(hd.proxyUrl).searchParams.get('audio_url'),audio.url);
  assert.equal(new URL(mp3.proxyUrl).pathname,'/audio');
  assert.equal(new URL(mp3.proxyUrl).searchParams.get('url'),audio.url);
  assert.equal(mp3.format,'mp3');
});

test('instagramLink handles _userId suffix, story_media_id, and ignores unresolved /share tokens', () => {
  assert.deepEqual(
    instagramLink('https://m.instagram.com/stories/creator.name/1234567890123456789_987654321/'),
    { kind: 'story', id: '1234567890123456789', username: 'creator.name' }
  );
  assert.deepEqual(
    instagramLink('https://www.instagram.com/stories/creator.name/?story_media_id=1234567890123456789_111'),
    { kind: 'story', id: '1234567890123456789', username: 'creator.name' }
  );
  assert.equal(instagramLink('https://www.instagram.com/share/reel/AbCdEf123/'), null);
  assert.equal(instagramLink('https://www.instagram.com/share/p/AbCdEf123/'), null);
  assert.equal(instagramLink('https://www.instagram.com/stories/creator/'), null);
});

test('resolveInstagramUrl follows Instagram /share redirects and blocks off-domain redirects', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.includes('/share/p/token1')) {
      return new Response(null, { status: 302, headers: { Location: 'https://www.instagram.com/p/REAL123/' } });
    }
    return new Response(null, { status: 302, headers: { Location: 'https://evil.example/p/NOPE/' } });
  });
  assert.equal(await resolveInstagramUrl('https://www.instagram.com/share/p/token1/'), 'https://www.instagram.com/p/REAL123/');
  assert.equal(await resolveInstagramUrl('https://www.instagram.com/share/p/evil/'), 'https://www.instagram.com/share/p/evil/');
});

test('RapidAPI routes IG stories to all-in-one and falls back to all-in-one for /p/ posts', async t => {
  const prevKey = process.env.RAPIDAPI_KEY;
  const prevHost = process.env.RAPIDAPI_HOST;
  process.env.RAPIDAPI_KEY = 'local-test';
  process.env.RAPIDAPI_HOST = 'all.p.rapidapi.com';
  t.after(() => {
    if (prevKey === undefined) delete process.env.RAPIDAPI_KEY; else process.env.RAPIDAPI_KEY = prevKey;
    if (prevHost === undefined) delete process.env.RAPIDAPI_HOST; else process.env.RAPIDAPI_HOST = prevHost;
  });

  const called = [];
  t.mock.method(globalThis, 'fetch', async url => {
    called.push(new URL(url).hostname);
    if (url.includes('instagram-reels-downloader-api')) {
      return Response.json({ success: false, message: 'unsupported' });
    }
    return Response.json({ medias: [{ type: 'image', url: 'https://scontent.cdninstagram.com/photo.jpg' }] });
  });

  const story = await fetchFromRapidApi('https://www.instagram.com/stories/user/1234567890/', 'instagram');
  assert.equal(story.downloadOptions[0].type, 'image');
  assert.deepEqual(called, ['all.p.rapidapi.com']);

  called.length = 0;
  const post = await fetchFromRapidApi('https://www.instagram.com/p/AbCdEf/?igsh=123', 'instagram');
  assert.equal(post.downloadOptions[0].type, 'image');
  assert.deepEqual(called, ['instagram-reels-downloader-api.p.rapidapi.com', 'all.p.rapidapi.com']);
});

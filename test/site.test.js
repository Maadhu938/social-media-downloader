import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const posts = readdirSync(new URL('../blog/', import.meta.url)).filter(p => p.endsWith('.html'));
const pages = [...posts.map(p => 'blog/' + p), ...['index', 'about', 'contact', 'blog', 'dmca', 'privacy', 'terms'].map(p => p + '.html')];

test('ClipHarbor pages use the new icon, name and contact information', () => {
  for (const page of pages) {
    const html = read(page);
    assert.match(html, /<title>.*ClipHarbor.*<\/title>/, page);
    assert.match(html, /rel="icon" href="\/favicon.svg"/, page);
    assert.match(html, /id="logoLink"><img [^>]*src="\/favicon.svg"[^>]*>ClipHarbor/, page);
    assert.doesNotMatch(html, /aggregateRating|reviewCount|reference ticket|AllInOne|@savemanager\.|SaveManager(?!\.site|_theme)/i, page);
  }
  assert.match(read('contact.html'), /action="mailto:clipharbor.support@gmail.com"/);
});

test('every guide has artwork, an index entry and a sitemap entry', () => {
  const hub = read('blog.html');
  const sitemap = read('sitemap.xml');
  assert.equal(hub.match(/<ul class="journal-list">/g)?.length, 1);
  assert.equal(hub.match(/<li data-topic=/g)?.length, posts.length);
  for (const post of posts) {
    const slug = '/blog/' + post.slice(0, -5);
    const html = read('blog/' + post);
    const art = html.match(/<img class="article-art" alt="[^"]+" src="([^"]+)"/)?.[1];
    assert.ok(art && hub.includes('href="' + slug + '"><img src="' + art + '"'), slug);
    assert.equal(readFileSync(new URL('..' + art, import.meta.url)).toString('ascii', 8, 12), 'WEBP');
    assert.ok(sitemap.includes(slug + '</loc>'), slug);
    const article = JSON.parse(html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);
    assert.ok(article.image.endsWith(art), slug);
    assert.ok(article.mainEntityOfPage.endsWith(slug), slug);
  }
});

test('the structured FAQ matches the visible questions and answers', () => {
  const home = read('index.html');
  const schema = JSON.parse(home.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);
  const faq = schema['@graph'].find(entry => entry['@type'] === 'FAQPage');
  const expected = Array.from(home.matchAll(/<details><summary>(.*?)<\/summary>\s*<p>(.*?)<\/p>/g),
    ([, question, answer]) => [question, answer.replace(/<[^>]+>/g, '')]);
  assert.ok(expected.length);
  assert.deepEqual(faq.mainEntity.map(q => [q.name, q.acceptedAnswer.text]), expected);
});

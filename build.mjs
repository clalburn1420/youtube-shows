// Turns YouTube channels into shows with seasons and episodes for Nuvio and Stremio.
// state/<key>.json keeps every video oldest first and only ever grows at the end,
// so an episode keeps its number (and its watched mark) for good.
import fs from 'node:fs';
import path from 'node:path';

const cfg = JSON.parse(fs.readFileSync('shows.json', 'utf8'));
const SEASON = cfg.episodesPerSeason, FIRST = cfg.firstFill, OUT = 'dist';
const H = { 'User-Agent': 'Mozilla/5.0', 'Accept-Language': 'en-US', 'Content-Type': 'application/json' };
const today = new Date();

const walk = (o, f) => { if (o && typeof o === 'object') { f(o); for (const v of Object.values(o)) walk(v, f); } };
const text = o => typeof o === 'string' ? o : o?.simpleText ?? o?.content ?? o?.runs?.map(r => r.text).join('') ?? '';

function grab(data) {
  const videos = []; let next = null;
  walk(data, o => {
    const r = o.videoRenderer, l = o.lockupViewModel;
    if (r?.videoId) videos.push({ id: r.videoId, title: text(r.title), ago: text(r.publishedTimeText), len: text(r.lengthText) });
    if (l?.contentId && /VIDEO/.test(l.contentType || '')) {
      let len = '', ago = '';
      walk(l, x => {
        const b = x.thumbnailBadgeViewModel?.text; if (/^[\d:]+$/.test(b || '')) len = b;
        if (typeof x.content === 'string' && / ago$/.test(x.content)) ago = x.content;
      });
      videos.push({ id: l.contentId, title: text(l.metadata?.lockupMetadataViewModel?.title), ago, len });
    }
    // The first marker belongs to the video grid; later ones belong to side panels.
    if (o.continuationItemRenderer) walk(o.continuationItemRenderer, x => { next ??= x.continuationCommand?.token ?? null; });
  });
  // No length means a premiere or a live stream that has not finished.
  return { videos: videos.filter(v => v.len && v.ago), next };
}

// "13h ago", "2 days ago" give a real day. Months and years do not, so those stay without a date.
function day(ago) {
  const m = ago.match(/(\d+)\s*(s|m|h|d|w|sec|min|hour|day|week)\w*\s+ago/i);
  if (!m || /^\d+\s*mo/i.test(ago)) return null;
  const ms = { s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5 }[m[2][0].toLowerCase()];
  return new Date(today - m[1] * ms).toISOString().slice(0, 10);
}
const minutes = len => { const p = len.split(':').map(Number); return Math.max(1, Math.round(p.reduce((a, b) => a * 60 + b, 0) / 60)); };

async function update(show) {
  const file = `state/${show.key}.json`;
  const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { videos: [] };
  const known = new Set(old.videos.map(v => v.id));
  const res = await fetch(`https://www.youtube.com/channel/${show.channel}/videos`, { headers: H });
  const html = await res.text();
  const data = JSON.parse((html.match(/var ytInitialData = (\{.*?\});<\/script>/s) || [])[1] || 'null');
  const version = (html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/) || [])[1];
  if (!data || !version) throw new Error(`page not readable (http ${res.status})`);
  let { videos, next } = grab(data); const all = [...videos];
  if (!all.length) throw new Error('no videos on the page');
  while (next && (known.size ? !all.some(v => known.has(v.id)) : all.length < FIRST)) {
    const r = await fetch('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false', { method: 'POST', headers: H,
      body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: version, hl: 'en', gl: 'US' } }, continuation: next }) });
    if (!r.ok) throw new Error(`next page http ${r.status}`);
    const g = grab(await r.json()); if (!g.videos.length) break;
    all.push(...g.videos); next = g.next; await new Promise(r => setTimeout(r, 350));
  }
  const seen = new Set(known);
  const fresh = all.filter(v => !seen.has(v.id) && seen.add(v.id)).slice(0, known.size ? undefined : FIRST).reverse()
    .map(v => ({ id: v.id, title: v.title, min: minutes(v.len), date: day(v.ago) }));
  const meta = data.metadata?.channelMetadataRenderer;
  const banner = (JSON.stringify(data.header).match(/https:\/\/yt3\.googleusercontent\.com\/[^"]*?=w[12]\d{3}[^"]*/g) || []).at(-1);
  const state = { avatar: meta?.avatar?.thumbnails?.[0]?.url ?? old.avatar, banner: banner ?? old.banner, videos: [...old.videos, ...fresh] };
  fs.mkdirSync('state', { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state, null, 1));
  return fresh.length;
}

const put = (p, o) => { const f = path.join(OUT, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(o)); };

function write(show) {
  const s = JSON.parse(fs.readFileSync(`state/${show.key}.json`, 'utf8')), id = cfg.prefix + show.key;
  const videos = s.videos.map((v, i) => {
    const season = Math.floor(i / SEASON) + 1, episode = i % SEASON + 1, vid = `${id}:${season}:${episode}`;
    const streams = [{ name: 'YouTube', title: v.title, ytId: v.id }];
    // Nuvio asks for %3A. A web server decodes that to a colon, which Windows cannot store, so the local test skips these files.
    if (process.platform !== 'win32') put(`stream/series/${vid}.json`, { streams });
    return { id: vid, title: v.title, season, episode, runtime: `${v.min} min`, thumbnail: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`, ...(v.date && { released: `${v.date}T00:00:00.000Z` }), streams };
  });
  const card = { id, type: 'series', name: show.name, poster: s.avatar, posterShape: 'square', background: s.banner, description: show.description };
  put(`meta/series/${id}.json`, { meta: { ...card, videos, behaviorHints: { defaultVideoId: videos.at(-1).id } } });
  return card;
}

let failed = 0;
if (!process.argv.includes('--offline')) await Promise.all(cfg.shows.map(s => update(s).then(n => console.log(s.name, '+', n), e => { failed++; console.log(s.name, 'FAILED', e.message); })));
fs.rmSync(OUT, { recursive: true, force: true });
const cards = cfg.shows.map(write);
put('catalog/series/shows.json', { metas: cards });
put('manifest.json', { id: cfg.id, version: cfg.version, name: cfg.name, description: cfg.description, types: ['series'],
  resources: ['catalog', 'meta', 'stream'], idPrefixes: [cfg.prefix], catalogs: [{ type: 'series', id: 'shows', name: cfg.row }] });
// Old episodes stay online when YouTube cannot be read, but the run is marked failed so somebody is told.
if (failed) process.exitCode = 1;

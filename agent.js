#!/usr/bin/env node
'use strict';
/**
 * Nyhetsagent – GitHub Actions-versjon (synkronisert med _20)
 *
 * Påkrevde GitHub Secrets:
 *   BREVO_API_KEY       – API-nøkkel fra app.brevo.com (starter med xkeysib-)
 *   EMAIL_TO            – din e-postadresse
 *
 * Valgfrie secrets:
 *   BREVO_FROM_EMAIL    – verifisert avsenderadresse i Brevo (standard: EMAIL_TO)
 *   ANTHROPIC_KEY
 *   SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET
 *   ENABLED_FEEDS  – kommaseparert liste over feeder (standard: alle nyheter)
 */

const fs    = require('fs');
const path  = require('path');
const https = require('https');
const http  = require('http');

const MODE       = process.argv[2] || 'alerts';
const EMAIL_TO   = process.env.EMAIL_TO                || '';
const BREVO_API_KEY = process.env.BREVO_API_KEY        || '';
const EMAIL_FROM = process.env.BREVO_FROM_EMAIL        || EMAIL_TO;
const ANTHROPIC  = process.env.ANTHROPIC_KEY           || '';
const SPOTIFY_ID = process.env.SPOTIFY_CLIENT_ID       || '';
const SPOTIFY_SC = process.env.SPOTIFY_CLIENT_SECRET   || '';

const SENT_FILE = '/tmp/nyhetsagent_sent.json';
const LAST_FILE = '/tmp/nyhetsagent_last_email.json';

function loadSent() {
  try {
    if (fs.existsSync(SENT_FILE)) {
      const d = JSON.parse(fs.readFileSync(SENT_FILE, 'utf-8'));
      const cut = Date.now() - 7 * 24 * 60 * 60 * 1000;
      return Object.fromEntries(Object.entries(d).filter(([, t]) => t > cut));
    }
  } catch (e) {}
  return {};
}
function saveSent(d) { fs.writeFileSync(SENT_FILE, JSON.stringify(d, null, 2)); }

// ── Feeds ─────────────────────────────────────────────────────────────────────

const FEEDS = [
  { name:'NRK',             url:'https://www.nrk.no/nyheter/siste.rss',                                           cat:'nyheter' },
  { name:'Aftenposten',     url:'https://www.aftenposten.no/rss',                                                  cat:'nyheter' },
  { name:'VG',              url:'https://www.vg.no/rss/feed/',                                                     cat:'nyheter' },
  { name:'TV2',             url:'https://www.tv2.no/rss/nyheter',                                                  cat:'nyheter' },
  { name:'E24',             url:'https://e24.no/rss',                                                              cat:'nyheter' },
  { name:'Nettavisen',      url:'https://www.nettavisen.no/service/rss',                                           cat:'nyheter' },
  { name:'TLDR Tech',       url:'https://tldr.tech/api/rss/tech',                                                  cat:'nyheter' },
  { name:'TLDR AI',         url:'https://tldr.tech/api/rss/ai',                                                    cat:'nyheter' },
  { name:'Wired',           url:'https://www.wired.com/feed/rss',                                                  cat:'nyheter' },
  { name:'Ars Technica',    url:'https://feeds.arstechnica.com/arstechnica/index',                                 cat:'nyheter' },
  { name:'TechCrunch',      url:'https://techcrunch.com/feed/',                                                    cat:'nyheter' },
  { name:'MIT Tech Review', url:'https://www.technologyreview.com/feed/',                                          cat:'nyheter' },
  { name:'BBC News',        url:'https://feeds.bbci.co.uk/news/rss.xml',                                          cat:'nyheter' },
  { name:'BBC Europa',      url:'https://feeds.bbci.co.uk/news/world/europe/rss.xml',                             cat:'nyheter' },
  { name:'BBC USA',         url:'https://feeds.bbci.co.uk/news/world/us_and_canada/rss.xml',                      cat:'nyheter' },
  { name:'Euronews',        url:'https://www.euronews.com/rss?format=mrss&level=theme&name=news',                 cat:'nyheter' },
  { name:'AP News',         url:'https://news.google.com/rss/search?q=site:apnews.com&hl=en-US&gl=US&ceid=US:en',cat:'nyheter' },
  { name:'Deadline',        url:'https://deadline.com/feed',                                                       cat:'nyheter' },
  { name:'Hollywood Reporter', url:'https://www.hollywoodreporter.com/feed/',                                     cat:'nyheter' },
  { name:'Variety',         url:'https://variety.com/feed/',                                                       cat:'nyheter' },
  { name:'Roger Ebert',     url:'https://www.rogerebert.com/feed',                                                 cat:'film'    },
  { name:'Slash Film',      url:'https://www.slashfilm.com/feed/',                                                 cat:'film'    },
  { name:'Film Inquiry',    url:'https://filminquiry.com/feed/',                                                   cat:'film'    },
  { name:'Movieweb',        url:'https://movieweb.com/feed/',                                                      cat:'film'    },
  { name:'Reddit Trailers', url:'https://www.reddit.com/r/trailers/.rss',                                           cat:'trailere'},
  { name:'Moviefone Trailers', url:'https://www.moviefone.com/feeds/trailers.rss',                                  cat:'trailere'},
  { name:'TrailerAddict',   url:'https://www.traileraddict.com/rss',                                                cat:'trailere'},
  { name:'Pitchfork',       url:'https://pitchfork.com/feed/rss',                                                  cat:'musikk'  },
  { name:'Consequence',     url:'https://consequenceofsound.net/feed/',                                            cat:'musikk'  },
  { name:'Metal Injection', url:'https://metalinjection.net/feed',                                                 cat:'musikk'  },
  { name:'PopMatters',      url:'https://www.popmatters.com/feed/',                                                cat:'musikk'  },
  { name:'Kerrang!',        url:'https://news.google.com/rss/search?q=site:kerrang.com+%22album+review%22+when:14d&hl=en-US&gl=US&ceid=US:en', cat:'album' },
];

const ROUTES = [
  { name:'Politikk',      keywords:['regjeringen','stortinget','statsminister','valg','minister','høyre','frp','arbeiderpartiet','government','election','president','congress','trump'] },
  { name:'Økonomi',       keywords:['økonomi','rente','inflasjon','børs','oljepris','budsjett','skatt','aksjer','economy','inflation','stock','market','fed','tariff'] },
  { name:'Krim',          keywords:['politi','arrestert','drap','ran','siktet','tiltalt','skadet','savnet','police','arrested','murder','shooting','killed','suspect','crime'] },
  { name:'AI',            keywords:['artificial intelligence','machine learning','chatgpt','openai','anthropic','gemini','llm','claude','gpt','nvidia','ai model','generative'] },
  { name:'Underholdning', keywords:['celebrity','hollywood','taylor swift','netflix','movie','film','award','grammy','oscar','trailer','streaming','singer','actor'] },
];

const ENABLED_FEEDS = process.env.ENABLED_FEEDS
  ? process.env.ENABLED_FEEDS.split(',').map(s => s.trim())
  : FEEDS.filter(f => f.cat === 'nyheter').map(f => f.name);

// ── Filtre ────────────────────────────────────────────────────────────────────

const REALITY_KEYWORDS = [
  'bachelor','bachelorette','love island','paradise hotel','robinson','temptation island',
  'big brother','the circle','survivor','amazing race','married at first sight',
  'real housewives','rhony','rhobh','vanderpump','jersey shore','keeping up with',
  'kardashian','jenner','duggar','honey boo','toddlers and tiaras','dance moms',
  '90 day fiance','teen mom','16 and pregnant','my 600-lb life',
  'kim kardashian','khloe kardashian','kourtney kardashian','kylie jenner','kendall jenner',
  'kris jenner','pete davidson','scott disick','travis barker','tristan thompson',
  'paris hilton','nicole richie','lindsay lohan','tori spelling','denise richards',
  'lisa rinna','erika jayne','bethenny frankel','luann de lesseps','brandi glanville',
  'red carpet look','what she wore','back together','baby bump','expecting a baby',
  'pregnancy reveal','engaged to','wedding plans','splits from','dating again',
  'spotted with','stepping out with','pda with','their relationship','they broke up',
];

const SPORT_KEYWORDS = [
  'premier league','champions league','la liga','serie a','bundesliga','ligue 1',
  'allsvenskan','superettan','svenska cupen','swedish football','svensk fotball',
  'nba','nfl','nhl','mlb','formula 1','formula one','f1 grand prix',
  'tour de france','wimbledon','us open','australian open','french open',
  'super bowl','world series','stanley cup','nba finals',
  'transfer news','transfer window','signing for','signs for','loan deal',
  'match report','full time','half time','final score','goal scored',
  'yellow card','red card','penalty shootout','extra time',
  'tennis results','golf results','cycling results','athletics results',
  'boxing results','ufc results','mma results',
  'eliteserien','tippeligaen','rosenborg','brann','vålerenga','molde',
  'lillestrøm','fredrikstad','stabæk','sarpsborg','ham-kam','odd',
  'arsenal','chelsea','manchester united','manchester city','liverpool','tottenham',
  'real madrid','barcelona','atletico madrid','juventus','ac milan','inter milan',
  'bayern münchen','borussia dortmund','psg','paris saint-germain',
];

const NORWAY_NATIONAL_TEAM = [
  'norge','norway','norges','det norske landslaget',
  'erling haaland','martin ødegaard','alexander sørloth',
  'norge -','norge v ','norge mot ','landslaget i fotball',
  'wc qualifying','em-kvalifisering','vm-kvalifisering','nations league',
];

const INFLUENCER_KEYWORDS = [
  'influencer','influenser','youtuber','tiktoker','content creator','vlogger',
  'instagram star','instagram model','social media star','twitch streamer',
  'subscriber','followers','went viral','gikk viralt','viral video',
  'sponsored post','brand deal','collab with','collaboration with',
  'mr beast','mrbeast','ninja','pewdiepie','markiplier','jacksepticeye',
  'jake paul','logan paul','ksi','addison rae','charli damelio','dixie damelio',
  'emma chamberlain','david dobrik','james charles','jeffree star',
];

// Norske kilder vises først i e-post
const NORWEGIAN_SOURCES = ['VG', 'E24', 'NRK', 'Aftenposten', 'TV2', 'Nettavisen'];

// Promo-fraser som filtreres bort
const PROMO_KEYWORDS = [
  'promo code','promo kode','discount code','coupon code','use code',
  'rabattkode','bruk kode','klikk her for','sponsored','advertisement',
  'affiliate','paid partnership','annons',
];

// Fotball-resultater fra disse ligaene beholdes
const ALLOWED_FOOTBALL = [
  'eliteserien','premier league',
];

const EXCLUDED_RESULT_LEAGUES = [
  'nfl','eliteserien','tippeligaen','allsvenskan','superettan','svenska cupen',
  'swedish football','svensk fotball',
];

const SPORTS_RESULT_PATTERN = /\b(?:results?|scores?|beat|beats|defeats?|defeated|wins?|won|loses?|lost|victories?|draws?|full time|final score|match report|game recap|resultat(?:er)?|vant|seier|tapte|uavgjort|beseiret|oavgjort)\b|\b\d+\s*[-–:]\s*\d+\b/i;

function shouldFilter(item) {
  const text = ((item.title||'') + ' ' + (item.description||'')).toLowerCase();
  if (REALITY_KEYWORDS.some(kw => text.includes(kw))) return true;
  if (INFLUENCER_KEYWORDS.some(kw => text.includes(kw))) return true;
  if (PROMO_KEYWORDS.some(kw => text.includes(kw))) return true;
  if (EXCLUDED_RESULT_LEAGUES.some(kw => text.includes(kw)) && SPORTS_RESULT_PATTERN.test(text)) return true;
  if (SPORT_KEYWORDS.some(kw => text.includes(kw))) {
    // Behold norske landskamper
    if (NORWAY_NATIONAL_TEAM.some(kw => text.includes(kw))) return false;
    // Behold Eliteserien og Premier League resultater
    if (ALLOWED_FOOTBALL.some(kw => text.includes(kw))) return false;
    return true;
  }
  return false;
}

// Sorter artikler: norske kilder først, deretter resten alfabetisk
function sortBySource(items) {
  return [...items].sort((a, b) => {
    const ai = NORWEGIAN_SOURCES.indexOf(a.source);
    const bi = NORWEGIAN_SOURCES.indexOf(b.source);
    if (ai !== -1 && bi !== -1) return ai - bi;       // begge norske: behold rekkefølge
    if (ai !== -1) return -1;                          // a er norsk, b ikke
    if (bi !== -1) return 1;                           // b er norsk, a ikke
    return a.source.localeCompare(b.source);           // begge utenlandske: alfabetisk
  });
}

// ── Dedup ─────────────────────────────────────────────────────────────────────

function normalizeTitle(t) {
  return (t||'').toLowerCase()
    .replace(/[«»""''„"]/g, '').replace(/[-–—:,!?.]/g, ' ').replace(/\s+/g, ' ').trim();
}

function sentKey(item) {
  return 'T::' + normalizeTitle(item.title).split(' ').filter(w => w.length > 3).sort().join(' ');
}

function dedupItems(items) {
  const seen = [];
  return items.filter(item => {
    const url   = item.link ? item.link.split('?')[0].toLowerCase() : null;
    const words = new Set(normalizeTitle(item.title).split(' ').filter(w => w.length > 3));
    for (const s of seen) {
      if (url && s.url && url === s.url) return false;
      if (words.size > 2 && s.words.size > 2) {
        const overlap = [...words].filter(w => s.words.has(w)).length;
        if (overlap / Math.max(words.size, s.words.size) >= 0.7) return false;
      }
    }
    seen.push({ url, words });
    return true;
  });
}

function dedupTrailers(items) {
  const links = new Set(), titles = new Set();
  return items.filter(item => {
    let link = item.link || '';
    if (link) {
      try {
        const url = new URL(link);
        url.hash = '';
        for (const key of [...url.searchParams.keys()]) {
          if (/^utm_/i.test(key) || /^(fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
        }
        url.searchParams.sort();
        link = url.toString();
      } catch (e) {
        console.warn(`Ugyldig trailerlenke fra ${item.source}: ${e.message}`);
      }
    }
    let title = normalizeTitle(item.title)
      .replace(/\b(?:official|movie|film|video|hd|4k)\b/g, ' ')
      .replace(/[|()[\]#'’"]/g, ' ')
      .replace(/\s+/g, ' ').trim();
    if (!title.replace(/\b(?:trailer|teaser|\d+)\b/g, '').trim()) title = '';
    if ((link && links.has(link)) || (title && titles.has(title))) return false;
    if (link) links.add(link);
    if (title) titles.add(title);
    return true;
  });
}

// ── HTTP ──────────────────────────────────────────────────────────────────────

function fetchUrl(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': 'application/rss+xml,application/xml,text/xml,*/*',
        'Accept-Language': 'nb,no;q=0.9,en;q=0.8',
      },
      timeout: 15000,
    }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        // Håndter relative redirects (f.eks. VG svarer med "Location: /rss/feed")
        const target = new URL(res.headers.location, url).toString();
        return fetchUrl(target).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
      const c = []; res.on('data', d => c.push(d));
      res.on('end', () => {
        const data = Buffer.concat(c);
        const declaration = data.subarray(0, 256).toString('ascii');
        const encoding = /<\?xml[^>]*encoding=["']iso-8859-1["']/i.test(declaration) ? 'latin1' : 'utf-8';
        resolve(data.toString(encoding));
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
  });
}

function httpsPost(hostname, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = typeof body === 'string' ? body : JSON.stringify(body);
    const req = https.request({
      hostname, path: p, method: 'POST',
      headers: { ...headers, 'Content-Length': Buffer.byteLength(data) }
    }, res => {
      const c = []; res.on('data', d => c.push(d));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(c).toString() }));
    });
    req.on('error', reject); req.write(data); req.end();
  });
}

// ── RSS ───────────────────────────────────────────────────────────────────────

function decode(s) {
  return (s||'')
    .replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&nbsp;/g,' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

async function resolveGoogleNewsUrl(link) {
  // Følg redirect fra Google News for å få ekte URL
  return new Promise((resolve) => {
    try {
      const req = https.get(link, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        timeout: 5000,
      }, res => {
        res.resume();
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          resolve(res.headers.location);
        } else {
          resolve(link);
        }
      });
      req.on('error', () => resolve(link));
      req.on('timeout', () => { req.destroy(); resolve(link); });
    } catch (e) { resolve(link); }
  });
}

function cleanLink(link) {
  if (!link) return '';
  if (link.includes('news.google.com')) {
    try { const u = new URL(link); const orig = u.searchParams.get('url'); if (orig) return cleanLink(orig); } catch (e) {}
    // Returner Google News-lenken midlertidig, resolves asynkront i fetchFeeds
    return link;
  }
  try {
    const u = new URL(link);
    if (u.hostname.endsWith('apnews.com')) {
      u.hostname = u.hostname.replace(/^www\./, '');
      u.search = '';
      u.hash = '';
      return u.toString();
    }
  } catch (e) {}
  return link;
}

// Hent artikkelbilde fra media:content, media:thumbnail, enclosure eller <img>
function extractImage(block) {
  const m = block.match(/<(?:media:)?thumbnail[^>]+url=["']([^"']+)["']/i)
         || block.match(/<enclosure[^>]+url=["']([^"']+)["'][^>]*type=["']image\//i)
         || block.match(/<enclosure[^>]+type=["']image\/[^"']*["'][^>]*url=["']([^"']+)["']/i)
         || block.match(/<media:content\b(?![^>]*(?:type=["']video\/|medium=["']video["']))[^>]+url=["']([^"']+)["']/i)
         || block.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i);
  return m ? decode(m[1]) : '';
}

function parseRSS(xml, src) {
  const items = [];
  const isAtom = xml.includes('xmlns="http://www.w3.org/2005/Atom"');
  if (isAtom) {
    const re = /<entry>([\s\S]*?)<\/entry>/gi; let m;
    while ((m = re.exec(xml)) !== null) {
      const b = m[1];
      const gt = tag => { const r = b.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i')); return r ? decode(r[1].replace(/<[^>]+>/g,'').trim()) : ''; };
      const title = gt('title'); if (!title) continue;
      const lm = b.match(/<link[^>]+href=["']([^"']+)["']/i);
      items.push({ source:src, title, description:(gt('summary')||gt('content')).replace(/\s+/g,' ').trim().slice(0,250), link:cleanLink(lm?lm[1]:''), pubDate:(gt('published')||gt('updated')).slice(0,25), image:extractImage(b), routes:[] });
      if (items.length >= 25) break;
    }
  } else {
    const re = /<item>([\s\S]*?)<\/item>/gi; let m;
    while ((m = re.exec(xml)) !== null) {
      const b = m[1];
      const g = tag => { const r = b.match(new RegExp(`<${tag}[^>]*><!\\[CDATA\\[([\\s\\S]*?)\\]\\]><\\/${tag}>|<${tag}[^>]*>([^<]*)<\\/${tag}>`, 'i')); return r ? decode((r[1]||r[2]||'').trim()) : ''; };
      const title = g('title'); if (!title) continue;
      items.push({ source:src, title, description:g('description').replace(/<[^>]+>/g,'').replace(/\s+/g,' ').trim().slice(0,250), link:cleanLink(g('link')||g('guid')), pubDate:g('pubDate').slice(0,25), image:extractImage(b), routes:[] });
      if (items.length >= 25) break;
    }
  }
  return items;
}

function applyRoutes(items) {
  for (const it of items) {
    const txt = (it.title + ' ' + it.description).toLowerCase();
    it.routes = ROUTES.filter(r => r.keywords.some(k => txt.includes(k))).map(r => r.name);
  }
  return items;
}

async function fetchFeeds(cat) {
  const active = FEEDS.filter(f => f.cat === cat && (cat !== 'nyheter' || ENABLED_FEEDS.includes(f.name)));
  const results = [], errors = [];
  await Promise.all(active.map(async feed => {
    try {
      const body = await fetchUrl(feed.url);
      if (cat === 'trailere' && !/<(?:rss|feed)\b/i.test(body)) throw new Error('Ugyldig RSS- eller Atom-feed');
      results.push(...parseRSS(body, feed.name));
    }
    catch (e) { errors.push(`${feed.name}: ${e.message}`); console.error(`  ✗ ${feed.name}: ${e.message}`); }
  }));
  applyRoutes(results);

  // Løs opp Google News redirect-URLer for AP News
  await Promise.all(results.map(async item => {
    if (item.link && item.link.includes('news.google.com')) {
      item.link = cleanLink(await resolveGoogleNewsUrl(item.link));
    }
  }));

  return { items: cat === 'trailere' ? results : dedupItems(results), errors };
}

function pageMeta(html, name) {
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const key = tag.match(/\b(?:property|name)=["']([^"']+)["']/i);
    const value = tag.match(/\bcontent=["']([^"']*)["']/i);
    if (key && value && key[1].toLowerCase() === name) return decode(value[1]).trim();
  }
  return '';
}

async function enrichTrailer(item) {
  const result = { ...item };
  if (result.source === 'TrailerAddict') result.description = '';
  if ((result.source === 'TrailerAddict' || !result.image || !result.description) && result.link) {
    try {
      const url = new URL(result.link);
      if (url.protocol === 'https:' && ['traileraddict.com', 'www.traileraddict.com', 'moviefone.com', 'www.moviefone.com'].includes(url.hostname)) {
        const html = await fetchUrl(url.toString());
        const description = html.match(/<p\b[^>]*class=["'][^"']*\bwatch-description\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/i);
        if (description) result.description = decode(description[1].replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
        else if (result.source !== 'TrailerAddict' && !result.description) result.description = pageMeta(html, 'og:description');
        if (!result.image) result.image = pageMeta(html, 'og:image');
      }
    } catch (e) {
      console.error(`  ✗ Trailerinfo for ${result.title}: ${e.message}`);
    }
  }
  if (!result.image || !result.description) {
    console.warn(`  Mangler ${!result.image ? 'bilde' : ''}${!result.image && !result.description ? ' og ' : ''}${!result.description ? 'beskrivelse' : ''}: ${result.title}`);
  }
  return result;
}

function parseMetalHammerReviews(html) {
  const cards = [...html.matchAll(/<a\s+href="([^"]+)"\s+class="article-link"[^>]*>([\s\S]*?)<\/article>\s*<\/a>\s*<a\s+class="category-link[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)];
  if (!cards.length) throw new Error('Fant ingen gjenkjennelige anmeldelseskort');
  return cards.flatMap(([, link, card, category]) => {
    if (decode(category.replace(/<[^>]*>/g, '').trim()) !== 'Albums') return [];
    const title = card.match(/<div class="article-name">([\s\S]*?)<\/div>/i);
    const date = card.match(/<time\s+datetime="([^"]+)"/i);
    const description = card.match(/<p class="synopsis">([\s\S]*?)<\/p>/i);
    if (!title || !date) return [];
    return [{
      source: 'Metal Hammer',
      title: decode(title[1].replace(/<[^>]*>/g, '').trim()),
      description: description ? decode(description[1].replace(/<[^>]*>/g, '').trim()) : '',
      link: decode(link),
      pubDate: date[1],
      image: extractImage(card),
      routes: [],
    }];
  });
}

async function fetchAlbumReviews() {
  const [kerrang, metalHammer] = await Promise.all([
    fetchFeeds('album'),
    fetchUrl('https://www.loudersound.com/metal-hammer/reviews')
      .then(html => ({ items: parseMetalHammerReviews(html), errors: [] }))
      .catch(e => {
        console.error(`  ✗ Metal Hammer: ${e.message}`);
        return { items: [], errors: [`Metal Hammer: ${e.message}`] };
      }),
  ]);
  const cut = Date.now() - 14 * 24 * 60 * 60 * 1000;
  const recent = items => items.filter(i => {
    const time = new Date(i.pubDate).getTime();
    return Number.isFinite(time) && time >= cut && time <= Date.now();
  });
  return [
    { source: 'Kerrang!', items: recent(kerrang.items.filter(i => /^album review\s*:/i.test(i.title))).slice(0, 6), errors: kerrang.errors },
    { source: 'Metal Hammer', items: recent(metalHammer.items).slice(0, 6), errors: metalHammer.errors },
  ];
}

// ── Brevo e-post ──────────────────────────────────────────────────────────────

function esc(s) {
  return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// Én artikkel som HTML-rad med miniatyrbilde
function itemHtml(i, opts = {}) {
  const img = i.image
    ? `<td valign="top" width="120" style="padding:0 12px 0 0;"><a href="${esc(i.link||'#')}"><img src="${esc(i.image)}" width="120" alt="" style="width:120px;height:auto;border-radius:6px;display:block;"></a></td>`
    : '';
  const src = opts.showSource === false ? '' : `<span style="color:#888;font-size:12px;">[${esc(i.source)}]</span> `;
  const title = i.link
    ? `<a href="${esc(i.link)}" style="color:#0b57d0;text-decoration:none;font-weight:bold;">${esc(i.title)}</a>`
    : `<strong>${esc(i.title)}</strong>`;
  const desc = opts.withDesc !== false && i.description
    ? `<div style="color:#444;font-size:13px;line-height:1.4;margin-top:4px;">${esc(i.description.slice(0,150))}</div>`
    : '';
  return `<table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="margin:0 0 14px 0;"><tr>${img}<td valign="top" style="font-family:Arial,sans-serif;font-size:14px;line-height:1.4;">${src}${title}${desc}</td></tr></table>`;
}

function trailerHtml(i) {
  const image = i.image
    ? `<a href="${esc(i.link || '#')}"><img src="${esc(i.image)}" alt="" width="240" style="width:240px;max-width:100%;height:auto;display:block;margin:8px 0;"></a>`
    : '<div style="color:#888;margin:8px 0;">Bilde ikke tilgjengelig.</div>';
  const description = i.description || 'Beskrivelse ikke tilgjengelig.';
  const title = i.link ? `<a href="${esc(i.link)}" style="color:#0b57d0;font-weight:bold;">${esc(i.title)}</a>` : `<strong>${esc(i.title)}</strong>`;
  return `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.4;margin:0 0 20px;"><span style="color:#888;font-size:12px;">[${esc(i.source)}]</span> ${title}${image}<div>${esc(description)}</div></div>`;
}

function sectionHtml(heading) {
  return `<h3 style="font-family:Arial,sans-serif;font-size:15px;margin:18px 0 8px;border-bottom:1px solid #ddd;padding-bottom:4px;">${esc(heading)}</h3>`;
}

function wrapHtml(inner) {
  return `<html><body style="margin:0;padding:16px;background:#ffffff;font-family:Arial,sans-serif;">${inner}<div style="color:#999;font-size:12px;margin-top:20px;">─────<br>Nyhetsagent</div></body></html>`;
}

async function sendEmail(to, subject, bodyText, htmlBody) {
  if (!BREVO_API_KEY) throw new Error('BREVO_API_KEY mangler – legg inn som GitHub Secret');
  const html = htmlBody
    || '<html><body><pre style="font-family:Arial,sans-serif;font-size:14px;white-space:pre-wrap;word-wrap:break-word">'
       + esc(bodyText)
       + '</pre></body></html>';
  const payload = JSON.stringify({
    sender: { name: 'Nyhetsagent', email: EMAIL_FROM },
    to: [{ email: to }],
    subject,
    htmlContent: html,
    textContent: bodyText,
  });
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.brevo.com',
      path: '/v3/smtp/email',
      method: 'POST',
      headers: {
        'api-key': BREVO_API_KEY,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      }
    }, res => {
      const c = []; res.on('data', d => c.push(d));
      res.on('end', () => {
        const responseBody = Buffer.concat(c).toString();
        if (res.statusCode >= 200 && res.statusCode < 300) {
          let messageId = '';
          try {
            messageId = JSON.parse(responseBody).messageId || '';
          } catch (e) {
            console.warn('Brevo godtok e-posten, men meldings-ID kunne ikke leses fra svaret');
          }
          console.log(`Brevo godtok e-posten${messageId ? ` (messageId: ${messageId})` : ''}`);
          resolve();
        } else reject(new Error(`Brevo feilet: HTTP ${res.statusCode} – ${responseBody}`));
      });
    });
    req.on('error', reject); req.write(payload); req.end();
  });
}

// ── AI ────────────────────────────────────────────────────────────────────────

async function aiSummary(items) {
  if (!ANTHROPIC) return null;
  try {
    const heads = items.slice(0,30).map(i => `[${i.source}] ${i.title}: ${(i.description||'').slice(0,80)}`).join('\n');
    const r = await httpsPost('api.anthropic.com', '/v1/messages',
      { 'Content-Type':'application/json', 'x-api-key':ANTHROPIC, 'anthropic-version':'2023-06-01' },
      JSON.stringify({ model:'claude-haiku-4-5-20251001', max_tokens:600, messages:[{ role:'user', content:`Lag en kort norsk nyhetsoppsummering med 5-7 kulepunkter av de viktigste nyhetene:\n\n${heads}` }] })
    );
    return JSON.parse(r.body).content?.[0]?.text || null;
  } catch (e) { console.error('AI feilet:', e.message); return null; }
}

function buildBody(label, items, summary) {
  const now      = new Date().toLocaleString('nb-NO', { timeZone:'Europe/Oslo' });
  const sorted   = sortBySource(items.slice(0,25));
  const itemList = sorted.map(i =>
    `• [${i.source}] ${i.title}${i.link ? '\n  ' + i.link : ''}`
  ).join('\n\n');
  return summary
    ? `${label} – ${now}\n\n${summary}\n\n─────────\nAlle saker (${Math.min(items.length,25)}):\n\n${itemList}\n\n─────\nNyhetsagent`
    : `${label} – ${now}\n\n${itemList}\n\n─────\nNyhetsagent`;
}

function buildHtmlBody(label, items, summary) {
  const now    = new Date().toLocaleString('nb-NO', { timeZone:'Europe/Oslo' });
  const sorted = sortBySource(items.slice(0,25));
  let inner = `<h2 style="font-family:Arial,sans-serif;font-size:18px;margin:0 0 12px;">${esc(label)} – ${esc(now)}</h2>`;
  if (summary) inner += `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;white-space:pre-wrap;background:#f5f5f5;border-radius:8px;padding:12px;margin-bottom:16px;">${esc(summary)}</div>`;
  inner += sectionHtml(`Alle saker (${sorted.length})`);
  inner += sorted.map(i => itemHtml(i)).join('');
  return wrapHtml(inner);
}

// ── Moduser ───────────────────────────────────────────────────────────────────

async function runAlerts() {
  console.log('Modus: varsler');
  if (!EMAIL_TO) throw new Error('EMAIL_TO mangler');
  const { items, errors } = await fetchFeeds('nyheter');
  console.log(`Hentet ${items.length} artikler (${errors.length} feil)`);
  const sent     = loadSent();
  const filtered = dedupItems(items.filter(i => !shouldFilter(i)).filter(i => !sent[sentKey(i)]));
  console.log(`Nye å sende: ${filtered.length}`);
  if (!filtered.length) { console.log('Ingenting nytt.'); return; }
  try {
    if (fs.existsSync(LAST_FILE)) {
      const last = JSON.parse(fs.readFileSync(LAST_FILE, 'utf-8')).ts || 0;
      if (Date.now() - last < 110 * 60 * 1000) { console.log('For tidlig siden siste sending.'); return; }
    }
  } catch (e) {}
  const now     = new Date().toLocaleString('nb-NO', { timeZone:'Europe/Oslo' });
  const sorted  = sortBySource(filtered);
  const grouped = sorted.reduce((acc, i) => { (acc[i.source] = acc[i.source]||[]).push(i); return acc; }, {});
  // Bygg e-post med norske kilder øverst
  const sourceOrder = [...new Set(sorted.map(i => i.source))];
  const body = sourceOrder.map(src =>
    `━━ ${src} ━━\n` + grouped[src].map(i =>
      `• ${i.title}${i.description ? '\n  ' + i.description.slice(0,150) : ''}${i.link ? '\n  ' + i.link : ''}`
    ).join('\n\n')
  ).join('\n\n');
  const htmlBody = wrapHtml(sourceOrder.map(src =>
    sectionHtml(src) + grouped[src].map(i => itemHtml(i, { showSource:false })).join('')
  ).join(''));
  await sendEmail(EMAIL_TO, `Nyhetsagent: ${filtered.length} nye varsler – ${now}`, body, htmlBody);
  console.log(`✓ Sendt ${filtered.length} varsler`);
  filtered.forEach(i => { sent[sentKey(i)] = Date.now(); if (i.link) sent[i.link.split('?')[0].toLowerCase()] = Date.now(); });
  saveSent(sent);
  fs.writeFileSync(LAST_FILE, JSON.stringify({ ts: Date.now() }));
}

async function runMorning() {
  console.log('Modus: morgenoppsummering');
  if (!EMAIL_TO) throw new Error('EMAIL_TO mangler');
  const { items, errors } = await fetchFeeds('nyheter');
  console.log(`Hentet ${items.length} artikler (${errors.length} feil)`);
  const cutTime = Date.now() - 10 * 60 * 60 * 1000;
  const sent    = loadSent();
  const night   = dedupItems(
    items
      .filter(i => { const t = new Date(i.pubDate).getTime(); return isNaN(t) || t > cutTime; })
      .filter(i => !shouldFilter(i))
      .filter(i => !sent[sentKey(i)])
  );
  console.log(`Nattens nyheter: ${night.length}`);
  if (!night.length) { console.log('Ingen nattlige nyheter.'); return; }
  const summary = await aiSummary(night);
  const dateStr = new Date().toLocaleDateString('nb-NO', { timeZone:'Europe/Oslo' });
  await sendEmail(EMAIL_TO, `Morgenoppsummering – ${dateStr}`, buildBody('Morgenoppsummering', night, summary), buildHtmlBody('Morgenoppsummering', night, summary));
  console.log(`✓ Morgenoppsummering sendt (${night.length} saker)`);
  night.forEach(i => { sent[sentKey(i)] = Date.now(); if (i.link) sent[i.link.split('?')[0].toLowerCase()] = Date.now(); });
  saveSent(sent);
}

async function runEvening() {
  console.log('Modus: kveldoppsummering');
  if (!EMAIL_TO) throw new Error('EMAIL_TO mangler');
  const { items, errors } = await fetchFeeds('nyheter');
  console.log(`Hentet ${items.length} artikler (${errors.length} feil)`);
  const sent = loadSent();
  const day  = dedupItems(items.filter(i => !shouldFilter(i)).filter(i => !sent[sentKey(i)]));
  console.log(`Usendte dagsaker: ${day.length}`);
  if (!day.length) { console.log('Ingen nye dagsaker.'); return; }
  const summary = await aiSummary(day);
  const dateStr = new Date().toLocaleDateString('nb-NO', { timeZone:'Europe/Oslo' });
  await sendEmail(EMAIL_TO, `Kveldoppsummering – ${dateStr}`, buildBody('Kveldoppsummering', day, summary), buildHtmlBody('Kveldoppsummering', day, summary));
  console.log(`✓ Kveldoppsummering sendt (${day.length} saker)`);
  day.forEach(i => { sent[sentKey(i)] = Date.now(); if (i.link) sent[i.link.split('?')[0].toLowerCase()] = Date.now(); });
  saveSent(sent);
}

async function runWeekly() {
  console.log('Modus: ukentlig');
  if (!EMAIL_TO) throw new Error('EMAIL_TO mangler');
  const [{ items: film }, { items: musikk }, trailerFeed, albumReviews] = await Promise.all([
    fetchFeeds('film'), fetchFeeds('musikk'), fetchFeeds('trailere'), fetchAlbumReviews(),
  ]);
  const trailerGroups = FEEDS.filter(f => f.cat === 'trailere')
    .map(f => trailerFeed.items.filter(i => i.source === f.name && /\b(?:trailer|teaser)\b/i.test(i.title)));
  const trailerItems = [];
  for (let n = 0; trailerGroups.some(group => n < group.length); n++) {
    for (const group of trailerGroups) if (group[n]) trailerItems.push(group[n]);
  }
  const trailere = await Promise.all(dedupTrailers(trailerItems).slice(0, 15).map(enrichTrailer));
  console.log(`Ukentlige artikler: ${film.length} film, ${trailere.length} trailere, ${musikk.length} musikk`);
  albumReviews.forEach(group => console.log(`${group.source}: ${group.items.length} albumanmeldelser (${group.errors.length} feil)`));
  let spotifyList = null;
  if (SPOTIFY_ID && SPOTIFY_SC) {
    try {
      const tr = await httpsPost('accounts.spotify.com', '/api/token',
        { 'Content-Type':'application/x-www-form-urlencoded', 'Authorization':'Basic ' + Buffer.from(`${SPOTIFY_ID}:${SPOTIFY_SC}`).toString('base64') },
        'grant_type=client_credentials'
      );
      const { access_token } = JSON.parse(tr.body);
      const get = p => new Promise((res, rej) => {
        const req = https.request({ hostname:'api.spotify.com', path:p, headers:{ 'Authorization':`Bearer ${access_token}` } }, resp => {
          const c = []; resp.on('data', d => c.push(d)); resp.on('end', () => res(JSON.parse(Buffer.concat(c).toString())));
        }); req.on('error', rej); req.end();
      });
      const pl = await get('/v1/playlists/37i9dQZEVXbMDoHDwVN2tF/tracks?limit=50&fields=items(track(name,artists,popularity))');
      spotifyList = (pl.items||[]).map(i => i.track).filter(Boolean)
        .sort((a, b) => b.popularity - a.popularity).slice(0, 20)
        .map((t, i) => `${i+1}. ${t.name} – ${t.artists.map(a => a.name).join(', ')}`).join('\n');
    } catch (e) { console.error('Spotify feilet:', e.message); }
  }
  const now   = new Date().toLocaleString('nb-NO', { timeZone:'Europe/Oslo' });
  const parts = [`Ukentlig oppsummering – ${now}\n`];
  if (film.length)   parts.push('═══ FILM & SERIER ═══\n' + film.slice(0,15).map(i => `• [${i.source}] ${i.title}${i.link ? '\n  ' + i.link : ''}`).join('\n\n'));
  parts.push('\n\n═══ TRAILERE ═══\n' + (trailere.length
    ? trailere.map(i => `• [${i.source}] ${i.title}${i.link ? '\n  ' + i.link : ''}\n  ${i.description || 'Beskrivelse ikke tilgjengelig.'}${i.image ? '\n  Bilde: ' + i.image : '\n  Bilde ikke tilgjengelig.'}`).join('\n\n')
    : 'Ingen trailere funnet.'));
  if (trailerFeed.errors.length) parts.push('\nKunne ikke hente: ' + trailerFeed.errors.join('; '));
  if (musikk.length) parts.push('\n\n═══ MUSIKK ═══\n' + musikk.slice(0,15).map(i => `• [${i.source}] ${i.title}${i.link ? '\n  ' + i.link : ''}`).join('\n\n'));
  parts.push('\n\n═══ NYE ALBUMANMELDELSER – SISTE 14 DAGER ═══');
  for (const group of albumReviews) {
    const empty = group.errors.length ? 'Kunne ikke hente anmeldelser.' : 'Ingen nye albumanmeldelser funnet.';
    parts.push(`\n${group.source}\n` + (group.items.length
      ? group.items.map(i => `• ${i.title}${i.link ? '\n  ' + i.link : ''}`).join('\n\n')
      : empty));
  }
  if (spotifyList)   parts.push('\n\n═══ SPOTIFY – TRENDENDE LÅTER ═══\n' + spotifyList);
  parts.push('\n\n─────\nNyhetsagent');
  let weeklyHtml = `<h2 style="font-family:Arial,sans-serif;font-size:18px;margin:0 0 12px;">Ukentlig oppsummering – ${esc(now)}</h2>`;
  if (film.length)   weeklyHtml += sectionHtml('FILM & SERIER') + film.slice(0,15).map(i => itemHtml(i)).join('');
  weeklyHtml += sectionHtml('TRAILERE') + (trailere.length
    ? trailere.map(trailerHtml).join('')
    : '<p>Ingen trailere funnet.</p>');
  if (trailerFeed.errors.length) weeklyHtml += `<p>${esc('Kunne ikke hente: ' + trailerFeed.errors.join('; '))}</p>`;
  if (musikk.length) weeklyHtml += sectionHtml('MUSIKK') + musikk.slice(0,15).map(i => itemHtml(i)).join('');
  weeklyHtml += sectionHtml('NYE ALBUMANMELDELSER – SISTE 14 DAGER');
  for (const group of albumReviews) {
    const empty = group.errors.length ? 'Kunne ikke hente anmeldelser.' : 'Ingen nye albumanmeldelser funnet.';
    weeklyHtml += sectionHtml(group.source) + (group.items.length
      ? group.items.map(i => itemHtml(i, { showSource:false })).join('')
      : `<p>${esc(empty)}</p>`);
  }
  if (spotifyList)   weeklyHtml += sectionHtml('SPOTIFY – TRENDENDE LÅTER') + `<pre style="font-family:Arial,sans-serif;font-size:14px;white-space:pre-wrap;">${esc(spotifyList)}</pre>`;
  const dateStr = new Date().toLocaleDateString('nb-NO', { timeZone:'Europe/Oslo' });
  await sendEmail(EMAIL_TO, `Ukentlig oppsummering – ${dateStr}`, parts.join('\n'), wrapHtml(weeklyHtml));
  console.log('✓ Ukentlig sendt');
}

// ── Start ─────────────────────────────────────────────────────────────────────

(async () => {
  console.log(`\nNyhetsagent [${MODE}] – ${new Date().toLocaleString('nb-NO', { timeZone:'Europe/Oslo' })}\n`);
  try {
    if      (MODE === 'morning') await runMorning();
    else if (MODE === 'evening') await runEvening();
    else if (MODE === 'weekly')  await runWeekly();
    else                         await runAlerts();
    console.log('\nFerdig.');
  } catch (e) {
    console.error('\nFEIL:', e.message);
    process.exit(1);
  }
})();

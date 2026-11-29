// 나라별 '공식으로 공개된' 뉴스 소스가 GitHub Actions에서 실제로 읽히는지 검사해요. (저장·수정 없음, 읽기만)
//  1) 구글 뉴스 나라별 RSS  2) GDELT(나라별 최신 기사)  3) 주요 언론사 공식 RSS
// 제목·링크만 확인하고 본문은 읽지 않아요. 각 사이트의 robots.txt도 함께 확인해서 제한이 있으면 표시해요.
import fs from 'node:fs';

const FEEDS = JSON.parse(fs.readFileSync(new URL('./news_feeds.json', import.meta.url), 'utf8'));
const ONLY = (process.env.ONLY || '').split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
const UA = 'Mozilla/5.0 (compatible; ath-plus-probe/1.0; +https://nick-kim-ptk.github.io/ath/)';
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function get(url, ms = 15000) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/rss+xml, application/xml, text/xml, application/json, */*' }, signal: c.signal, redirect: 'follow' });
    return { ok: r.ok, status: r.status, text: await r.text() };
  } catch (e) { return { ok: false, status: 0, text: '', err: e.name === 'AbortError' ? '시간 초과' : String(e.message || e).slice(0, 60) }; }
  finally { clearTimeout(t); }
}
const dec = s => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/\s+/g, ' ').trim();
function parseFeed(xml) {
  const blocks = [...xml.matchAll(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi)].map(m => m[0]);
  const items = blocks.map(b => ({
    title: dec((b.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]),
    date: dec((b.match(/<(?:pubDate|dc:date|published|updated)[^>]*>([\s\S]*?)<\/(?:pubDate|dc:date|published|updated)>/i) || [])[1]),
  })).filter(x => x.title);
  return items;
}
const ago = d => { const t = Date.parse(d); if (!t) return '날짜 없음'; const h = (Date.now() - t) / 36e5; return h < 1 ? '1시간 이내' : h < 48 ? `${Math.round(h)}시간 전` : `${Math.round(h / 24)}일 전`; };

/* robots.txt: 단순 검사 (모든 봇 기준 경로 제한, AI 봇 전면 차단 여부) */
const robotsCache = {};
async function robots(url) {
  const u = new URL(url);
  if (!(u.host in robotsCache)) { const r = await get(`${u.protocol}//${u.host}/robots.txt`, 8000); robotsCache[u.host] = r.ok ? r.text : null; await sleep(150); }
  const txt = robotsCache[u.host]; if (!txt) return { blocked: false, ai: false, known: false };
  const groups = []; let cur = null;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim(); const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/); if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === 'user-agent') { if (!cur || cur.rules.length) { cur = { agents: [], rules: [] }; groups.push(cur); } cur.agents.push(v.toLowerCase()); }
    else if (cur && (k === 'disallow' || k === 'allow')) cur.rules.push([k, v]);
  }
  const path = u.pathname + u.search;
  const star = groups.filter(g => g.agents.includes('*')).flatMap(g => g.rules);
  let best = null; for (const [k, v] of star) { if (v && path.startsWith(v.replace(/\*.*$/, '')) && (!best || v.length > best[1].length)) best = [k, v]; }
  const blocked = !!best && best[0] === 'disallow';
  const ai = groups.some(g => g.agents.some(a => /claudebot|anthropic|gptbot|ccbot|google-extended/.test(a)) && g.rules.some(([k, v]) => k === 'disallow' && v === '/'));
  return { blocked, ai, known: true };
}

const res = {};
let gdeltFails = 0;
const T0 = Date.now(), LIMIT = 24 * 60 * 1000;   // 24분 안에 끝내요
const ccs0 = Object.keys(FEEDS).filter(cc => !ONLY.length || ONLY.includes(cc)), ccs = [];
let stopped = false;
for (const cc of ccs0) {
  if (Date.now() - T0 > LIMIT) { stopped = true; console.log('시간 제한(24분)으로 여기서 멈춰요'); break; }
  ccs.push(cc);
  const F = FEEDS[cc], r = { name: F.name, gn: null, gdelt: null, feeds: [] };
  // 1) 구글 뉴스
  const gn = await get(`https://news.google.com/rss?hl=${F.gn.hl}&gl=${F.gn.gl}&ceid=${encodeURIComponent(F.gn.ceid)}`);
  const gi = gn.ok ? parseFeed(gn.text) : [];
  r.gn = { ok: gi.length > 0, status: gn.status || gn.err, n: gi.length, sample: gi.slice(0, 2).map(x => x.title) };
  // 2) GDELT (429가 계속 나면 시간을 아끼려고 건너뛰어요)
  let gd = { status: '건너뜀' }, arts = [];
  if (gdeltFails < 3) {
    gd = await get(`https://api.gdeltproject.org/api/v2/doc/doc?query=sourcecountry:${F.gdelt}&mode=artlist&maxrecords=10&format=json&timespan=1d&sort=datedesc`, 12000);
    try { arts = JSON.parse(gd.text).articles || []; } catch { arts = []; }
    gdeltFails = arts.length ? 0 : gdeltFails + 1;
    await sleep(5200);   // GDELT 제한 (5초에 1번)
  }
  r.gdelt = { ok: arts.length > 0, status: gd.status || gd.err || '', n: arts.length, sample: arts.slice(0, 2).map(x => x.title) };
  // 3) 언론사 RSS
  for (const f of F.feeds) {
    const x = await get(f.url), it = x.ok ? parseFeed(x.text) : [];
    const rb = await robots(f.url).catch(() => ({ blocked: false, ai: false, known: false }));
    r.feeds.push({ name: f.name, url: f.url, ok: it.length > 0, status: x.status || x.err, n: it.length, newest: it[0]?.date ? ago(it[0].date) : '', sample: it[0]?.title || '', robots: rb });
    await sleep(300);
  }
  res[cc] = r; await sleep(300);
  console.log(`${cc} 구글뉴스 ${r.gn.ok ? 'OK' : 'X'} · GDELT ${r.gdelt.ok ? 'OK' : 'X'} · 언론 ${r.feeds.filter(f => f.ok).length}/${r.feeds.length}`);
}

const e = b => b ? '✅' : '❌';
let md = `## 뉴스 소스 접속 검사 (${new Date().toISOString().slice(0, 10)})\n\n| 나라 | 구글 뉴스 | GDELT | 언론 RSS (성공/후보) |\n|---|---|---|---|\n`;
for (const cc of ccs) { const r = res[cc]; md += `| ${cc} ${r.name} | ${e(r.gn.ok)} ${r.gn.n} | ${e(r.gdelt.ok)} ${r.gdelt.n} | ${r.feeds.filter(f => f.ok).length}/${r.feeds.length} |\n`; }
if (stopped) md += `\n> ⏱ 시간 제한으로 ${ccs.length}/${ccs0.length}개국까지만 검사했어요. 나머지는 \`only\`에 넣어서 따로 돌려주세요.\n`;
const tot = ccs.flatMap(cc => res[cc].feeds);
md += `\n**언론 RSS 전체: ${tot.filter(f => f.ok).length}/${tot.length} 성공 · robots.txt 제한 ${tot.filter(f => f.robots.blocked).length}곳 · AI 봇 차단 선언 ${tot.filter(f => f.robots.ai).length}곳**\n\n`;
for (const cc of ccs) {
  const r = res[cc]; md += `<details><summary><b>${cc} ${r.name}</b> — 언론 ${r.feeds.filter(f => f.ok).length}/${r.feeds.length}</summary>\n\n`;
  md += `- 구글 뉴스: ${e(r.gn.ok)} (${r.gn.status}) ${r.gn.sample.map(s => '“' + s + '”').join(' / ')}\n- GDELT: ${e(r.gdelt.ok)} (${r.gdelt.status}) ${r.gdelt.sample.map(s => '“' + s + '”').join(' / ')}\n`;
  for (const f of r.feeds) md += `- ${e(f.ok)} **${f.name}** (${f.status}${f.ok ? `, ${f.n}건, 최신 ${f.newest}` : ''})${f.robots.blocked ? ' ⚠️robots제한' : ''}${f.robots.ai ? ' 🤖AI차단선언' : ''}${f.sample ? `\n  - “${f.sample.slice(0, 80)}”` : ''}\n`;
  md += `\n</details>\n\n`;
}
console.log(md.split('\n').slice(0, 45).join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);

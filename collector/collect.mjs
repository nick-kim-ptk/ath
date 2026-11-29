// 지구 근황 · 매일 자정(KST) 수집기
//  1) 구글 트렌드 "급상승 검색어" RSS (31개국)  1-2) 나라별 구글 뉴스 헤드라인(제목·링크·출처만)  2) Claude가 화제로 정리  3) Supabase에 저장
// 키는 코드에 쓰지 않고 GitHub Secrets에서만 읽어요: ANTHROPIC_API_KEY, SUPABASE_URL, SUPABASE_SECRET_KEY
// DRY_RUN=1 이면 Supabase에는 쓰지 않고 결과만 보여줘요(처음 시험할 때 쓰세요).
import { appendFileSync } from 'node:fs';

const DRY = process.env.DRY_RUN === '1';
const MODEL = process.env.CLAUDE_MODEL || 'claude-haiku-4-5-20251001';
const ONLY = (process.env.ONLY || '').split(',').map(s => s.trim()).filter(Boolean);   // 예: ONLY=JP,KR (시험용)
const { ANTHROPIC_API_KEY, SUPABASE_SECRET_KEY, PEXELS_API_KEY } = process.env;
/* 주소 뒤에 /rest/v1 같은 경로가 붙어 있어도 https://….supabase.co 부분만 써요 */
let SUPABASE_URL = (process.env.SUPABASE_URL || '').trim();
try { if (SUPABASE_URL) SUPABASE_URL = new URL(SUPABASE_URL).origin; } catch { throw new Error('SUPABASE_URL 이 주소 모양이 아니에요: https://xxxx.supabase.co 형태로 넣어주세요'); }
if (!ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY 가 없어요 (GitHub Secrets 확인)');
if (!DRY && (!SUPABASE_URL || !SUPABASE_SECRET_KEY)) throw new Error('SUPABASE_URL / SUPABASE_SECRET_KEY 가 없어요 (GitHub Secrets 확인)');

/* 앱의 나라 코드 -> 구글 트렌드 geo, 한국어 이름, 대표 도시 id (CN은 구글 트렌드가 지원하지 않아 제외) */
const COUNTRIES = {
  KR: ['KR', '한국', 'seoul'], JP: ['JP', '일본', 'tokyo'], US: ['US', '미국', 'newyork'], FR: ['FR', '프랑스', 'paris'],
  UK: ['GB', '영국', 'london'], IT: ['IT', '이탈리아', 'rome'], BR: ['BR', '브라질', 'saopaulo'], AU: ['AU', '호주', 'sydney'],
  TH: ['TH', '태국', 'bangkok'], DE: ['DE', '독일', 'berlin'], ES: ['ES', '스페인', 'madrid'], TR: ['TR', '튀르키예', 'istanbul'],
  CA: ['CA', '캐나다', 'toronto'], MX: ['MX', '멕시코', 'mexicocity'], IN: ['IN', '인도', 'mumbai'], ID: ['ID', '인도네시아', 'jakarta'],
  VN: ['VN', '베트남', 'hochiminh'], SG: ['SG', '싱가포르', 'singapore'], TW: ['TW', '대만', 'taipei'],
  /* 12개국 추가 (앱에 나라가 등록돼 있지 않으면 화제 저장은 건너뛰고 감정 통계만 저장해요) */
  PH: ['PH', '필리핀', 'manila'], MY: ['MY', '말레이시아', 'kualalumpur'], HK: ['HK', '홍콩', 'hongkong'], SA: ['SA', '사우디아라비아', 'riyadh'],
  PL: ['PL', '폴란드', 'warsaw'], NL: ['NL', '네덜란드', 'amsterdam'], AR: ['AR', '아르헨티나', 'buenosaires'], CO: ['CO', '콜롬비아', 'bogota'],
  EG: ['EG', '이집트', 'cairo'], ZA: ['ZA', '남아프리카공화국', 'johannesburg'], NG: ['NG', '나이지리아', 'lagos'], PK: ['PK', '파키스탄', 'karachi']
};
/* 나라별 구글 뉴스 주소 설정 [hl, gl, ceid] */
const GN = {
  KR: ['ko','KR','KR:ko'],
  JP: ['ja','JP','JP:ja'],
  US: ['en-US','US','US:en'],
  UK: ['en-GB','GB','GB:en'],
  FR: ['fr','FR','FR:fr'],
  IT: ['it','IT','IT:it'],
  BR: ['pt-BR','BR','BR:pt-419'],
  AU: ['en-AU','AU','AU:en'],
  TH: ['th','TH','TH:th'],
  DE: ['de','DE','DE:de'],
  ES: ['es','ES','ES:es'],
  TR: ['tr','TR','TR:tr'],
  CA: ['en-CA','CA','CA:en'],
  MX: ['es-419','MX','MX:es-419'],
  IN: ['en-IN','IN','IN:en'],
  ID: ['id','ID','ID:id'],
  VN: ['vi','VN','VN:vi'],
  SG: ['en-SG','SG','SG:en'],
  TW: ['zh-TW','TW','TW:zh-Hant'],
  PH: ['en-PH','PH','PH:en'],
  MY: ['en-MY','MY','MY:en'],
  HK: ['zh-HK','HK','HK:zh-Hant'],
  SA: ['ar','SA','SA:ar'],
  PL: ['pl','PL','PL:pl'],
  NL: ['nl','NL','NL:nl'],
  AR: ['es-419','AR','AR:es-419'],
  CO: ['es-419','CO','CO:es-419'],
  EG: ['ar','EG','EG:ar'],
  ZA: ['en-ZA','ZA','ZA:en'],
  NG: ['en-NG','NG','NG:en'],
  PK: ['en-PK','PK','PK:en']
};
const CATS = ['food', 'tech', 'life', 'culture', 'fashion', 'wellness', 'travel'];
const STATUSES = ['hot', 'rising', 'new', 'talked'];

const kstDate = (d = new Date()) => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10);
const TODAY = kstDate(), STAMP = TODAY.replace(/-/g, '');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(...a);

/* ---------- 1. RSS ---------- */
const tag = (s, t) => { const m = s.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)); return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim() : ''; };
export function parseRss(xml) {
  return xml.split('<item>').slice(1).map(it => ({
    term: tag(it, 'title'),
    traffic: parseInt((tag(it, 'ht:approx_traffic').replace(/[^0-9]/g, '')) || '0', 10),
    news: it.split('<ht:news_item>').slice(1).map(n => ({ title: tag(n, 'ht:news_item_title'), source: tag(n, 'ht:news_item_source'), url: tag(n, 'ht:news_item_url') })).filter(n => n.title)
  })).filter(i => i.term);
}
const RAW = {};   // 나라별 원본 검색어 (감정 통계용)
const META = {};  // 나라별 메모 (뉴스만으로 만들었는지 등)

/* ---------- 1-2. 구글 뉴스 헤드라인 (제목·링크·출처만 가져와요. 기사 본문은 읽지 않아요) ---------- */
export function parseNews(xml) {
  const seen = new Set(), out = [];
  for (const it of xml.split('<item>').slice(1)) {
    let title = tag(it, 'title'); const source = tag(it, 'source'), url = tag(it, 'link');
    if (source && title.endsWith(' - ' + source)) title = title.slice(0, -(source.length + 3));
    if (!title || !url) continue;
    const key = title.toLowerCase().slice(0, 40);
    if (seen.has(key)) continue;
    seen.add(key); out.push({ title: title.slice(0, 160), source: (source || '출처').slice(0, 40), url });
  }
  return out.slice(0, 20);
}
async function fetchT(url, ms = 15000) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try { return await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; earth-lately-collector)' }, signal: c.signal }); } finally { clearTimeout(t); }
}
async function fetchPress(cc) {   // 실패해도 수집은 계속돼요 (빈 목록)
  const g = GN[cc]; if (!g) return [];
  try {
    const r = await fetchT(`https://news.google.com/rss?hl=${g[0]}&gl=${g[1]}&ceid=${encodeURIComponent(g[2])}`);
    if (!r.ok) throw new Error('GN ' + r.status);
    return parseNews(await r.text());
  } catch (e) { log(`  ${cc} 구글 뉴스 건너뜀: ${e.message || e.name}`); return []; }
}
async function fetchTrends(geo) {
  const r = await fetch(`https://trends.google.com/trending/rss?geo=${geo}`, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; earth-lately-collector)' } });
  if (!r.ok) throw new Error('RSS ' + r.status);
  return parseRss(await r.text());
}

/* ---------- 2. Claude ---------- */
async function claude(system, user, maxTokens = 3500) {
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODEL, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] })
    });
    if (r.status === 429 || r.status >= 500) { await sleep(4000 * attempt); continue; }
    if (!r.ok) throw new Error('Claude ' + r.status + ' ' + (await r.text()).slice(0, 200));
    const j = await r.json();
    const text = (j.content || []).map(c => c.text || '').join('');
    const m = text.match(/\{[\s\S]*\}/);
    try {
      if (!m) throw new Error('JSON 없음');
      return JSON.parse(m[0]);
    } catch (e) { lastErr = e; await sleep(1500); continue; }   // 모양이 깨졌으면 같은 요청을 다시 보내요
  }
  throw new Error('Claude 재시도 초과' + (lastErr ? ': ' + lastErr.message : ''));
}

const SYSTEM = `너는 '지구 근황' 앱의 에디터야. 나라별 구글 트렌드 급상승 검색어와 관련 뉴스 제목을 받아서, 한국 사용자가 "지금 그 나라에서 뭐가 화제인지" 한눈에 알 수 있게 정리해.
규칙:
- 입력 항목 중 화제로 소개할 만한 것 3~4개만 골라. 같은 이슈를 가리키는 항목은 하나로 합쳐.
- 제외: 복권 번호, 로그인/사이트 이름 같은 도구성 검색어, 뜻을 알 수 없는 것, 사건·사고·범죄·구속·재판·사망 소식, 재난 피해자 중심 기사, 개인 사생활·가십·연예인 신변 이야기, 선정적인 것. 정치는 사실 전달만 하고 의견은 쓰지 마.
- 소개할 만한 것: 제품·서비스·음식·유행·행사·날씨와 계절 이야기·경기와 대회 결과·경제와 기술 소식처럼 사람들이 함께 이야기하는 주제.
- title은 뉴스 헤드라인이 아니라 '화제의 이름'이야. 12자 안팎의 명사형으로 짧게 (예: '스테이블코인 확산', '가을 곰 출몰'). 사건의 세부 내용은 short와 what에 써.
- 오직 입력으로 받은 뉴스 제목에 담긴 사실만 써. 모르는 건 지어내지 말고, 근거가 부족한 항목은 고르지 마. 숫자·날짜·이름을 새로 만들지 마.
- 기사 문장을 그대로 옮기지 말고 네 말로 짧게 요약해. 한국어, 부드러운 '~요' 체.
- 글 안에서는 큰따옴표(\")를 쓰지 말고 작은따옴표(')를 써. 줄바꿈도 넣지 마.
- 각 화제는 이런 JSON 모양이야 (JSON만 출력, 다른 말 금지):
{"topics":[{"items":[입력 항목 번호들],"keyword":"한국어 키워드 2~8자","slug":"english-kebab-case","title":"화제 이름 12자 안팎","en":"English Title","short":"한 줄 요약 40자 이내","status":"hot|rising|new","category":"food|tech|life|culture|fashion|wellness|travel","area":"그 나라 안의 도시나 지역 이름(나라 이름은 쓰지 말고, 모르면 빈 문자열)","photo":"사진 검색어(영어 2~4단어) 또는 빈 문자열","why":["왜 화제인지 짧은 구 3개"],"what":[{"head":"소제목","text":"한두 문장"},{"head":"","text":""},{"head":"","text":""}],"pr":[보도 번호들],"news":[{"ref":"항목번호:뉴스번호 또는 P번호","title":"기사 제목을 한국어로 옮긴 것","summary":"한 줄 요약"}]}]}
- photo: 이 화제의 분위기를 보여주는 일반적인 장면을 영어 검색어로 (예: 'autumn forest', 'stock market screen', 'tennis court'). 실존 인물 이름, 특정 팀·브랜드·사건 이름은 쓰지 마. 인물·정치·사건이 중심이면 빈 문자열.
- status: 검색량이 가장 크거나 가장 큰 화제는 hot, 나머지는 rising 또는 new. category는 어울리는 걸 고르되 스포츠·사회·날씨는 culture 또는 life.
- news는 화제당 2~3개(없으면 1개). ref는 입력에 있는 번호만 써. 보도 항목(P번호)을 쓸 때 ref는 'P3'처럼 적어.
- 입력 끝에 [오늘의 주요 보도]가 있으면: 검색 항목과 같은 이야기를 다루는 보도의 번호를 pr에 숫자로 적어 (예: "pr":[0,3], 없으면 []). 보도는 맥락 확인용이야. 보도만 있고 검색 항목에 없는 이야기로 화제를 만들지 마. 같은 이야기의 보도가 있으면 news에 1개 포함해.
- JSON의 각 화제에 "pr" 필드를 추가해.`;

function promptFor(cc, items, press = []) {
  const lines = items.map((it, i) => `#${i} ${it.term} (검색량 ${it.traffic}+)\n` + it.news.slice(0, 3).map((n, j) => `  ${i}:${j} [${n.source}] ${n.title}`).join('\n'));
  const pr = press.length ? `\n\n[오늘의 주요 보도 · 구글 뉴스]\n` + press.map((p, i) => `P${i} [${p.source}] ${p.title}`).join('\n') : '';
  return `나라: ${COUNTRIES[cc][1]} (${cc})\n오늘 날짜: ${TODAY}\n\n${lines.join('\n')}${pr}`;
}

/* 한 나라 -> 검증된 화제 목록 */
async function buildCountry(cc, prevSlugs) {
  let items = [], trendErr = '';
  try { items = await fetchTrends(COUNTRIES[cc][0]); } catch (e) { trendErr = e.message; }
  const press = await fetchPress(cc);
  META[cc] = Object.assign(META[cc] || {}, { headlines: press.length });
  let usePress = press;
  if (!items.length) {   // 구글 트렌드가 안 되는 나라는 뉴스 헤드라인만으로 만들어요 (감정 통계는 만들지 않아요)
    if (!press.length) throw new Error('항목 없음' + (trendErr ? ` (트렌드 ${trendErr}, 뉴스도 없음)` : ''));
    items = press.map(p => ({ term: p.title, traffic: 0, news: [{ title: p.title, source: p.source, url: p.url }] }));
    usePress = []; META[cc].newsOnly = true; log(`  ${cc} 트렌드 없음(${trendErr || '빈 목록'}) → 뉴스 헤드라인으로 대체`);
  } else RAW[cc] = items;
  const out = await claude(SYSTEM, promptFor(cc, items, usePress));
  const topics = [], rej = { 근거부족: 0, 뉴스없음: 0, 내용부족: 0, slug없음: 0 };
  for (const t of out.topics || []) {
    const idx = (t.items || []).filter(i => Number.isInteger(i) && items[i]);
    let isPress = false;
    const prList = (Array.isArray(t.pr) ? t.pr : []).filter(i => Number.isInteger(i) && usePress[i]);
    const news = (t.news || []).slice(0, 3).map(n => {
      const ref = String(n.ref || '');
      let src;
      if (/^P\d+$/.test(ref)) { src = usePress[+ref.slice(1)]; if (src) isPress = true; }
      else { const [a, b] = ref.split(':').map(Number); src = items[a]?.news?.[b]; }
      return src && n.title && n.summary ? { title: String(n.title).slice(0, 120), source: src.source || '출처', url: src.url || null, summary: String(n.summary).slice(0, 160) } : null;
    }).filter(Boolean);
    /* Claude가 모양을 조금 다르게 줘도 읽어요: 글자만 / [제목,글] / {head|title, text|body} */
    const what = (Array.isArray(t.what) ? t.what : []).map(w => {
      if (typeof w === 'string') return { head: '무슨 일이에요', text: w };
      if (Array.isArray(w)) return { head: String(w[0] || ''), text: String(w[1] || '') };
      return w ? { head: String(w.head || w.title || ''), text: String(w.text || w.body || w.desc || '') } : null;
    }).filter(w => w && w.text).map(w => ({ head: (w.head || '무슨 일이에요').slice(0, 30), text: w.text.slice(0, 160) })).slice(0, 3);
    const why = (Array.isArray(t.why) ? t.why : []).map(x => typeof x === 'string' ? x : (x && (x.text || x.reason || x.head)) || '').filter(Boolean).map(x => String(x).slice(0, 40)).slice(0, 3);
    if (!idx.length || !t.title || !t.short) { rej.근거부족++; continue; }   // 근거가 부족하면 버려요
    if (!news.length) { rej.뉴스없음++; continue; }
    if (!what.length || !why.length) { rej.내용부족++; if (!rej.예시) rej.예시 = `${Object.keys(t).join(',')} | what=${JSON.stringify(t.what).slice(0, 80)} | why=${JSON.stringify(t.why).slice(0, 60)}`; continue; }
    const slug = String(t.slug || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    if (!slug) { rej.slug없음++; continue; }
    topics.push({
      slug, keyword: String(t.keyword || t.title).slice(0, 16), title: String(t.title).slice(0, 30), en: String(t.en || t.title).slice(0, 40), short: String(t.short).slice(0, 60),
      status: STATUSES.includes(t.status) ? t.status : 'rising', category: CATS.includes(t.category) ? t.category : 'life',
      area: (a => (Object.values(COUNTRIES).some(c => c[1] === a) ? '' : a))(String(t.area || '').trim().slice(0, 12)), photoQuery: String(t.photo || '').replace(/[^\w\s-]/g, ' ').trim().slice(0, 40), why, what, news,
      traffic: Math.max(...idx.map(i => items[i].traffic)), press: !!usePress.length && (isPress || prList.length > 0)
    });
  }
  if (!topics.length) throw new Error(`쓸 만한 화제가 없어요 (후보 ${items.length}개 중 Claude가 고른 ${(out.topics || []).length}개, 버려진 이유: ${JSON.stringify(rej)}, 상위 검색어: ${items.slice(0, 5).map(i => i.term).join(' / ')})`);
  topics.sort((a, b) => b.traffic - a.traffic);
  topics.slice(0, 4).forEach((t, i) => { if (i === 0) t.status = 'hot'; else if (t.status === 'hot') t.status = 'rising'; if (prevSlugs.has(t.slug) && i > 0) t.status = 'talked'; });
  return topics.slice(0, 4);
}


/* ---------- 감정 통계 (대시보드용) ----------
   화제로 뽑힌 것만이 아니라 그날 나라별 인기 검색어 전체를 긍정/중립/부정으로 나눠요.
   (화제 선별은 사건·사고를 걸러내서, 그것만 세면 늘 긍정으로 쏠려요)
   실패해도 화제 수집은 그대로 진행돼요. */
const SENT_SYSTEM = `너는 뉴스 분위기 분류기이자 한국어 에디터야. 나라별 인기 검색어와 관련 뉴스 제목을 받아서, 검색어마다 아래 세 가지를 만들어.
1) v: 그 소식의 분위기
- positive: 우승·성과·출시·축제·경사·호재처럼 대체로 반가운 소식
- negative: 사고·사망·범죄·재난·전쟁·갈등·논란·악재·패배·가격 급등 같은 걱정스럽거나 안 좋은 소식
- neutral: 날씨·일정·경기 예고·단순 정보·도구성 검색어(로그인, 복권 번호 등)처럼 어느 쪽도 아닌 것. 모르겠으면 neutral.
2) ko: 한국 사람이 보기 쉬운 한국어 화제 이름. 12자 안팎의 명사형으로 짧게. 번역투가 아니라 한국 뉴스에서 쓰는 자연스러운 표현으로, 인명·팀·브랜드는 한국에서 쓰는 표기(없으면 원어)로.
3) sum: 뉴스 제목이 말하는 내용을 한국어 한 줄로 요약 (40자 이내, '~요' 체).
- 판단과 요약의 근거는 입력의 뉴스 제목뿐이야. 제목에 없는 사실·숫자·날짜는 절대 만들지 마. 뉴스 제목이 없으면 sum은 빈 문자열로.
- 글 안에서는 큰따옴표(\")를 쓰지 말고 작은따옴표(')를 써. 줄바꿈도 넣지 마.
JSON만 출력해: {"s":[{"i":0,"v":"positive|neutral|negative","ko":"한국어 이름","sum":"한 줄 요약"}]}  (모든 번호를 빠짐없이)`;
async function classifySentiment(cc) {
  const items = (RAW[cc] || []).slice(0, 25);
  if (!items.length) return [];
  const body = items.map((it, i) => `#${i} ${it.term}${it.news[0] ? ' | ' + it.news[0].title : ''}`).join('\n');
  const out = await claude(SENT_SYSTEM, `나라: ${COUNTRIES[cc][1]}\n\n${body}`, 4500);
  const ok = new Set(['positive', 'neutral', 'negative']);
  const seen = new Map((out.s || []).filter(x => Number.isInteger(x.i) && items[x.i] && ok.has(x.v)).map(x => [x.i, x]));
  const clean = t => String(t || '').replace(/[\r\n]+/g, ' ').trim();
  return items.map((it, i) => ({ day: TODAY, cc, term: it.term.slice(0, 80), traffic: it.traffic || 0, sentiment: seen.get(i)?.v || 'neutral', headline: it.news[0] ? it.news[0].title.slice(0, 140) : null, term_ko: clean(seen.get(i)?.ko).slice(0, 40) || null, summary_ko: clean(seen.get(i)?.sum).slice(0, 100) || null }));
}

/* ---------- 사진 (Pexels 무료 스톡 사진) ---------- */
const usedPhotos = new Set();
async function findPhoto(query) {
  if (!PEXELS_API_KEY || !query) return null;
  try {
    const r = await fetch(`https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&per_page=8&orientation=landscape`, { headers: { Authorization: PEXELS_API_KEY } });
    if (!r.ok) return null;
    const j = await r.json();
    const p = (j.photos || []).find(x => !usedPhotos.has(x.id) && x.width >= 1000);
    if (!p) return null;
    usedPhotos.add(p.id);
    return { url: p.src.large, credit: String(p.photographer || '').slice(0, 40), link: p.url };
  } catch { return null; }
}

/* ---------- 3. Supabase ---------- */
const H = { apikey: SUPABASE_SECRET_KEY, Authorization: 'Bearer ' + SUPABASE_SECRET_KEY, 'content-type': 'application/json' };
async function sb(method, path, body, prefer) {
  const r = await fetch(SUPABASE_URL + '/rest/v1/' + path, { method, headers: { ...H, ...(prefer ? { Prefer: prefer } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(`Supabase ${method} ${path.split('?')[0]} ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.status === 204 ? null : r.json().catch(() => null);
}
const hash = s => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);


/* ---------- 4. 유튜브 인기 영상 (별도 단계: 실패해도 기존 수집에는 영향 없어요) ---------- */
const YT_KEY = (process.env.YOUTUBE_API_KEY || '').trim();
const YT_ALL = 5, YT_NEWS = 3;   // 나라마다 전체 인기 5개 + 뉴스·정치(카테고리 25) 3개
async function ytChart(cc, catId, n) {
  const u = new URL('https://www.googleapis.com/youtube/v3/videos');
  u.search = new URLSearchParams({ part: 'snippet,statistics', chart: 'mostPopular', regionCode: cc === 'UK' ? 'GB' : cc, maxResults: String(Math.max(n, 10)), ...(catId ? { videoCategoryId: catId } : {}), key: YT_KEY }).toString();
  const r = await fetchT(u.toString(), 20000);
  if (r.status === 403) { const t = await r.text(); if (/quota/i.test(t)) { const e = new Error('유튜브 일일 한도 초과'); e.fatal = true; throw e; } throw new Error('HTTP 403 (키 제한/사용 설정 확인)'); }
  if (r.status === 400 || r.status === 404) return [];    // 이 나라엔 해당 차트가 없어요
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  return (j.items || []).map(v => ({ video_id: v.id, title: String(v.snippet?.title || '').slice(0, 200), channel: String(v.snippet?.channelTitle || '').slice(0, 100), published_at: v.snippet?.publishedAt || null,
    views: +(v.statistics?.viewCount || 0), thumb: v.snippet?.thumbnails?.medium?.url || v.snippet?.thumbnails?.high?.url || v.snippet?.thumbnails?.default?.url || '' })).filter(v => v.video_id && v.title && v.thumb).slice(0, n);
}
async function youtubeStep(targets) {
  const got = {}; let nAll = 0, nNews = 0, noNews = [], fail = [];
  for (const cc of targets) {
    try {
      const all = await ytChart(cc, null, YT_ALL);
      let news = []; try { news = await ytChart(cc, '25', YT_NEWS); } catch (e) { if (e.fatal) throw e; log(`  유튜브 ${cc} 뉴스 차트 실패:`, e.message); }
      if (!news.length) noNews.push(cc);
      got[cc] = { all, news }; nAll += all.length; nNews += news.length;
    } catch (e) { if (e.fatal) { fail.push(cc + '(한도)'); break; } fail.push(cc); log(`  유튜브 ${cc} 실패:`, e.message); }
    await new Promise(r => setTimeout(r, 120));
  }
  if (!DRY && Object.keys(got).length) {
    try {
      for (const [cc, g] of Object.entries(got)) for (const [kind, list] of [['all', g.all], ['news', g.news]]) {
        if (kind === 'all' && !list.length) continue;      // 받아오지 못했으면 어제 것을 그대로 둬요
        await sb('DELETE', `youtube_popular?cc=eq.${cc}&kind=eq.${kind}`);
        if (list.length) await sb('POST', 'youtube_popular', list.map((v, i) => ({ cc, kind, rank: i + 1, ...v, fetched_day: TODAY })), 'return=minimal');
      }
    } catch (e) { log('유튜브 저장 건너뜀 (19_youtube.sql 실행했는지 확인):', e.message); fail.push('저장'); }
  }
  return `\n\n유튜브 인기 영상: ${Object.keys(got).length}개국 · 전체 ${nAll}개 · 뉴스·정치 ${nNews}개${noNews.length ? ` (뉴스 차트 없는 나라: ${noNews.join(', ')})` : ''}${fail.length ? `\n유튜브 실패: ${fail.join(', ')}` : ''}`;
}

export async function main() {
  const targets = Object.keys(COUNTRIES).filter(cc => !ONLY.length || ONLY.includes(cc));
  /* 어제 있던 slug (같은 화제가 이어지면 ONGOING) */
  const prev = {};
  if (!DRY) (await sb('GET', 'trends?select=cc,keyword_id&is_sample=eq.false')).forEach(r => { (prev[r.cc] = prev[r.cc] || new Set()).add(r.keyword_id); });

  const results = {}, failed = [];
  for (const cc of targets) {
    try { results[cc] = await buildCountry(cc, prev[cc] || new Set()); log(`✓ ${cc} 화제 ${results[cc].length}개`); }
    catch (e) { failed.push(`${cc}: ${e.message}`); log(`✗ ${cc} ${e.message}`); }
    await sleep(1500);
  }
  const done = Object.keys(results);
  if (!done.length) throw new Error('모든 나라가 실패했어요');
  /* 앱(DB)에 나라·도시가 등록된 곳만 화제를 저장해요. 아직 없는 나라는 감정 통계만 저장해요 */
  let saveCcs = done, notReg = [];
  if (!DRY) {
    const [cs, cts] = await Promise.all([sb('GET', 'countries?select=cc'), sb('GET', 'cities?select=id')]);
    const regC = new Set(cs.map(r => r.cc)), regT = new Set(cts.map(r => r.id));
    saveCcs = done.filter(cc => regC.has(cc) && regT.has(COUNTRIES[cc][2]));
    notReg = done.filter(cc => !saveCcs.includes(cc));
    if (notReg.length) log('앱에 아직 등록되지 않아 화제 저장을 건너뛰는 나라:', notReg.join(', '));
  }

  /* 나라 사이에 같은 이야기면 한 키워드로 묶기 */
  const flat = done.flatMap(cc => results[cc].map((t, i) => ({ id: `${cc}#${i}`, cc, t })));
  try {
    const g = await claude('같은 이야기를 다루는 화제를 서로 다른 나라끼리 묶는 도우미야. JSON만 출력해.',
      `아래는 나라별 화제야. 서로 다른 나라에서 실질적으로 같은 사건·주제인 것만 묶어줘(비슷한 분야라는 이유만으로는 묶지 마).\n` +
      flat.map(f => `${f.id} | ${f.t.keyword} | ${f.t.title} | ${f.t.slug}`).join('\n') +
      `\n\n출력: {"groups":[{"slug":"english-kebab","title":"한국어 키워드 2~8자","members":["KR#0","JP#1"]}]} (묶을 게 없으면 {"groups":[]})`, 1500);
    for (const grp of g.groups || []) {
      const ms = (grp.members || []).map(id => flat.find(f => f.id === id)).filter(Boolean);
      if (new Set(ms.map(m => m.cc)).size < 2) continue;
      const slug = String(grp.slug || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
      if (!slug) continue;
      ms.forEach(m => { m.t.slug = slug; m.t.keyword = String(grp.title || m.t.keyword).slice(0, 16); });
    }
  } catch (e) { log('묶기 단계 건너뜀:', e.message); }

  /* 사진 찾기 (키가 없으면 건너뛰어요) */
  for (const cc of done) for (const t of results[cc]) { t.photo = await findPhoto(t.photoQuery); await sleep(300); }

  /* 감정 통계 (실패해도 계속) */
  const sentRows = [];
  for (const cc of done) { try { sentRows.push(...await classifySentiment(cc)); } catch (e) { log(`감정 분류 건너뜀 ${cc}:`, e.message); } await sleep(800); }
  const tally = sentRows.reduce((m, r) => (m[r.sentiment] = (m[r.sentiment] || 0) + 1, m), {});
  log('감정 통계:', JSON.stringify(tally), `(${sentRows.length}건)`);
  const statRows = done.map(cc => {
    const m = META[cc] || {}, raw = m.newsOnly ? [] : (RAW[cc] || []);
    return { day: TODAY, cc, trend_items: raw.length, related_articles: raw.reduce((n, i) => n + i.news.length, 0), headlines: m.headlines || 0,
      topics: results[cc].length, press_topics: results[cc].filter(t => t.press).length, sentiment_items: sentRows.filter(r => r.cc === cc).length, news_only: !!m.newsOnly };
  });
  const sum = k => statRows.reduce((n, r) => n + r[k], 0);
  log(`수집 원천 자료 ${sum('trend_items') + sum('related_articles') + sum('headlines')}건 (검색어 ${sum('trend_items')} · 연관 기사 ${sum('related_articles')} · 보도 헤드라인 ${sum('headlines')}) → 화제 ${sum('topics')}개`);

  if (DRY) {
    console.log(JSON.stringify(Object.fromEntries(done.map(cc => [cc, results[cc]])), null, 1));
  } else {
    /* 새 행을 먼저 넣고, 그 나라의 예전 행(샘플 포함)을 지워서 빈 시간이 없게 해요 */
    const kws = new Map();
    flat.filter(f => saveCcs.includes(f.cc)).forEach(f => kws.set(f.t.slug, f.t.keyword));
    if (kws.size) await sb('POST', 'keywords?on_conflict=id', [...kws].map(([id, title]) => ({ id, title })), 'resolution=merge-duplicates,return=minimal');
    for (const cc of saveCcs) {
      const rows = results[cc].map((t, i) => ({
        id: `${cc.toLowerCase()}-${STAMP}-${i + 1}`, keyword_id: t.slug, cc, city_id: COUNTRIES[cc][2], area: t.area || null,
        title: t.title, title_en: t.en, short_desc: t.short, status: t.status, category: t.category, pattern: hash(t.title) % 8,
        why: t.why, what: t.what, heat: Math.round(Math.log10(Math.max(t.traffic, 10)) * 100) / 100, is_sample: false, image_url: t.photo ? t.photo.url : null, image_credit: t.photo ? t.photo.credit : null, image_link: t.photo ? t.photo.link : null,
        published_at: new Date().toISOString(), expires_at: new Date(Date.now() + 36 * 3600e3).toISOString()
      }));
      await sb('POST', 'trends?on_conflict=id', rows, 'resolution=merge-duplicates,return=minimal');
      const ids = rows.map(r => r.id);
      await sb('DELETE', `trend_news?trend_id=in.(${ids.join(',')})`);
      const news = results[cc].flatMap((t, i) => t.news.map(n => ({ trend_id: ids[i], title: n.title, source: n.source, published_on: TODAY, summary: n.summary, url: n.url, is_sample: false })));
      await sb('POST', 'trend_news', news, 'return=minimal');
      await sb('DELETE', `trends?cc=eq.${cc}&id=not.in.(${ids.join(',')})`);
    }
    if (sentRows.length) {
      const save = rows => (async () => { for (let i = 0; i < rows.length; i += 200) await sb('POST', 'sentiment_daily?on_conflict=day,cc,term', rows.slice(i, i + 200), 'resolution=merge-duplicates,return=minimal'); })();
      try { await save(sentRows); }
      catch (e) {
        log('감정 통계 저장 실패, 한국어 칸 없이 다시 시도해요 (16_sentiment_ko.sql 실행했는지 확인):', e.message);
        try { await save(sentRows.map(({ term_ko, summary_ko, ...r }) => r)); } catch (e2) { log('감정 통계 저장 실패 (15_sentiment.sql 실행했는지 확인):', e2.message); }
      }
    }
    /* 수집 통계(대시보드의 '몇 건을 모아서 몇 건으로 줄였나'용). 실패해도 계속해요 */
    try { await sb('POST', 'collect_stats_daily?on_conflict=day,cc', statRows, 'resolution=merge-duplicates,return=minimal'); }
    catch (e) { log('수집 통계 저장 건너뜀 (18_collect_stats.sql 실행했는지 확인):', e.message); }
    /* 어디에도 안 쓰이고 아무도 Keep하지 않은 키워드는 정리 */
    const [allKw, used, kept] = await Promise.all([sb('GET', 'keywords?select=id'), sb('GET', 'trends?select=keyword_id'), sb('GET', 'keeps?select=keyword_id')]);
    const live = new Set([...used.map(r => r.keyword_id), ...kept.map(r => r.keyword_id)]);
    const orphan = allKw.map(r => r.id).filter(id => !live.has(id));
    for (let i = 0; i < orphan.length; i += 50) await sb('DELETE', `keywords?id=in.(${orphan.slice(i, i + 50).map(encodeURIComponent).join(',')})`);
  }

  let ytInfo = '';
  if (YT_KEY) { try { ytInfo = await youtubeStep(targets); } catch (e) { log('유튜브 수집 건너뜀:', e.message); ytInfo = '\n\n유튜브 수집 건너뜀: ' + e.message; } }
  else log('YOUTUBE_API_KEY 가 없어서 유튜브 수집은 건너뛰어요');
  const summary = `## 수집 결과 (${TODAY}${DRY ? ', 시험 실행: 저장 안 함' : ''})\n성공 ${done.length}개국 / 실패 ${failed.length}개국 · 감정 통계 ${sentRows.length}건 (긍정 ${tally.positive || 0} / 중립 ${tally.neutral || 0} / 부정 ${tally.negative || 0})\n\n` +
    done.map(cc => `- **${cc}**${META[cc]?.newsOnly ? ' (뉴스 기반)' : ''}${notReg.includes(cc) ? ' (앱 미등록: 저장 안 함)' : ''} ${results[cc].map(t => `${t.title}(${t.status}${t.press ? ', 검색+보도' : ''}${t.photo ? ', 사진 있음' : ''})`).join(', ')}`).join('\n') +
    `\n\n수집한 원천 자료 ${sum('trend_items') + sum('related_articles') + sum('headlines')}건 (검색어 ${sum('trend_items')} · 연관 기사 ${sum('related_articles')} · 보도 헤드라인 ${sum('headlines')}) → 화제 ${sum('topics')}개 · 감정 분류 ${sum('sentiment_items')}건` +
    `\n검색+보도 동시 확인된 화제: ${done.reduce((n, cc) => n + results[cc].filter(t => t.press).length, 0)} / ${done.reduce((n, cc) => n + results[cc].length, 0)}` +
    (notReg.length ? `\n앱에 등록되지 않은 나라(화제 저장 건너뜀, 감정 통계는 저장): ${notReg.join(', ')}` : '') + (failed.length ? `\n\n실패:\n${failed.map(f => '- ' + f).join('\n')}` : '') + '\n';
  const summaryAll = summary + ytInfo;
  console.log(summaryAll);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryAll);
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e); process.exit(1); });

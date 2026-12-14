/* Mayathlet — /api/coach
 * - chat: Gemini (free-tier flash models) + RAG over the coach library (MiniLM embeddings,
 *   computed with the same model the browser uses for query embedding).
 * - plan: returns a structured 7-day weekly plan (same table format as the app).
 * The Gemini key never reaches the client.
 */
const fs = require('fs');
const path = require('path');

const GEMINI_KEY = process.env.GEMINI_API_KEY || '';
const ALLOWED_ORIGINS = new Set((process.env.ALLOWED_ORIGINS || 'https://mayathlet.vercel.app,https://mayathlet-bio-fast.vercel.app').split(',').map(x => x.trim()).filter(Boolean));
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 20;
const rateBuckets = new Map();
const MODELS = ['gemini-flash-lite-latest', 'gemini-3.5-flash-lite', 'gemini-flash-latest', 'gemini-3.1-flash-lite', 'gemini-3.8-flash'];
const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';

const SRC_NAMES = {
  '1.pdf': 'Health-Promoting Sports Coach — Implementation Guide',
  '2.pdf': 'Physical Activity & Sedentary Behaviour — Brief for Older People',
  '3.pdf': 'Habitual Physical Activity and Health — WHO European Series No. 6',
  '4.pdf': 'WHO Guidelines on Physical Activity & Sedentary Behaviour',
  '5.pdf': 'WHO Guidelines — Children Under 5 (Activity, Sedentary Behaviour & Sleep)',
  '6.pdf': 'WHO Physical Activity Fact Sheet'
};

const LANG_NAMES = { fa: 'Persian (Farsi)', en: 'English', fr: 'French', es: 'Spanish', de: 'German', tr: 'Turkish', ar: 'Arabic', zh: 'Chinese' };

/* ---------------- RAG data (bundled via vercel.json includeFiles) ---------------- */
let RAG = null;
function findData(name) {
  const cands = [
    path.join(__dirname, '_data', name),
    path.join(__dirname, '..', '_data', name),
    path.join(process.cwd(), 'api', '_data', name),
    path.join(process.cwd(), '_data', name)
  ];
  for (const c of cands) { try { if (fs.existsSync(c)) return c; } catch (e) {} }
  return null;
}
function readNpy(p) {
  const buf = fs.readFileSync(p);
  const hlen = buf.readUInt16LE(8);
  const hdr = JSON.parse(buf.slice(10, 10 + hlen).toString('latin1').trim().replace(/,\s*}$/, '}'));
  const n = hdr.shape[0], dim = hdr.shape[1];
  return { n, dim, data: new Float32Array(buf.buffer, buf.byteOffset + 10 + hlen, n * dim) };
}
function loadRag() {
  if (RAG) return RAG;
  const cj = findData('chunks.json'), np = findData('embeddings_minilm.npy');
  if (!cj || !np) throw new Error('rag data missing');
  const chunks = JSON.parse(fs.readFileSync(cj, 'utf8'));
  const emb = readNpy(np);
  RAG = { docs: chunks.documents || [], metas: chunks.metadatas || [], emb };
  return RAG;
}

/* ---------------- retrieval: cosine (MiniLM qvec) + keyword hybrid ---------------- */
function tokenize(q) {
  return String(q || '').toLowerCase().split(/[\s.,!?؟،;:()\[\]"'،]+/).filter(w => w.length > 2).slice(0, 24);
}
function retrieve(question, qvec, k) {
  /* graceful degradation: if the bundled RAG data is absent (fresh deployment
     without api/_data), the coach still answers via Gemini — just without the
     book context — instead of failing the whole request. */
  let rag;
  try { rag = loadRag(); } catch (e) { return []; }
  const { docs, metas, emb } = rag;
  const n = emb.n, dim = emb.dim;
  const kw = tokenize(question);
  const scores = new Float64Array(n);
  let haveVec = Array.isArray(qvec) && qvec.length === dim && qvec.some(x => x !== 0);
  if (haveVec) {
    for (let i = 0; i < n; i++) {
      let s = 0; const off = i * dim;
      for (let j = 0; j < dim; j++) s += qvec[j] * emb.data[off + j];
      scores[i] = s;
    }
  }
  if (kw.length) {
    const low = docs.map(d => d.toLowerCase());
    for (let i = 0; i < n; i++) {
      let hits = 0;
      for (const w of kw) if (low[i].indexOf(w) >= 0) hits++;
      scores[i] += 0.6 * (hits / kw.length);
    }
  }
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => scores[b] - scores[a]);
  const out = [];
  for (const i of idx) {
    if (out.length >= k) break;
    if (scores[i] < (haveVec ? 0.24 : 0.2)) break;
    out.push({ i, score: scores[i] });
  }
  return out;
}

/* ---------------- Gemini ---------------- */
async function gemini(model, body, timeoutMs) {
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), Math.max(4000, timeoutMs || 16000));
  try {
    const r = await fetch(API_BASE + model + ':generateContent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_KEY },
      body: JSON.stringify(body),
      signal: ctl.signal
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error('gemini ' + r.status + ' ' + ((j.error && j.error.message) || '')); e.status = r.status; throw e; }
    const parts = j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts;
    const text = parts && parts.map(p => p.text || '').join('');
    if (!text) { const e = new Error('gemini empty answer'); e.status = 502; throw e; }
    return text;
  } finally { clearTimeout(to); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
/* Per model: up to 2 attempts, with the 2nd only for transient 503/429 capacity errors
   (Google rejects those before free-tier quota is consumed, so a retry is free).
   Per-call cap of 9000ms (was 5000) lets slow-but-alive models answer instead of aborting;
   the budget check keeps the whole chain inside maxDuration. */
async function askGemini(body, budgetMs, perCallMax) {
  const budget = budgetMs || 27000, cap = perCallMax || 9000;
  const t0 = Date.now();
  const errs = [];
  let hardFail = false;
  for (const m of MODELS) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const remaining = budget - (Date.now() - t0);
      if (remaining < 4500) break;
      try { return await gemini(m, body, Math.min(cap, remaining)); } catch (e) {
        errs.push(m + (attempt > 1 ? ' (retry)' : '') + ': ' + (e.status || '') + ' ' + String(e.message || e).slice(0, 100));
        if (e.status === 400 && /API key/i.test(e.message)) { hardFail = true; break; }
        const transient = e.status === 503 || e.status === 429;
        if (!transient || attempt === 2) break;
        if (Date.now() - t0 < budget - 1000) await sleep(300);
      }
    }
    if (hardFail) break;
    if (Date.now() - t0 < budget - 1000) await sleep(250);
  }
  throw new Error('all models failed | ' + errs.join(' || '));
}
const cleanMd = t => String(t || '').replace(/\*\*([^*]*)\*\*/g, '$1').replace(/\*([^*]*)\*/g, '$1').replace(/\[\s*\d{1,2}\s*(?:[,،;]\s*\d{1,2}\s*)*\]/g, '').replace(/\[(?:WHO|ACSM|AASM|World Health Organization|[A-Z][A-Za-z .&-]{2,40},?\s*(?:19|20)\d{2}[a-z]?)\]/gi, '').replace(/\((?:WHO|ACSM|AASM|World Health Organization|[A-Z][A-Za-z .&-]{2,40}),?\s*(?:19|20)\d{2}[a-z]?\)/gi, '').replace(/^#+\s*/gm, '').trim();

/* Remove any trailing references/bibliography section the model may still emit,
   despite the system instruction (the chat UI shows the answer as-is).
   Covers: a header line followed by a section, a bare trailing header, and a
   trailing "Source(s): …" / "منابع: …" line — in all 8 UI languages. */
function stripRefs(t) {
  let s = String(t || '').trim();
  const HEAD = '(?:references|références|referencias|referências|quellen|kaynaklar|المراجع|منابع|bibliography|bibliographie|fuentes|参考文献|参考资料|sources|source)';
  /* header alone on its own line (optionally with a colon) + everything after it = section */
  const reSect = new RegExp('(?:^|\\n)[\\t ]*' + HEAD + '\\s*:?\\s*\\n[\\s\\S]*$', 'i');
  /* bare header as the very last line */
  const reHead = new RegExp('(?:^|\\n)[\\t ]*' + HEAD + '\\s*:?\\s*$', 'i');
  /* trailing single line "Source(s): …" / "منابع: …" */
  const reLine = new RegExp('(?:^|\\n)[\\t ]*' + HEAD + '\\s*:[^\\n]*$', 'i');
  const before = s;
  s = s.replace(reSect, '').replace(reHead, '').replace(reLine, '');
  if (s !== before) s = s.replace(/\n{3,}/g, '\n\n').trim();
  return s;
}

/* ---------------- handlers ---------------- */
function systemForChat(lang) {
  const lname = LANG_NAMES[lang] || 'English';
  return 'You are the Mayathlet AI Coach — an expert, warm and encouraging sports coach, talent scout and health guardian. ' +
    'ALWAYS answer in ' + lname + '. ' +
    'Style rules: plain text only — NO markdown, NO asterisks (*), NO hashes (#), NO bold, NO bullet symbols. ' +
    'NEVER include citations, source names, reference numbers, author-year references, footnotes, a bibliography, or any References/Sources/منابع section — the user must never see any references at all. Do not cite individual sentences or paragraphs. ' +
    'Keep answers practical and under 160 words. Use the BOOK CONTEXT below when it is relevant; otherwise rely on your own sports-science expertise. Never invent sources or claim a source supports something not present in the context. ' +
    'If the question involves pain, injury or a medical condition, include a short safety note recommending a professional.';
}
function contextBlock(rag) {
  if (!rag.length) return '';
  const parts = rag.map(({ i }) => {
    const d = String(loadRag().docs[i] || '').replace(/\s+/g, ' ').slice(0, 600);
    const m = loadRag().metas[i] || {};
    const src = SRC_NAMES[m.source] || m.source || 'book';
    return '- [' + src + (m.page != null ? ', page ' + m.page : '') + '] ' + d;
  });
  return '\n\nBOOK CONTEXT (from the coach library):\n' + parts.join('\n');
}
function planPrompt(lang, profile) {
  const lname = LANG_NAMES[lang] || 'English';
  return 'You are the Mayathlet weekly planner. Return ONLY a valid JSON object — no markdown fences, no commentary. ' +
    'Schema: {"days":[{"k":"str|ski|car|mob|rest","min":number,"pr":"string"}]} with EXACTLY 7 items (index 0 = Monday ... 6 = Sunday). ' +
    'Rules: "k" is the session type (str=strength, ski=skill/technique, car=cardio, mob=mobility, rest=rest day). ' +
    'Include at least 1 rest day; vary the other days; respect the athlete profile below. ' +
    '"min" = planned minutes (20-120). "pr" = a SHORT concrete description of what to practice that day, max 90 characters, written in ' + lname + '. ' +
    'Tailor type, duration and practice content to the athlete profile (sports, goal, readiness, age, size, stats).';
}

module.exports = async (req, res) => {
  const origin = req.headers.origin || '';
  if (origin && !ALLOWED_ORIGINS.has(origin)) return res.status(403).json({ error: 'origin not allowed' });
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'method not allowed' });

  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = forwarded || String(req.headers['x-real-ip'] || 'unknown');
  const now = Date.now();
  for (const [key, bucket] of rateBuckets) if (now - bucket.start >= RATE_WINDOW_MS) rateBuckets.delete(key);
  const bucket = rateBuckets.get(ip);
  if (bucket && now - bucket.start < RATE_WINDOW_MS && bucket.count >= RATE_MAX) {
    res.setHeader('Retry-After', String(Math.ceil((RATE_WINDOW_MS - (now - bucket.start)) / 1000)));
    return res.status(429).json({ error: 'rate limit exceeded' });
  }
  if (!bucket || now - bucket.start >= RATE_WINDOW_MS) rateBuckets.set(ip, { start: now, count: 1 });
  else bucket.count++;

  let body = {};
  try {
    body = await req.body ? (typeof req.body === 'string' ? JSON.parse(req.body) : req.body) : {};
    if (!body || typeof body !== 'object' || Array.isArray(body)) return res.status(400).json({ error: 'invalid request body' });
    if (Buffer.byteLength(JSON.stringify(body), 'utf8') > 20_000) return res.status(413).json({ error: 'request too large' });
  } catch (e) { return res.status(400).json({ error: 'bad json' }); }
  if (!GEMINI_KEY) return res.status(503).json({ error: 'AI service is not configured' });
  const lang = ['fa', 'en', 'fr', 'es', 'de', 'tr', 'ar', 'zh'].includes(body.lang) ? body.lang : 'en';

  if (body.mode === 'plan') {
    try {
      const prof = body.profile && typeof body.profile === 'object' && !Array.isArray(body.profile) ? body.profile : {};
      const prompt = planPrompt(lang, prof) + '\n\nATHLETE PROFILE: ' + JSON.stringify(prof).slice(0, 1800);
      const txt = await askGemini({
        systemInstruction: { parts: [{ text: prompt }] },
        contents: [{ role: 'user', parts: [{ text: 'Build the weekly plan for this athlete.' }] }],
        generationConfig: { temperature: 0.55, maxOutputTokens: 2500, responseMimeType: 'application/json' }
      }, 27000, 9000);
      let j;
      try { j = JSON.parse(txt); } catch (e) { j = JSON.parse(String(txt).replace(/```json|```/g, '').trim()); }
      const OKK = ['str', 'ski', 'car', 'mob', 'rest'];
      let days = Array.isArray(j.days) ? j.days : (Array.isArray(j) ? j : null);
      if (!days || days.length < 7) throw new Error('bad plan shape');
      days = days.slice(0, 7).map(d => {
        const k = OKK.indexOf(d && d.k) >= 0 ? d.k : 'mob';
        const min = k === 'rest' ? 0 : Math.max(15, Math.min(150, Math.round(+d.min || 45)));
        const pr = String(d && d.pr || '').replace(/\s+/g, ' ').slice(0, 110);
        return { k, min, pr };
      });
      return res.status(200).json({ days });
    } catch (e) {
      return res.status(502).json({ error: 'plan failed', detail: String(e.message || e).slice(0, 200) });
    }
  }

  /* default: chat */
  const question = String(body.question || '').trim();
  if (!question) return res.status(400).json({ error: 'empty question' });
  try {
    const qvec = Array.isArray(body.qvec) && body.qvec.length === 384 && body.qvec.every(x => Number.isFinite(x) && Math.abs(x) <= 10) ? body.qvec : null;
    const rag = retrieve(question, qvec, 6);
    const sys = systemForChat(lang) + contextBlock(rag);
    const contents = [];
    (Array.isArray(body.history) ? body.history.slice(-6) : []).forEach(h => {
      if (h && h.q) contents.push({ role: 'user', parts: [{ text: String(h.q).slice(0, 500) }] });
      if (h && h.a) contents.push({ role: 'model', parts: [{ text: String(h.a).slice(0, 700) }] });
    });
    contents.push({ role: 'user', parts: [{ text: question.slice(0, 800) }] });
    const raw = await askGemini({
      systemInstruction: { parts: [{ text: sys }] },
      contents,
      generationConfig: { temperature: 0.65, maxOutputTokens: 1500 }
    }, 27000, 9000);
    const answer = stripRefs(cleanMd(raw));
    return res.status(200).json({ answer });
  } catch (e) {
    return res.status(502).json({ error: 'coach unavailable', detail: String(e.message || e).slice(0, 200) });
  }
};

module.exports._debug = { loadRag, retrieve, SRC_NAMES };

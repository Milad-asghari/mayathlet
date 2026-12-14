/* Mayathlet - /api/serve
 * Serves the single-page app with small, surgical fixes applied to index.html at
 * request time (patched result is cached in module scope after the first call).
 * index.html itself is intentionally NOT edited: it is ~2.9 MB (mostly the embedded
 * exercise database) and the patches below are precise string replacements that are
 * easy to review and to revert.
 *
 * Fixes applied (all inside the MAYA AI-extension block):
 *  1. "canvas.getContext is not a function" in the Talent section:
 *     MAYA.analyzeVideo called MAYA.drawPose(drawTo, lm) with drawTo = the mvCard
 *     callback FUNCTION (drawOnPreview), not a canvas element - so the analysis
 *     crashed with a thrown error on the first detected frame. Now the callback is
 *     invoked as a function, and any drawing error can never abort an analysis.
 *  2. Technique analysis "never detects athletes" (same pipeline):
 *     a) unreadable video files (e.g. HEVC .mov in browsers without HEVC support)
 *        resolved onloadeddata/onerror with a broken video and reported the
 *        misleading "No athlete detected" - now returns nodata and the UI shows a
 *        dedicated "video could not be processed" message;
 *     b) a detectForVideo() failure right after a seek (video frame not ready yet)
 *        skipped the frame - now retried once after 120 ms;
 *     c) landmark visibility gate relaxed 0.45 -> 0.3 and MediaPipe detector
 *        thresholds lowered (0.25/0.25/0.3) so harder clips still register;
 *     d) if not a single frame reached detection, the UI message reflects that.
 *  3. Pose model loader rework ("use any model which works"):
 *     the engine now tries the bundled model (/models/pose_landmarker_full.task)
 *     first and falls back to the official Google-hosted Pose Landmarker; for each
 *     URL it tries the GPU delegate, then CPU - with timeouts - so a missing or
 *     slow model file can never leave the app without a working detector.
 *  4. AI coach references: the API (/api/coach) no longer returns "sources" AND the
 *     chat renderer that used to append them was removed, so answers show no
 *     references at all - not now, and not if a future response ever carried
 *     a "sources" field again.
 */
const fs = require('fs');
const path = require('path');

const PATCHES = [
  [
    "  poseModel: '/models/pose_landmarker_full.task',",
    "  poseModel: '/models/pose_landmarker_full.task',\n  poseModelCdn: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task',"
  ],
  [
    "if (drawTo) MAYA.drawPose(drawTo, lm);",
    "if (drawTo) { try { if (typeof drawTo === 'function') drawTo(lm); else MAYA.drawPose(drawTo, lm); } catch (_pdErr) {} }"
  ],
  [
    "  await new Promise(r => { v.onloadeddata = r; v.onerror = r; });\n  const dur = v.duration || 0;",
    "  await new Promise(r => { v.onloadeddata = r; v.onerror = r; });\n  if (v.error || !isFinite(v.duration) || !v.duration || !v.videoWidth) return { ok: false, nodata: true };\n  const dur = v.duration || 0;"
  ],
  [
    "try { res = L.detectForVideo(v, Math.round(t * 1000) + 1000); } catch (e) { continue; }",
    "try { res = L.detectForVideo(v, Math.round(t * 1000) + 1000); } catch (e) { await new Promise(z => setTimeout(z, 120)); try { res = L.detectForVideo(v, Math.round(t * 1000) + 1001); } catch (e2) { continue; } }"
  ],
  [
    "if (coreVis < 0.45) continue;",
    "if (coreVis < 0.3) continue;"
  ],
  [
    "if (!m.ok) { setStatus(''); out.innerHTML = `<p class=\"note\">\ud83d\udc40 ${MAYA.t2('pose_none')}</p>`; return; }",
    "if (!m.ok) { setStatus(''); out.innerHTML = m.nodata ? `<p class=\"note\">\ud83c\udfac ${MAYA.t2('pose_badvid')}</p>` : `<p class=\"note\">\ud83d\udc40 ${MAYA.t2('pose_none')}</p>`; return; }"
  ],
  [
    "fb_good: ['\u0641\u0631\u0645 \u062e\u0648\u0628 \u0627\u0633\u062a! \u0647\u0645\u06cc\u0646 \u0627\u0644\u06af\u0648 \u0631\u0627 \u062d\u0641\u0638 \u06a9\u0646.', 'Good form! Keep this pattern.']",
    "fb_good: ['\u0641\u0631\u0645 \u062e\u0648\u0628 \u0627\u0633\u062a! \u0647\u0645\u06cc\u0646 \u0627\u0644\u06af\u0648 \u0631\u0627 \u062d\u0641\u0638 \u06a9\u0646.', 'Good form! Keep this pattern.'],\n  pose_badvid: ['\u0648\u06cc\u062f\u06cc\u0648 \u0642\u0627\u0628\u0644 \u067e\u0631\u062f\u0627\u0632\u0634 \u0646\u0628\u0648\u062f\u061b \u06cc\u06a9 MP4 (H.264) \u0648\u0627\u0636\u062d \u0627\u0632 \u06a9\u0644 \u0628\u062f\u0646 \u0627\u0646\u062a\u062e\u0627\u0628 \u06a9\u0646.', 'This video could not be processed \u2014 try a clear MP4 (H.264) clip showing the full body.']"
  ],
  [
    "if (rec.ok < 5) return { ok: false };",
    "if (rec.ok < 5) return { ok: false, nodata: rec.frames === 0 };"
  ],
  [
    "w.textContent = answer + (refs.length ? '\\n\\n' + MAYA.t2('src') + ':\\n' + refs.map((r, i) => (i + 1) + '. ' + r).join('\\n') : '');",
    "w.textContent = answer;"
  ],
  [
    "      const make = d => V.PoseLandmarker.createFromOptions(fs, { baseOptions: { modelAssetPath: MAYA.poseModel, delegate: d }, runningMode: 'VIDEO', numPoses: 1, minPoseDetectionConfidence: .35, minPosePresenceConfidence: .35, minTrackingConfidence: .35 });\n      const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('delegate timeout')), ms))]);\n      let L;\n      try { L = await withTimeout(make('GPU'), 5000); (window.__MAYA_LOG = window.__MAYA_LOG || []).push('gpu:ok'); }\n      catch (e1) { (window.__MAYA_LOG = window.__MAYA_LOG || []).push('gpu:fail:' + (e1 && e1.message || e1)); try { L = await withTimeout(make('GPU'), 8000); (window.__MAYA_LOG = window.__MAYA_LOG || []).push('gpu2:ok'); } catch (e2) { (window.__MAYA_LOG = window.__MAYA_LOG || []).push('cpu:try'); L = await make('CPU'); (window.__MAYA_LOG = window.__MAYA_LOG || []).push('cpu:ok'); } }\n      return L;",
    "      /* Pose Landmarker full (float16) \u2014 bundled with the app, official Google-hosted\n         copy as fallback. GPU delegate preferred; automatic CPU fallback where\n         WebGL is unavailable. A single failure can no longer kill the engine. */\n      const POSE_URLS = [MAYA.poseModel, MAYA.poseModelCdn].filter(Boolean);\n      const make = (url, d) => V.PoseLandmarker.createFromOptions(fs, { baseOptions: { modelAssetPath: url, delegate: d }, runningMode: 'VIDEO', numPoses: 1, minPoseDetectionConfidence: .25, minPosePresenceConfidence: .25, minTrackingConfidence: .3 });\n      const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('delegate timeout')), ms))]);\n      const tag = url => (url === MAYA.poseModel ? 'local' : 'cdn');\n      let L = null, lastErr = null;\n      for (const url of POSE_URLS) {\n        for (const d of ['GPU', 'CPU']) {\n          try { L = await withTimeout(make(url, d), d === 'GPU' ? 6000 : 10000); (window.__MAYA_LOG = window.__MAYA_LOG || []).push(tag(url) + ':' + d.toLowerCase() + ':ok'); break; }\n          catch (e) { lastErr = e; (window.__MAYA_LOG = window.__MAYA_LOG || []).push(tag(url) + ':' + d.toLowerCase() + ':fail:' + ((e && e.message) || e)); }\n        }\n        if (L) break;\n      }\n      if (!L) throw lastErr || new Error('pose model unavailable');\n      return L;"
  ],
  [
    "MAYA.plain = t => String(t == null ? '' : t).replace(/\\*\\*([^*]*)\\*\\*/g, '$1').replace(/\\*([^*]*)\\*/g, '$1').replace(/\\[\\s*\\d{1,2}\\s*(?:[,\u060c;]\\s*\\d{1,2}\\s*)*\\]/g, '').replace(/\\[(?:WHO|ACSM|AASM|World Health Organization|[A-Z][A-Za-z .&-]{2,40},?\\s*(?:19|20)\\d{2}[a-z]?)\\]/gi, '').replace(/\\((?:WHO|ACSM|AASM|World Health Organization|[A-Z][A-Za-z .&-]{2,40}),?\\s*(?:19|20)\\d{2}[a-z]?\\)/gi, '').replace(/[ \\t]+\\n/g, '\\n').trim();",
    "MAYA.stripRefs = t => { let s = String(t == null ? '' : t).trim(); const before = s;\n  s = s.replace(/(?:^|\\n)[\\t ]*(?:references|r\u00e9f\u00e9rences|referencias|refer\u00eancias|quellen|kaynaklar|\u0627\u0644\u0645\u0631\u0627\u062c\u0639|\u0645\u0646\u0627\u0628\u0639|bibliography|bibliographie|fuentes|\u53c2\u8003\u6587\u732e|\u53c2\u8003\u8d44\u6599|sources|source)\\s*:?\\s*\\n[\\s\\S]*$/i, '');\n  s = s.replace(/(?:^|\\n)[\\t ]*(?:references|r\u00e9f\u00e9rences|referencias|refer\u00eancias|quellen|kaynaklar|\u0627\u0644\u0645\u0631\u0627\u062c\u0639|\u0645\u0646\u0627\u0628\u0639|bibliography|bibliographie|fuentes|\u53c2\u8003\u6587\u732e|\u53c2\u8003\u8d44\u6599|sources|source)\\s*:?\\s*$/i, '');\n  s = s.replace(/(?:^|\\n)[\\t ]*(?:references|r\u00e9f\u00e9rences|referencias|refer\u00eancias|quellen|kaynaklar|\u0627\u0644\u0645\u0631\u0627\u062c\u0639|\u0645\u0646\u0627\u0628\u0639|bibliography|bibliographie|fuentes|\u53c2\u8003\u6587\u732e|\u53c2\u8003\u8d44\u6599|sources|source)\\s*:[^\\n]*$/i, '');\n  if (s !== before) s = s.replace(/\\n{3,}/g, '\\n\\n').trim(); return s; };\nMAYA.plain = t => MAYA.stripRefs(String(t == null ? '' : t)\n  .replace(/\\*\\*([^*]*)\\*\\*/g, '$1').replace(/\\*([^*]*)\\*/g, '$1')\n  .replace(/\\[\\s*\\d{1,2}\\s*(?:[,\u060c;]\\s*\\d{1,2}\\s*)*\\]/g, '')\n  .replace(/\\[(?:WHO|ACSM|AASM|World Health Organization|[A-Z][A-Za-z .&-]{2,40},?\\s*(?:19|20)\\d{2}[a-z]?)\\]/gi, '')\n  .replace(/\\((?:WHO|ACSM|AASM|World Health Organization|[A-Z][A-Za-z .&-]{2,40}),?\\s*(?:19|20)\\d{2}[a-z]?\\)/gi, '')\n  .replace(/[ \\t]+\\n/g, '\\n')).trim();"
  ],
  [
    "\n      const refs = [], seen = new Set();\n      (Array.isArray(j.sources) ? j.sources : []).forEach(s => {\n        const label = String(s.src || '').trim() + (s.page != null ? ' \u00b7 p. ' + s.page : '');\n        if (label && !seen.has(label) && refs.length < 3) { seen.add(label); refs.push(label); }\n      });",
    ""
  ]
];

let HTML = null;

function loadHtml() {
  const cands = [
    path.join(__dirname, '..', 'index.html'),
    path.join(process.cwd(), 'index.html'),
    path.join(process.cwd(), 'api', 'index.html'),
    path.join(__dirname, 'index.html')
  ];
  for (const c of cands) { try { if (fs.existsSync(c)) return fs.readFileSync(c, 'utf8'); } catch (e) {} }
  return null;
}

module.exports = async (req, res) => {
  try {
    if (HTML == null) {
      const raw = loadHtml();
      if (raw) {
        const missing = [];
        let out = raw;
        for (const [a, b] of PATCHES) {
          if (out.indexOf(a) < 0) { missing.push(JSON.stringify(a.slice(0, 60))); continue; }
          out = out.split(a).join(b);
        }
        if (missing.length) console.warn('[serve] patterns not found:', missing.join(' | '));
        HTML = out;
      }
    }
    if (HTML == null) {
      /* graceful fallback: serve the static file (previous behaviour) */
      res.statusCode = 302;
      res.setHeader('Location', '/index.html');
      return res.end();
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate, s-maxage=300');
    return res.end(HTML);
  } catch (e) {
    res.statusCode = 302;
    res.setHeader('Location', '/index.html');
    return res.end();
  }
};

module.exports._patches = PATCHES;
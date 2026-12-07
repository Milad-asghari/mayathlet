/* Mayathlet — /api/serve
 * Serves the single-page app with small, surgical fixes applied to index.html at
 * request time (patched result is cached in module scope after the first call).
 * index.html itself is intentionally NOT edited: it is ~2.9 MB (mostly the embedded
 * exercise database) and the patches below are precise string replacements that are
 * easy to review and to revert.
 *
 * Fixes applied (all inside the MAYA AI-extension block):
 *  1. "canvas.getContext is not a function" in the Talent section:
 *     MAYA.analyzeVideo called MAYA.drawPose(drawTo, lm) with drawTo = the mvCard
 *     callback FUNCTION (drawOnPreview), not a canvas element — so the analysis
 *     crashed with a thrown error on the first detected frame. Now the callback is
 *     invoked as a function, and any drawing error can never abort an analysis.
 *  2. Technique analysis "never detects athletes" (same pipeline):
 *     a) unreadable video files (e.g. HEVC .mov in browsers without HEVC support)
 *        resolved onloadeddata/onerror with a broken video and reported the
 *        misleading "No athlete detected" — now returns nodata and the UI shows a
 *        dedicated "video could not be processed" message;
 *     b) a detectForVideo() failure right after a seek (video frame not ready yet)
 *        skipped the frame — now retried once after 120 ms;
 *     c) landmark visibility gate relaxed 0.45 -> 0.3 and detector confidence
 *        thresholds lowered 0.35 -> 0.25 so harder clips still register;
 *     d) if not a single frame reached detection, the UI message reflects that.
 *  3. AI coach references: the API (/api/coach) no longer returns "sources", so the
 *     chat UI has nothing to append — answers show no references at all.
 */
const fs = require('fs');
const path = require('path');

const PATCHES = [
  /* 1a. drawTo is a callback in mvCard — call it as such; never let drawing kill an analysis */
  [
    "if (drawTo) MAYA.drawPose(drawTo, lm);",
    "if (drawTo) { try { if (typeof drawTo === 'function') drawTo(lm); else MAYA.drawPose(drawTo, lm); } catch (_pdErr) {} }"
  ],
  /* 2a. decode/validity check right after the video loads (analyzeVideo path) */
  [
    "  await new Promise(r => { v.onloadeddata = r; v.onerror = r; });\n  const dur = v.duration || 0;",
    "  await new Promise(r => { v.onloadeddata = r; v.onerror = r; });\n  if (v.error || !isFinite(v.duration) || !v.duration || !v.videoWidth) return { ok: false, nodata: true };\n  const dur = v.duration || 0;"
  ],
  /* 2b. one quick retry when the frame was not ready right after a seek */
  [
    "try { res = L.detectForVideo(v, Math.round(t * 1000) + 1000); } catch (e) { continue; }",
    "try { res = L.detectForVideo(v, Math.round(t * 1000) + 1000); } catch (e) { await new Promise(z => setTimeout(z, 120)); try { res = L.detectForVideo(v, Math.round(t * 1000) + 1001); } catch (e2) { continue; } }"
  ],
  /* 2c1. relax the visibility gate (normalized landmark visibility can dip on motion blur) */
  [
    "if (coreVis < 0.45) continue;",
    "if (coreVis < 0.3) continue;"
  ],
  /* 2c2. lower MediaPipe detector thresholds slightly */
  [
    "minPoseDetectionConfidence: .35, minPosePresenceConfidence: .35, minTrackingConfidence: .35",
    "minPoseDetectionConfidence: .25, minPosePresenceConfidence: .25, minTrackingConfidence: .3"
  ],
  /* 2d. nodata case: honest "video could not be processed" instead of "no athlete detected" */
  [
    "if (!m.ok) { setStatus(''); out.innerHTML = `<p class=\"note\">👀 ${MAYA.t2('pose_none')}</p>`; return; }",
    "if (!m.ok) { setStatus(''); out.innerHTML = m.nodata ? `<p class=\"note\">🎬 ${MAYA.t2('pose_badvid')}</p>` : `<p class=\"note\">👀 ${MAYA.t2('pose_none')}</p>`; return; }"
  ],
  /* 2e. add the i18n strings for the new message (fa + en, same convention as siblings) */
  [
    "fb_good: ['فرم خوب است! همین الگو را حفظ کن.', 'Good form! Keep this pattern.']",
    "fb_good: ['فرم خوب است! همین الگو را حفظ کن.', 'Good form! Keep this pattern.'],\n  pose_badvid: ['ویدیو قابل پردازش نبود؛ یک MP4 (H.264) واضح از کل بدن انتخاب کن.', 'This video could not be processed — try a clear MP4 (H.264) clip showing the full body.']"
  ],
  /* final nodata flag when detection never ran at all (rec.frames === 0) */
  [
    "if (rec.ok < 5) return { ok: false };",
    "if (rec.ok < 5) return { ok: false, nodata: rec.frames === 0 };"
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

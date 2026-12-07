MAYATHLET — FINAL PROJECT (v3)
===============================

This is the complete source of the deployed app at https://mayathlet.vercel.app

WHAT CHANGED IN THIS VERSION
----------------------------
1. SPORT DETECTION — CLASS NAMES
   - Your new tfjs_model_output (with 182 class names stored in the model's
     userDefinedMetadata) replaces the old model in models/sport_detection/.
   - The app now reads the class names directly from the model file (no external
     label array needed) and shows the sport name in the result. Names that match
     the in-app sport catalog are shown in the app language; others show the
     English class name from the model.

2. TALENT & TECHNIQUE ANALYSIS TABS — SIMPLIFIED
   - Each tab now has exactly ONE video upload section (the old duplicate upload /
     consent-gate sections are gone).
   - Flow: privacy notice -> pick video -> "Analyze movement" -> result.
   - The analysis runs on-device with the MediaPipe pose model (privacy mode).
     If no athlete is detected or the model cannot run, a privacy-aware alert
     notice is shown.
   - The sport detection result (with class names) is appended to the same
     result automatically.
   - The "Accuracy" card was removed from the Talent tab.

3. TRAINING PLAN — ONE TABLE
   - The two separate tables ("Suggested weekly plan" + "AI Weekly Plan") are
     merged into ONE weekly table in the original format.
   - The AI (Gemini) fills in: the workout type, the DURATION and WHAT TO
     PRACTICE for each day, personalized from your profile/sports/stats.
   - YOU keep control of the start time of each day (the time inputs are still
     editable and saved).
   - Press "Generate AI plan" any time to rebuild the week.

4. AI COACH — CLEANER ANSWERS
   - No more "**" markdown markers in the answers (plain text only).
   - References are consolidated into one block at the very end of each answer,
     not scattered through paragraphs or shown as a separate chat bubble.
   - Answers are grounded in your 6-book coach library (RAG). The books were
     re-embedded with the same on-device embedding model the browser uses, so
     retrieval matches queries from any language (English retrieval is the
     strongest; the library itself is English).

DEPLOYMENT
----------
- Live URL: https://mayathlet.vercel.app
- Deployed with: vercel deploy --prod (from this folder)
- The Gemini API key is stored server-side only:
  * Vercel env var: GEMINI_API_KEY (production)
  * The key is read only from process.env.GEMINI_API_KEY; it is not embedded in the source.
- Free models used (auto-fallback chain): gemini-3.5-flash-lite ->
  gemini-3.1-flash-lite -> gemini-flash-lite-latest -> gemini-flash-latest ->
  gemini-3.8-flash

FILES
-----
  index.html                      the whole app (single file, Persian RTL + 8 languages)
  vercel.json                     cache/CORS headers + function config (region iad1)
  api/coach.js                    serverless function: Gemini chat + RAG + weekly plan
  api/_data/chunks.json           1,216 book chunks
  api/_data/embeddings_minilm.npy 1,216 x 384 MiniLM embeddings (matches the browser model)
  models/pose_landmarker_full.task          MediaPipe pose model (on-device)
  models/sport_detection/...                your NEW TFJS sport model (182 classes, named)

NOTES
-----
- Free-tier Gemini limits: the light flash-lite models have small per-day quotas.
  If the coach briefly says it could not reach the AI, wait a moment and send
  again — the app retries automatically once, and the server tries 5 models.
- Firestore leaderboard: when your Firebase project's Firestore is enabled with
  rules allowing read/write on the "players" collection, the ranking shows real
  players from all devices automatically (it already works — verified live).
- Security: rotate the Gemini API key and any tokens you shared in chat.

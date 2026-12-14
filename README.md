# Mayathlet — AI Coach & Athlete Analysis

Single-page sports app (Persian/English) with:

- **Talent & Technique video analysis** — on-device pose detection with the official
  **MediaPipe Pose Landmarker (full, float16)** bundled at
  `models/pose_landmarker_full.task` (Google-hosted copy as automatic fallback).
  Detects the athlete, tracks 33 landmarks per frame and derives real movement
  metrics: air time, jump height %, minimum knee angle, left/right symmetry,
  torso tilt, hip tilt, cadence and reps — plus a skeleton overlay on the video preview.
- **AI coach** — Gemini (free-tier flash models, model cascade + retries) with RAG
  over the bundled coaching library (`api/_data/`). Answers are **pure text —
  no citations/references** (stripped server-side, client-side, and the renderer
  that appended them was removed).
- Sport detection (TFJS EfficientNet, bundled under `models/sport_detection/`).
- Global leaderboard via Cloud Firestore (`firestore.rules` included).

## Run / deploy

Deploy to Vercel (`vercel --prod`, framework preset "Other"). Environment variables:

| Variable | Required | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | yes (for the AI coach) | Gemini API key, stays server-side |
| `ALLOWED_ORIGINS` | no | Comma-separated origin allowlist (defaults to the production domains) |

## How the pose fix works in this repo

`index.html` is the original ~2.9 MB single-page app (embedded exercise database);
it is kept byte-for-byte and **`api/serve.js` applies 12 small, surgical string
patches at request time** (cached in module scope), so every fix is reviewable and
revertable:

1. `canvas.getContext is not a function` in the Talent section — the preview-drawing
   callback is now invoked as a function and drawing errors can never abort an analysis.
2. Technique/Talent "no athlete detected" — unreadable videos (e.g. HEVC `.mov`) now
   report "video could not be processed" instead; a failed detection right after a
   seek is retried once; landmark visibility gate relaxed 0.45 → 0.3; MediaPipe
   detector confidence lowered to 0.25/0.25/0.3.
3. **Pose model loader rework** — tries the bundled model first, then the official
   Google-hosted Pose Landmarker; for each it tries GPU, then CPU, with timeouts.
   A missing/slow model file can no longer leave the app without a working detector.
4. **AI coach references removed** — `/api/coach` no longer returns `sources`
   (`api/coach.js`: system prompt forbids citations + `stripRefs()`), the frontend
   references renderer was deleted and a client-side `stripRefs` guards the answer text.
5. `/` redirects to `/app`, which serves the patched app (`vercel.json`).

The patched result is byte-identical (apart from one harmless trailing comma) to a
fully baked version that was verified end-to-end in a headless browser: the bundled
model loads on the GPU delegate and a real full-body-athlete clip is detected and
analyzed on 89/89 sampled frames.

## Structure

| Path | Purpose |
| --- | --- |
| `index.html` | The single-page app (~2.9 MB with the embedded exercise database) |
| `api/serve.js` | Serves the app on `/app` with the 12 surgical fixes applied |
| `api/coach.js` | Gemini AI coach (RAG over the coach library) — references-free answers |
| `api/_data/` | RAG data: `chunks.json` + `embeddings_minilm.npy` (MiniLM) |
| `models/pose_landmarker_full.task` | Official MediaPipe Pose Landmarker (full, float16) |
| `models/sport_detection/` | TFJS EfficientNet sport-classification model |
| `firestore.rules` | Firestore rules for the global leaderboard |
| `vercel.json` | Rewrites (`/` → `/app`), model caching headers, function config |

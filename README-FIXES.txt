MAYATHLET — PATCH NOTES AND DEPLOYMENT CHECKLIST

Code changes included
---------------------
1. Removed the hardcoded Gemini API key. The API now requires GEMINI_API_KEY.
2. Replaced wildcard CORS with an exact-origin allowlist, configurable through ALLOWED_ORIGINS.
3. Added request-size checks, basic per-instance IP rate limiting (20 requests/minute), and 429 responses.
4. Validated MiniLM query vectors (384 finite values) before retrieval.
5. Reduced each Gemini model attempt to a 5-second timeout so fallback models have time to run.
6. Fixed weekly plan weekday labels: index 0 is Monday.
7. Increased the cold-start embedding initialization timeout from 12 to 30 seconds.
8. Firebase login now restores the Firebase Auth session for returning users; local legacy SHA-256 password hashes are upgraded to salted PBKDF2 after successful login. Firebase password resets can also refresh the local password cache.
9. Leaderboard writes now require an active Firebase Auth session and use the authenticated UID as the Firestore document ID.
10. Added firestore.rules to restrict leaderboard writes to the authenticated owner and validate basic field types/ranges.

11. AI Coach references are now consolidated at the end of the assistant answer in one References block; they are no longer emitted as a separate chat bubble. The coach prompt explicitly prohibits inline citations and the response cleaner strips common inline author-year citations.
12. Talent recommendations now use only completed reaction, taps, and balance tests. The previous formula fabricated missing fitness attributes from age, BMI, training level, health flags, and other indirect proxies, then displayed the result as a match percentage. Those assumptions and health/age penalties were removed.
13. When fewer than two relevant performance tests are available, the app shows only the athlete's selected sports and asks for more tests instead of inventing a ranked top five. When enough test data exists, the app displays a comparative 0–100 profile-fit estimate (not a probability or validated talent prediction), and selected sports are kept visible at the top.

Required manual actions before deployment
------------------------------------------
A. Gemini key
- The previous Gemini key was exposed in the supplied source archive. Revoke it in Google AI Studio / Google Cloud immediately.
- Create a replacement key.
- In Vercel > Project > Settings > Environment Variables, add GEMINI_API_KEY for Production and Preview as needed.
- Add ALLOWED_ORIGINS with the exact production domains and any preview/custom domains you intend to use.
- Do not commit .env files or put the key in frontend code.

B. Firestore rules
- Open Firebase Console > Firestore Database > Rules.
- Review and publish the supplied firestore.rules.
- The rules allow public reads for the leaderboard but only authenticated owners can write their own UID-keyed document.
- Existing username-keyed documents will remain readable but new updates will be written under Firebase Auth UIDs. You may clean up old documents after verifying the new leaderboard works.

C. Important remaining security limitation
- These rules stop one user from writing another user's document, but a client can still manipulate its own XP and performance values. Fully trustworthy scores require moving score calculation and writes to a trusted backend (for example Firebase Admin SDK) and storing its service credentials securely. Those credentials were not present in the supplied project, so no unsafe guessed backend credentials were added.
- The rate limiter in api/coach.js is per serverless instance. It reduces basic bursts but is not a globally consistent quota. For production-grade enforcement, use a shared store (Upstash Redis or equivalent) or Vercel WAF rate limiting.
- Firebase client configuration values in the browser are public identifiers, not server secrets. Firestore rules and Firebase Authentication are the security boundary.

Deployment
----------
1. Configure the Vercel environment variables above.
2. Publish firestore.rules in Firebase Console.
3. Deploy the project root (this folder) to the existing Vercel project `mayathlet`.
4. Test login, password reset, leaderboard reads/writes, AI Coach chat, weekly plan generation, and model inference on desktop and mobile.
5. Check Vercel runtime logs after testing.

Validation performed on this patched archive
--------------------------------------------
- Node syntax check passed for api/coach.js.
- Node syntax check passed for the inline application JavaScript.
- Talent scoring tests passed for insufficient-data and measured-data cases; selected sports remain visible first.
- AI Coach references are rendered in one end-of-answer References block.
- The source contains no remaining copy of the previously hardcoded Gemini key.
- RAG source JSON has matching document and metadata counts (1,216 each); the bundled NPY file uses the project's JSON-header variant and is read by the custom Node reader in api/coach.js.

This archive has not been deployed to production. Environment variables and Firebase rules require the manual steps above, and end-to-end browser tests still need to be run against the deployed preview.

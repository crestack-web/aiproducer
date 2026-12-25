# Shared standard vocal examples

The example endpoint checks sign-in and project ownership, then reuses one neutral stock performance per vocal part from private R2 storage. Existing project-specific examples and personal recordings are not copied into the shared namespace. Coaching text remains project-specific.

`shared/vocals-guidance/v1/<part>.audio` contains audio with the provider's actual MIME type. The corresponding `.audio.claim` is created conditionally with `If-None-Match: *` before any paid generation. This persistent claim prevents duplicate requests across users and server instances. Storage errors are not treated as misses. Successful audio survives job-update or URL-signing failures and is reused on subsequent requests.

Claims never expire automatically. If generation fails or the function dies after submission, review the provider/job outcome and attempt to recover the already-generated audio into the fixed path. Only after confirming no paid job is still running and recovery is impossible may an operator deliberately remove that part's claim to authorize another paid attempt. A blocked part shows a pending message; other parts are unaffected. No automatic regeneration or new schema is required.

Signed playback links last 15 minutes and are refreshed by requesting the saved example again. The custom player exposes play, pause, seek and time only; native audio controls, remote playback and download buttons are absent. This is not DRM: browser-delivered audio can still be captured by a determined listener.

Verification: `bun scripts/test-shared-vocal-examples.mts` and `node scripts/test-vocals-guidance.mjs`. The custom player was exercised with seekable test audio at 320, 390 and 1280px; live Vercel generation/R2 conditional writes still require deployment verification.

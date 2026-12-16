# Frontend rules

- Keep compact Console panel styles scoped in components/producer-panels.css and inherit theme roles from ProducerView; this avoids changing audio logic or unrelated screens.

- Keep clip tool visibility separate from track selection; single selection and dragging must not open editing overlays.
- Keep transient recording guidance tied to cue identity rather than playhead ticks, with timing and tap rules in lib/console-guidance.ts so they can be tested independently.

- Keep single-vocal choir presets in unison until chord-aware harmony is available, and keep each DSP singer mono with pan as mixer metadata; this avoids dissonant fixed intervals and mono phase cancellation.

- Pass Console page chrome through ProducerView's optional appBar slot and give its portaled menus an explicit overlay layer; the full-screen timeline otherwise covers navigation and body portals.

- Keep music jobs alive with Next after(), atomically claim CREATED jobs before provider submission, and refund failed action debits with an idempotent ledger key; serverless responses and concurrent polls must not lose or duplicate paid work.

- Accept nested audio output and audio data URIs in provider responses, and preserve AI projects after uncertain delivery failures; generated audio must not be discarded or billed again because response handling failed.
- Request OpenRouter audio with both `modalities: ["text", "audio"]` and `stream: true`, then join `delta.audio.data` fragments; a successful text-only response can still incur the per-song charge without containing a beat.

- Console exports must use the current playback regions and their recording-specific audio, offsets, and visible lengths; empty lanes must never fetch a task's historical Booth take.

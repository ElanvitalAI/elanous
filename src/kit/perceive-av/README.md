# perceive.av

S: Motion, Skydive, Browser, Design and chat need the same timecoded perception result.
C: subscription frame readers cannot hear audio; paid calls share a monthly budget.
Q: how can applications change providers without changing their output contract?
A: use the product node `perceive:av` (Weave's `namespace:kind` spelling of perceive.av),
which executes the `perceive-av` kit through the normal graph dispatcher.

```yaml
- id: perceive_av
  type: perceive:av
  with:
    consent: own # or consenting; required before any provider or vault access
    kind: video # audio | video | frames
    duration: 30
    file_id: "$input.recordingFileId"
    frames: "$input.sampledFrames"
    require_audio: true
```

Audio/video inputs are existing caller-owned Files API handles. Frames are
`{at, mime, data}` with time in seconds and base64 image bytes. The adapter does
not capture, upload, or extract frames. Supply sampled frames for the subscription
fallback; without frames an audio/video fallback produces a manual handoff card.
Every result has `events: [{start,end,description,confidence}]`, `provider`,
`audio_supported`, and `reasons`. A refusal also has `handoff: {title,action}`.
Edges should handle both `ok` and `handoff`. Policy selects the chain and models.

Observation: `perceive.av` diagnostics and the instance's shared
`multimodal-perception.sqlite` record decisions and per-call tokens/cost upper bounds.
Decision basis: `graphs/policies/multimodal-perception.yaml` with the GUARDIAN
monthly-cap ops-value overlay; atomic reservations include outstanding calls.
Recovery/handoff: missing vault handle → Key missing card; budget refusal → frame-only
subscription result with reason and no sound; uncertain calls retain their full hold
until reconciled against billing. Reservations do not expire automatically.
All application calls must use the same authoritative instance/state root; this is
not a distributed meter for independently deployed instances.

import assert from "node:assert/strict";
import { parseVoiceSignal, shouldInitiateVoiceOffer } from "../lib/sessions/voice-room";

// Exactly one member offers, even when both participants see the same presence update.
assert.equal(shouldInitiateVoiceOffer("user-a:one", "user-b:two"), true);
assert.equal(shouldInitiateVoiceOffer("user-b:two", "user-a:one"), false);
assert.equal(shouldInitiateVoiceOffer("user-a:one", "user-a:one"), false);

// Offers are delivered only to their intended participant.
const offer = {
  from: "user-a:one",
  to: "user-b:two",
  kind: "description",
  description: { type: "offer", sdp: "v=0" },
};
assert.deepEqual(parseVoiceSignal(offer, "user-b:two"), offer);
assert.equal(parseVoiceSignal(offer, "user-a:one"), null);
assert.equal(parseVoiceSignal(offer, "user-c:three"), null);

// Malformed or unexpected signaling must not reach RTCPeerConnection.
assert.equal(parseVoiceSignal({ ...offer, description: { type: "answer" } }, "user-b:two")?.kind, "description");
assert.equal(parseVoiceSignal({ ...offer, description: { type: "rollback" } }, "user-b:two"), null);
assert.equal(parseVoiceSignal({ ...offer, description: null }, "user-b:two"), null);
assert.equal(parseVoiceSignal({ from: "user-a:one", to: "user-b:two", kind: "candidate" }, "user-b:two"), null);
assert.equal(parseVoiceSignal(null, "user-b:two"), null);

const candidate = {
  from: "user-a:one",
  to: "user-b:two",
  kind: "candidate",
  candidate: { candidate: "candidate:0 1 UDP 2130706431 192.0.2.1 5000 typ host" },
};
assert.deepEqual(parseVoiceSignal(candidate, "user-b:two"), candidate);

console.log("session voice-room tests passed");

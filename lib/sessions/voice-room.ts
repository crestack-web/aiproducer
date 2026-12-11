import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";

export type VoiceRoomPhase = "idle" | "joining" | "connected" | "error" | "closed";

export type VoiceRoomSnapshot = {
  phase: VoiceRoomPhase;
  muted: boolean;
  speakerMuted: boolean;
  connectedPeers: number;
  error: string | null;
};

export const INITIAL_VOICE_ROOM_STATE: VoiceRoomSnapshot = {
  phase: "idle",
  muted: false,
  speakerMuted: false,
  connectedPeers: 0,
  error: null,
};

type VoiceRoomOptions = {
  supabase: SupabaseClient;
  sessionId: string;
  userId: string;
  displayName: string;
  onChange: (snapshot: VoiceRoomSnapshot) => void;
};

type VoicePresence = {
  peerId: string;
  userId: string;
  name: string;
  muted: boolean;
};

type VoiceSignal = {
  from: string;
  to: string;
  kind: "description" | "candidate";
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
};

type PeerEntry = {
  id: string;
  pc: RTCPeerConnection;
  audio: HTMLAudioElement;
  pendingCandidates: RTCIceCandidateInit[];
  connected: boolean;
};

/** Only one side of a pair offers, including when both presence lists update together. */
export function shouldInitiateVoiceOffer(localPeerId: string, remotePeerId: string): boolean {
  return localPeerId < remotePeerId;
}

/** Accept only targeted, well-formed signaling messages from the session channel. */
export function parseVoiceSignal(value: unknown, localPeerId: string): VoiceSignal | null {
  if (!value || typeof value !== "object") return null;
  const signal = value as Partial<VoiceSignal>;
  if (
    typeof signal.from !== "string" ||
    signal.from === localPeerId ||
    signal.to !== localPeerId ||
    (signal.kind !== "description" && signal.kind !== "candidate")
  ) {
    return null;
  }
  if (signal.kind === "description") {
    const description = signal.description;
    if (!description || (description.type !== "offer" && description.type !== "answer")) return null;
    return { from: signal.from, to: signal.to, kind: signal.kind, description };
  }
  if (!signal.candidate || typeof signal.candidate !== "object") return null;
  return { from: signal.from, to: signal.to, kind: signal.kind, candidate: signal.candidate };
}

function randomPeerId(userId: string): string {
  const suffix = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${userId}:${suffix}`;
}

function microphoneError(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Microphone access is blocked. Allow it in your browser, then join voice again.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "No microphone is available. Connect one, then join voice again.";
  }
  if (name === "NotReadableError") {
    return "Your microphone is busy in another app. Close that app, then join voice again.";
  }
  return "Could not join voice chat. Check your microphone and connection, then try again.";
}

/**
 * Open-mic WebRTC mesh for an AP Session. Supabase Realtime carries only presence
 * and WebRTC signaling; voice audio travels directly between session members.
 */
export class SessionVoiceRoom {
  readonly peerId: string;
  private readonly supabase: SupabaseClient;
  private readonly sessionId: string;
  private readonly userId: string;
  private readonly displayName: string;
  private readonly onChange: (snapshot: VoiceRoomSnapshot) => void;
  private channel: RealtimeChannel | null = null;
  private localStream: MediaStream | null = null;
  private peers = new Map<string, PeerEntry>();
  private snapshot: VoiceRoomSnapshot = { ...INITIAL_VOICE_ROOM_STATE, phase: "joining" };
  private closed = false;

  constructor(options: VoiceRoomOptions) {
    this.supabase = options.supabase;
    this.sessionId = options.sessionId;
    this.userId = options.userId;
    this.displayName = options.displayName;
    this.onChange = options.onChange;
    this.peerId = randomPeerId(options.userId);
  }

  get state(): VoiceRoomSnapshot {
    return { ...this.snapshot };
  }

  async start(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") {
      this.fail("Voice chat needs a browser with microphone and WebRTC support.");
      return;
    }

    this.closed = false;
    this.emit({ phase: "joining", error: null });
    try {
      // Open by default: after this one permission prompt, members simply speak.
      this.localStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      });
      if (this.closed) {
        this.stopLocalStream();
        return;
      }
      this.setMuted(false);
      await this.connectChannel();
      if (!this.closed) this.emit({ phase: "connected", error: null });
    } catch (error) {
      console.error("Session voice chat failed", error);
      this.fail(microphoneError(error));
    }
  }

  setMuted(muted: boolean): void {
    this.localStream?.getAudioTracks().forEach((track) => {
      track.enabled = !muted;
    });
    this.emit({ muted });
    const channel = this.channel;
    if (channel && this.snapshot.phase === "connected") {
      void channel.track(this.presence()).catch(() => undefined);
    }
  }

  setSpeakerMuted(muted: boolean): void {
    this.peers.forEach((peer) => {
      peer.audio.muted = muted;
    });
    this.emit({ speakerMuted: muted, error: muted ? this.snapshot.error : null });
    if (!muted) this.peers.forEach((peer) => this.playRemote(peer));
  }

  async leave(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.peers.forEach((peer) => this.closePeer(peer.id));
    this.peers.clear();
    this.stopLocalStream();
    const channel = this.channel;
    this.channel = null;
    if (channel) {
      try {
        await channel.untrack();
      } catch {
        // The socket may already be closed.
      }
      await this.supabase.removeChannel(channel);
    }
    this.emit({ phase: "closed", connectedPeers: 0, error: null });
  }

  private presence(): VoicePresence {
    return {
      peerId: this.peerId,
      userId: this.userId,
      name: this.displayName,
      muted: this.snapshot.muted,
    };
  }

  private async connectChannel(): Promise<void> {
    const channel = this.supabase.channel(`ap-session-voice:${this.sessionId}`, {
      config: { presence: { key: this.peerId } },
    });
    this.channel = channel;

    channel.on("presence", { event: "sync" }, () => {
      void this.reconcilePeers();
    });
    channel.on("presence", { event: "leave" }, () => {
      void this.reconcilePeers();
    });
    channel.on("broadcast", { event: "voice-signal" }, ({ payload }) => {
      const signal = parseVoiceSignal(payload, this.peerId);
      if (signal) void this.receiveSignal(signal);
    });

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      channel.subscribe((status) => {
        if (status === "SUBSCRIBED" && !settled) {
          settled = true;
          void channel.track(this.presence()).then(() => resolve()).catch(reject);
          return;
        }
        if ((status === "CHANNEL_ERROR" || status === "TIMED_OUT") && !settled) {
          settled = true;
          reject(new Error(`Voice signaling ${status.toLowerCase()}`));
        }
      });
    });
  }

  private async reconcilePeers(): Promise<void> {
    const channel = this.channel;
    if (!channel || this.closed || !this.localStream) return;
    const remoteIds = new Set<string>();
    const state = channel.presenceState() as Record<string, VoicePresence[]>;
    Object.values(state).forEach((presences) => {
      presences.forEach((presence) => {
        if (presence.peerId && presence.peerId !== this.peerId) remoteIds.add(presence.peerId);
      });
    });

    this.peers.forEach((peer) => {
      if (!remoteIds.has(peer.id)) this.closePeer(peer.id);
    });

    await Promise.all(
      [...remoteIds].map(async (remoteId) => {
        if (!this.peers.has(remoteId) && shouldInitiateVoiceOffer(this.peerId, remoteId)) {
          const peer = this.ensurePeer(remoteId);
          try {
            await peer.pc.setLocalDescription(await peer.pc.createOffer());
            if (peer.pc.localDescription) {
              await this.sendSignal({
                from: this.peerId,
                to: remoteId,
                kind: "description",
                description: {
                  type: peer.pc.localDescription.type,
                  sdp: peer.pc.localDescription.sdp,
                },
              });
            }
          } catch (error) {
            console.error("Could not offer session voice", error);
          }
        }
      })
    );
  }

  private ensurePeer(remoteId: string): PeerEntry {
    const existing = this.peers.get(remoteId);
    if (existing) return existing;

    const pc = new RTCPeerConnection({
      iceServers: [
        { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
      ],
    });
    const audio = new Audio();
    audio.autoplay = true;
    audio.setAttribute("playsinline", "");
    audio.muted = this.snapshot.speakerMuted;
    const peer: PeerEntry = { id: remoteId, pc, audio, pendingCandidates: [], connected: false };
    this.peers.set(remoteId, peer);

    this.localStream?.getAudioTracks().forEach((track) => {
      if (this.localStream) pc.addTrack(track, this.localStream);
    });
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) {
        void this.sendSignal({
          from: this.peerId,
          to: remoteId,
          kind: "candidate",
          candidate: candidate.toJSON(),
        });
      }
    };
    pc.ontrack = ({ streams, track }) => {
      peer.audio.srcObject = streams[0] || new MediaStream([track]);
      this.playRemote(peer);
    };
    pc.onconnectionstatechange = () => {
      peer.connected = pc.connectionState === "connected";
      if (pc.connectionState === "failed") this.closePeer(remoteId);
      this.emit({ connectedPeers: this.connectedPeerCount() });
    };
    return peer;
  }

  private async receiveSignal(signal: VoiceSignal): Promise<void> {
    if (this.closed || !this.localStream) return;
    const peer = this.ensurePeer(signal.from);
    try {
      if (signal.kind === "candidate") {
        if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(signal.candidate);
        else if (signal.candidate) peer.pendingCandidates.push(signal.candidate);
        return;
      }
      const description = signal.description;
      if (!description) return;
      await peer.pc.setRemoteDescription(description);
      while (peer.pendingCandidates.length > 0) {
        const candidate = peer.pendingCandidates.shift();
        if (candidate) await peer.pc.addIceCandidate(candidate);
      }
      if (description.type === "offer") {
        await peer.pc.setLocalDescription(await peer.pc.createAnswer());
        if (peer.pc.localDescription) {
          await this.sendSignal({
            from: this.peerId,
            to: signal.from,
            kind: "description",
            description: {
              type: peer.pc.localDescription.type,
              sdp: peer.pc.localDescription.sdp,
            },
          });
        }
      }
    } catch (error) {
      console.error("Could not receive session voice signal", error);
    }
  }

  private async sendSignal(signal: VoiceSignal): Promise<void> {
    const channel = this.channel;
    if (!channel || this.closed) return;
    await channel.send({ type: "broadcast", event: "voice-signal", payload: signal });
  }

  private playRemote(peer: PeerEntry): void {
    if (this.snapshot.speakerMuted || !peer.audio.srcObject) return;
    peer.audio.play().catch(() => {
      this.emit({ error: "Tap Speakers on to hear the people in this session." });
    });
  }

  private connectedPeerCount(): number {
    let count = 0;
    this.peers.forEach((peer) => {
      if (peer.connected) count += 1;
    });
    return count;
  }

  private closePeer(remoteId: string): void {
    const peer = this.peers.get(remoteId);
    if (!peer) return;
    this.peers.delete(remoteId);
    peer.pc.onicecandidate = null;
    peer.pc.ontrack = null;
    peer.pc.onconnectionstatechange = null;
    peer.pc.close();
    peer.audio.pause();
    peer.audio.srcObject = null;
    this.emit({ connectedPeers: this.connectedPeerCount() });
  }

  private stopLocalStream(): void {
    this.localStream?.getTracks().forEach((track) => track.stop());
    this.localStream = null;
  }

  private fail(message: string): void {
    this.stopLocalStream();
    this.peers.forEach((peer) => this.closePeer(peer.id));
    this.emit({ phase: "error", error: message, connectedPeers: 0 });
  }

  private emit(patch: Partial<VoiceRoomSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    this.onChange({ ...this.snapshot });
  }
}

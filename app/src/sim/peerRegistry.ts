/**
 * Projection-Agnostic Remote Peer Presence & Speech Bubble Registry.
 *
 * Bridges `NetClient` (`S_PEER`, `S_STATES`, `S_PEER_LEAVE`, `S_CHAT`) with
 * chain-verified `LauNameResolver` (`NetNames`), deterministic `Outfits`, and
 * `NetInterp` (150 ms jitter buffer) — zero PixiJS or DOM dependencies so
 * every identity & interpolation rule is unit-tested cleanly in Vitest.
 *
 * STANDING LAW (AGENTS.md §3.3):
 * Untrusted `S_PEER.name` is NEVER surfaced as a verified peer identity.
 */

import type { ChatEvent, NetClient, RemotePeer } from "@/net/client";
import {
  CHAT_MAX_CHARS,
  F_CROUCH,
  F_FLYING,
  F_ON_FLOOR,
  F_SEATED,
  F_SPEAKING,
  cleanText,
  cleanWallet,
} from "@/net/proto";
import {
  Outfits,
  isAccessoryKind,
  isBodyKind,
  type AccessoryKind,
} from "@/world/avatars";
import {
  NetNames,
  type LauNameRecord,
  type LauNameResolver,
} from "@/world/lauNames";
import type { AvatarAppearance, AvatarPose } from "@/render/spriteFactory";

export const SPEECH_BUBBLE_TTL_MS = 6_500;
export const SPEECH_BUBBLE_FADE_MS = 1_000;
export const SPEECH_BUBBLE_MAX_STACK = 2;

export interface ActiveSpeechBubble {
  readonly id: number;
  readonly text: string;
  readonly alpha: number;
}

interface StoredBubble {
  readonly id: number;
  readonly text: string;
  readonly expiresAtMs: number;
}

export interface SampledRemotePeer {
  readonly id: number;
  readonly wallet: string;
  readonly guest: boolean;
  readonly displayName: string;
  readonly tagText: string;
  readonly verifiedName: boolean;
  readonly appearance: AvatarAppearance;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly wireYaw: number;
  readonly speed: number;
  readonly onFloor: boolean;
  readonly flying: boolean;
  readonly crouching: boolean;
  readonly seated: boolean;
  readonly speaking: boolean;
  readonly pose: AvatarPose;
  readonly animFrame: number;
  readonly bubbles: readonly ActiveSpeechBubble[];
}

interface TrackedPeer {
  peer: RemotePeer;
  lastClaimedKey: string;
  animClock: number;
  bubbles: StoredBubble[];
  voiceActiveUntilMs: number;
}

export function derivePeerAppearance(
  peer: Pick<RemotePeer, "id" | "wallet" | "head" | "acc" | "body">,
  chainRec: LauNameRecord | null,
): AvatarAppearance {
  const wallet = cleanWallet(peer.wallet);
  const outfit = Outfits.forIdentity(wallet !== "" ? wallet : `guest:${peer.id}`);
  const head = NetNames.head(peer.head, chainRec);

  const validAcc: AccessoryKind[] = [];
  for (const raw of peer.acc) {
    const norm = raw.trim().toLowerCase();
    if (isAccessoryKind(norm) && !validAcc.includes(norm)) {
      validAcc.push(norm);
    }
  }
  const accessories =
    validAcc.length > 0
      ? validAcc
      : chainRec && chainRec.state === "ok"
        ? [...chainRec.acc]
        : [];

  const body = isBodyKind(peer.body) ? peer.body : "male";
  return {
    body,
    outfit: outfit.kind,
    outfitSeed: outfit.seed,
    head,
    accessories,
  };
}

function pruneAndProjectBubbles(
  list: StoredBubble[],
  nowMs: number,
): ActiveSpeechBubble[] {
  let write = 0;
  const out: ActiveSpeechBubble[] = [];
  for (let i = 0; i < list.length; i++) {
    const b = list[i]!;
    const rem = b.expiresAtMs - nowMs;
    if (rem <= 0) continue;
    list[write++] = b;
    const alpha = rem < SPEECH_BUBBLE_FADE_MS ? rem / SPEECH_BUBBLE_FADE_MS : 1.0;
    out.push({ id: b.id, text: b.text, alpha });
  }
  list.length = write;
  return out;
}

export class PeerRegistry {
  private readonly peers = new Map<number, TrackedPeer>();
  private readonly ignoredPeerIds = new Set<number>();
  private readonly localBubbles: StoredBubble[] = [];
  private readonly resolver: LauNameResolver;
  private readonly unsubs: Array<() => void> = [];
  private nextBubbleId = 1;

  constructor(resolver: LauNameResolver) {
    this.resolver = resolver;
  }

  /**
   * Registers local secondary socket peer IDs (such as our own Guest Sidekick
   * Companion's `NetClient.myId` when sharing the same server room) so they are
   * never double-rendered as a ghost remote peer alongside the local rig.
   */
  setIgnoredPeerIds(ids: Iterable<number>): void {
    this.ignoredPeerIds.clear();
    for (const id of ids) {
      if (Number.isInteger(id) && id >= 0) {
        this.ignoredPeerIds.add(id);
      }
    }
  }

  isPeerIgnored(id: number): boolean {
    return this.ignoredPeerIds.has(id);
  }

  /** Attaches to a live `NetClient` instance cleanly (detaches previous if any). */
  attach(client: NetClient): () => void {
    this.detach();
    for (const peer of client.peers.values()) {
      this.upsertPeer(peer);
    }
    this.unsubs.push(
      client.on("peerJoined", (peer) => this.upsertPeer(peer)),
      client.on("peerLeft", (id) => this.removePeer(id)),
      client.on("chat", (ev) => this.pushChat(ev, performance.now())),
      client.on("status", (st) => {
        if (st === "offline") this.clearPeers();
      }),
    );
    return () => this.detach();
  }

  detach(): void {
    for (const off of this.unsubs) {
      off();
    }
    this.unsubs.length = 0;
  }

  get peerCount(): number {
    return this.peers.size;
  }

  /** Count of live remote peers excluding locally echoed self-sockets (e.g. own Companion). */
  get visiblePeerCount(): number {
    if (this.ignoredPeerIds.size === 0) return this.peers.size;
    let count = 0;
    for (const id of this.peers.keys()) {
      if (!this.ignoredPeerIds.has(id)) count++;
    }
    return count;
  }

  upsertPeer(peer: RemotePeer): void {
    const existing = this.peers.get(peer.id);
    const wallet = cleanWallet(peer.wallet);
    const claimedKey = `${peer.name}|${peer.head}`;

    if (wallet !== "" && !peer.guest) {
      if (existing && cleanWallet(existing.peer.wallet) === wallet && existing.lastClaimedKey !== claimedKey) {
        // Peer changed profile/LAU mid-session: trigger rate-limited chain re-read
        this.resolver.refresh(wallet);
      } else {
        this.resolver.record(wallet);
      }
    }

    if (existing) {
      existing.peer = peer;
      existing.lastClaimedKey = claimedKey;
    } else {
      this.peers.set(peer.id, {
        peer,
        lastClaimedKey: claimedKey,
        animClock: 0,
        bubbles: [],
        voiceActiveUntilMs: -1,
      });
    }
  }

  removePeer(id: number): void {
    this.peers.delete(id);
  }

  clearPeers(): void {
    this.peers.clear();
  }

  /** Marks a remote peer as actively speaking after an incoming `S_VOICE` frame (300 ms hold). */
  markPeerVoiceActive(
    peerId: number,
    nowMs: number = performance.now(),
    holdMs: number = 300,
  ): void {
    const tracked = this.peers.get(peerId);
    if (!tracked) return;
    tracked.voiceActiveUntilMs = Math.max(tracked.voiceActiveUntilMs, nowMs + holdMs);
  }

  /** Lists all visible peers in the current room with chain-verified names (for Per-Peer Mute UI). */
  listVisiblePeers(nowMs: number = performance.now()): Array<{
    readonly id: number;
    readonly wallet: string;
    readonly guest: boolean;
    readonly displayName: string;
    readonly tagText: string;
    readonly speaking: boolean;
  }> {
    const out: Array<{
      readonly id: number;
      readonly wallet: string;
      readonly guest: boolean;
      readonly displayName: string;
      readonly tagText: string;
      readonly speaking: boolean;
    }> = [];
    for (const tracked of this.peers.values()) {
      const { peer } = tracked;
      if (this.ignoredPeerIds.has(peer.id)) continue;
      const wallet = cleanWallet(peer.wallet);
      const guest = peer.guest || wallet === "";
      const chainRec = guest ? null : this.resolver.record(wallet);
      const sample = peer.interp.sample(nowMs);
      const speaking =
        nowMs < tracked.voiceActiveUntilMs ||
        (sample !== null && (sample.flags & F_SPEAKING) !== 0);
      out.push({
        id: peer.id,
        wallet,
        guest,
        displayName: guest ? `guest #${peer.id}` : NetNames.shown(wallet, chainRec),
        tagText: NetNames.tag(wallet, guest, chainRec, peer.id),
        speaking,
      });
    }
    return out;
  }

  /** Records an incoming `S_CHAT` speech bubble on the speaking peer's avatar. */
  pushChat(ev: ChatEvent, nowMs: number = performance.now()): boolean {
    if (this.ignoredPeerIds.has(ev.id)) return false;
    const text = cleanText(ev.text, CHAT_MAX_CHARS);
    if (text === "") return false;

    let target: TrackedPeer | undefined = this.peers.get(ev.id);
    if (!target) {
      const evWallet = cleanWallet(ev.wallet);
      if (evWallet !== "") {
        for (const entry of this.peers.values()) {
          if (cleanWallet(entry.peer.wallet) === evWallet) {
            target = entry;
            break;
          }
        }
      }
    }
    if (!target) return false;

    target.bubbles.push({
      id: this.nextBubbleId++,
      text,
      expiresAtMs: nowMs + SPEECH_BUBBLE_TTL_MS,
    });
    while (target.bubbles.length > SPEECH_BUBBLE_MAX_STACK) {
      target.bubbles.shift();
    }
    return true;
  }

  /** Records a diegetic speech bubble above the local player's avatar. */
  pushLocalSpeech(rawText: string, nowMs: number = performance.now()): boolean {
    const text = cleanText(rawText, CHAT_MAX_CHARS);
    if (text === "") return false;
    this.localBubbles.push({
      id: this.nextBubbleId++,
      text,
      expiresAtMs: nowMs + SPEECH_BUBBLE_TTL_MS,
    });
    while (this.localBubbles.length > SPEECH_BUBBLE_MAX_STACK) {
      this.localBubbles.shift();
    }
    return true;
  }

  sampleLocalBubbles(nowMs: number = performance.now()): ActiveSpeechBubble[] {
    return pruneAndProjectBubbles(this.localBubbles, nowMs);
  }

  /**
   * Samples every peer that has received at least one `S_STATES` frame, using
   * exact `NetInterp.sample(nowMs)` and chain-verified `NetNames`.
   */
  sampleAll(nowMs: number, dt: number): SampledRemotePeer[] {
    const out: SampledRemotePeer[] = [];
    const safeDt = Math.min(0.05, Math.max(0, dt));

    for (const tracked of this.peers.values()) {
      const { peer } = tracked;
      if (this.ignoredPeerIds.has(peer.id)) continue;
      const sample = peer.interp.sample(nowMs);
      if (!sample) continue;

      const wallet = cleanWallet(peer.wallet);
      const guest = peer.guest || wallet === "";
      const chainRec = guest ? null : this.resolver.record(wallet);

      const displayName = guest ? `guest #${peer.id}` : NetNames.shown(wallet, chainRec);
      const tagText = NetNames.tag(wallet, guest, chainRec, peer.id);
      const verifiedName = !guest && NetNames.hasName(wallet, chainRec);
      const appearance = derivePeerAppearance(peer, chainRec);

      const flags = sample.flags;
      const onFloor = (flags & F_ON_FLOOR) !== 0;
      const flying = (flags & F_FLYING) !== 0;
      const crouching = (flags & F_CROUCH) !== 0;
      const seated = (flags & F_SEATED) !== 0;
      const speaking = (flags & F_SPEAKING) !== 0 || nowMs < tracked.voiceActiveUntilMs;
      const speed = Math.hypot(sample.vel.x, sample.vel.z);

      let pose: AvatarPose;
      if (sample.anim === 5) {
        pose = "dance";
        tracked.animClock += safeDt * 5.2;
      } else if (flying || !onFloor) {
        pose = "hop";
        tracked.animClock += safeDt * 4.0;
      } else if (seated || crouching || sample.anim === 1 || sample.anim === 2 || sample.anim === 3) {
        pose = "crouch";
        tracked.animClock += safeDt * 1.6;
      } else if (speed > 0.35) {
        pose = "walk";
        tracked.animClock += safeDt * (speed >= 10.0 ? 11.5 : 7.5);
      } else {
        pose = "idle";
        tracked.animClock += safeDt * 1.6;
      }

      const bubbles = pruneAndProjectBubbles(tracked.bubbles, nowMs);

      out.push({
        id: peer.id,
        wallet,
        guest,
        displayName,
        tagText,
        verifiedName,
        appearance,
        x: sample.pos.x,
        y: sample.pos.y,
        z: sample.pos.z,
        wireYaw: sample.yaw,
        speed,
        onFloor,
        flying,
        crouching,
        seated,
        speaking,
        pose,
        animFrame: Math.floor(tracked.animClock),
        bubbles,
      });
    }

    return out;
  }
}

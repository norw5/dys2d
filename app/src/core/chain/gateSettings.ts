import type { ActorSlot } from "./journal";

/**
 * Gate-level toggles separate from PolicyConfig caps (per-actor isolated):
 * `modeCBreadth` allows Mode C (YOLO) to auto-ack unknown-CONTRACT & deploy
 * destinations (e.g. player LAU/YUE/QING addresses) while unknown-METHOD and
 * privileged gates STILL require explicit approval and PolicyConfig caps STILL bind.
 */

export interface GateSettings {
  readonly modeCBreadth: boolean;
}

export const DEFAULT_GATE_SETTINGS: GateSettings = {
  modeCBreadth: false,
};

export function gateSettingsStorageKey(actor: ActorSlot): string {
  return `dys2d.gate.${actor}.v1`;
}

export function loadGateSettings(actor: ActorSlot = "player"): GateSettings {
  try {
    if (typeof window === "undefined") return DEFAULT_GATE_SETTINGS;
    const raw = window.localStorage.getItem(gateSettingsStorageKey(actor));
    if (!raw) return DEFAULT_GATE_SETTINGS;
    const s = JSON.parse(raw) as Partial<GateSettings>;
    return { modeCBreadth: s.modeCBreadth === true };
  } catch {
    return DEFAULT_GATE_SETTINGS;
  }
}

export function saveGateSettings(settings: GateSettings, actor: ActorSlot = "player"): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(gateSettingsStorageKey(actor), JSON.stringify(settings));
    }
  } catch {
    /* storage unavailable */
  }
}

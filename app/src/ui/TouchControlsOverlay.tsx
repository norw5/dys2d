import { useCallback, useRef, useState } from "react";

/**
 * Pure analog thumbstick vector solver (exported for deterministic Vitest tests).
 * Maps raw pointer offset `(dx, dy)` inside a circular pad of `maxRadius` px with
 * a `deadZone` ratio (`0..0.9`) into normalized screen-space `[-1, 1]` movement
 * plus clamped knob pixel offset.
 */
export interface ThumbstickVector {
  readonly screenDx: number;
  readonly screenDy: number;
  readonly knobX: number;
  readonly knobY: number;
  readonly magnitude: number;
}

export function computeThumbstickVector(
  dx: number,
  dy: number,
  maxRadius: number = 42,
  deadZone: number = 0.14,
): ThumbstickVector {
  const safeMax = Math.max(1, maxRadius);
  const safeDead = Math.max(0, Math.min(0.9, deadZone));
  const dist = Math.hypot(dx, dy);
  if (!Number.isFinite(dist) || dist < 1e-6) {
    return { screenDx: 0, screenDy: 0, knobX: 0, knobY: 0, magnitude: 0 };
  }
  const nx = dx / dist;
  const ny = dy / dist;
  const clampedDist = Math.min(dist, safeMax);
  const rawMag = clampedDist / safeMax;
  if (rawMag <= safeDead) {
    return {
      screenDx: 0,
      screenDy: 0,
      knobX: nx * clampedDist,
      knobY: ny * clampedDist,
      magnitude: 0,
    };
  }
  const scaledMag = Math.min(1, (rawMag - safeDead) / (1 - safeDead));
  return {
    screenDx: nx * scaledMag,
    screenDy: ny * scaledMag,
    knobX: nx * clampedDist,
    knobY: ny * clampedDist,
    magnitude: scaledMag,
  };
}

export interface TouchControlState {
  screenDx: number;
  screenDy: number;
  sprint: boolean;
}

export interface TouchControlsOverlayProps {
  readonly visible: boolean;
  readonly nearPromptLabel: string | null;
  readonly nearPromptKeyHint: string | null;
  readonly showPtt: boolean;
  readonly pttActive: boolean;
  readonly onVectorChange: (screenDx: number, screenDy: number) => void;
  readonly onSprintChange: (sprinting: boolean) => void;
  readonly onJump: () => void;
  readonly onInteract: () => void;
  readonly onPttChange: (pressed: boolean) => void;
}

const PAD_MAX_RADIUS = 42;

/**
 * Pixel Atelier Mobile & Tablet Touch Controls Overlay.
 *
 * - Bottom-left analog virtual thumbstick using Pointer Capture (`touch-action: none`)
 *   so simultaneous walk + interact/hop/PTT multi-touch stays rock solid.
 * - Bottom-right ≥ 44×44 px WCAG 2.5.5 action buttons (Interact `[E]`, Sprint, Hop,
 *   and contextual PTT when spatial voice mic is armed).
 */
export function TouchControlsOverlay({
  visible,
  nearPromptLabel,
  nearPromptKeyHint,
  showPtt,
  pttActive,
  onVectorChange,
  onSprintChange,
  onJump,
  onInteract,
  onPttChange,
}: TouchControlsOverlayProps) {
  const padRef = useRef<HTMLDivElement | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const [knob, setKnob] = useState<{ readonly x: number; readonly y: number; readonly active: boolean }>({
    x: 0,
    y: 0,
    active: false,
  });
  const [sprintLocked, setSprintLocked] = useState(false);

  const updateFromClient = useCallback(
    (clientX: number, clientY: number) => {
      const pad = padRef.current;
      if (!pad) return;
      const rect = pad.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      const vec = computeThumbstickVector(clientX - cx, clientY - cy, PAD_MAX_RADIUS);
      setKnob({ x: vec.knobX, y: vec.knobY, active: true });
      onVectorChange(vec.screenDx, vec.screenDy);
    },
    [onVectorChange],
  );

  const releaseStick = useCallback(() => {
    activePointerIdRef.current = null;
    setKnob({ x: 0, y: 0, active: false });
    onVectorChange(0, 0);
  }, [onVectorChange]);

  const handlePadPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (activePointerIdRef.current !== null) return;
      e.preventDefault();
      e.stopPropagation();
      activePointerIdRef.current = e.pointerId;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* ignore synthetic/non-active pointer IDs */
      }
      updateFromClient(e.clientX, e.clientY);
    },
    [updateFromClient],
  );

  const handlePadPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (activePointerIdRef.current !== e.pointerId) return;
      e.preventDefault();
      updateFromClient(e.clientX, e.clientY);
    },
    [updateFromClient],
  );

  const handlePadPointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (activePointerIdRef.current !== e.pointerId) return;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      releaseStick();
    },
    [releaseStick],
  );

  const handleToggleSprint = useCallback(() => {
    setSprintLocked((prev) => {
      const next = !prev;
      onSprintChange(next);
      return next;
    });
  }, [onSprintChange]);

  if (!visible) return null;

  return (
    <div className="touch-overlay" aria-label="Touch movement and action controls">
      {/* Bottom-Left Analog Virtual Thumbstick */}
      <div
        ref={padRef}
        className={knob.active ? "atelier-glass touch-stick-base is-active" : "atelier-glass touch-stick-base"}
        role="application"
        aria-label="Virtual movement thumbstick"
        onPointerDown={handlePadPointerDown}
        onPointerMove={handlePadPointerMove}
        onPointerUp={handlePadPointerUp}
        onPointerCancel={handlePadPointerUp}
      >
        <div className="touch-stick-crosshair" aria-hidden="true" />
        <div
          className="touch-stick-knob"
          style={{
            transform: `translate3d(${knob.x.toFixed(1)}px, ${knob.y.toFixed(1)}px, 0)`,
          }}
          aria-hidden="true"
        />
      </div>

      {/* Bottom-Right Tactile Action Cluster (all >= 44x44 px WCAG 2.5.5) */}
      <div className="touch-action-cluster">
        {showPtt && (
          <button
            type="button"
            className={pttActive ? "atelier-glass touch-act-btn is-ptt-live" : "atelier-glass touch-act-btn"}
            onPointerDown={(e) => {
              e.preventDefault();
              onPttChange(true);
            }}
            onPointerUp={() => onPttChange(false)}
            onPointerCancel={() => onPttChange(false)}
            onPointerLeave={() => onPttChange(false)}
            aria-label="Hold to talk"
          >
            <span className="mono">MIC</span>
          </button>
        )}

        <button
          type="button"
          className={sprintLocked ? "atelier-glass touch-act-btn is-active" : "atelier-glass touch-act-btn"}
          onClick={handleToggleSprint}
          aria-pressed={sprintLocked}
          aria-label={sprintLocked ? "Disable sprint" : "Enable sprint"}
        >
          <span className="mono">{sprintLocked ? "RUN" : "WALK"}</span>
        </button>

        <button
          type="button"
          className="atelier-glass touch-act-btn"
          onPointerDown={(e) => {
            e.preventDefault();
            onJump();
          }}
          aria-label="Lunar hop"
        >
          <span className="mono">HOP</span>
        </button>

        <button
          type="button"
          className={
            nearPromptLabel
              ? "atelier-glass touch-act-btn is-interact is-ready"
              : "atelier-glass touch-act-btn is-interact"
          }
          onClick={onInteract}
          disabled={!nearPromptLabel}
          aria-label={nearPromptLabel ? `Interact: ${nearPromptLabel}` : "Interact"}
        >
          <span className="mono">{nearPromptKeyHint ?? "E"}</span>
          <small>{nearPromptLabel ? "ACT" : "—"}</small>
        </button>
      </div>
    </div>
  );
}

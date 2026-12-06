import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { Address } from "viem";
import { encodeErc20Transfer, loadActionAbi } from "@/core/chain/actions";
import { AFFECTION_ADDRESS, EXPLORER_TX } from "@/core/chain/addresses";
import type { GateApi } from "@/core/chain/GateContext";
import type { WalletApi } from "@/core/wallet/WalletContext";
import {
  EightBall,
  computePracticePoolShot,
  type EightBallShotOutcome,
} from "@/games/eightBall";
import {
  IDLE_CLAIM_MS,
  NetMatch,
  formatStakeAffection,
  loadAgreedStake,
  wagerCode,
  wagerIOwe,
  wagerPayRefusal,
  wagerShort,
  wagerText,
} from "@/games/netMatch";
import { POOL_H, POOL_POCKETS, POOL_R, POOL_W, type PoolPreviewResult } from "@/games/poolSim";
import { shortWallet } from "@/net/proto";

export interface PoolTableModalProps {
  readonly open: boolean;
  readonly venueTitle: string;
  readonly venueTheme: "pub" | "arcade";
  readonly signedInWallet: string;
  readonly activeMatch: NetMatch | null;
  readonly matchVersion: number;
  readonly wallet: WalletApi;
  readonly gate: GateApi;
  readonly resolveChainName: (wallet: string) => string;
  readonly onSendMove: (matchId: string, op: string, args?: readonly number[]) => boolean;
  readonly onConfirmStake: (matchId: string, ok: boolean) => boolean;
  readonly onRecheckWager: (matchId: string) => void;
  readonly onOpenSocial: () => void;
  readonly onClose: () => void;
}

const CANVAS_W = 600;
const CANVAS_H = 324;
const PAD_X = 36;
const PAD_Y = 36;
const PLAY_W = CANVAS_W - PAD_X * 2; // 528
const PLAY_H = CANVAS_H - PAD_Y * 2; // 252 (exact ~2.09:1 matching 2:1 cloth inside wood rail)

const BALL_COLORS: Readonly<Record<number, string>> = {
  0: "#f5f7fb",
  1: "#f5c83c",
  2: "#3c7af5",
  3: "#e84545",
  4: "#8c4de8",
  5: "#f58534",
  6: "#2eb872",
  7: "#a63838",
  8: "#141821",
  9: "#f5c83c",
  10: "#3c7af5",
  11: "#e84545",
  12: "#8c4de8",
  13: "#f58534",
  14: "#2eb872",
  15: "#a63838",
};

function umToCanvasX(xUm: number): number {
  return PAD_X + (xUm / Number(POOL_W)) * PLAY_W;
}

function umToCanvasY(yUm: number): number {
  return PAD_Y + (yUm / Number(POOL_H)) * PLAY_H;
}

function canvasToUmX(cx: number): number {
  return ((cx - PAD_X) / PLAY_W) * Number(POOL_W);
}

function canvasToUmY(cy: number): number {
  return ((cy - PAD_Y) / PLAY_H) * Number(POOL_H);
}

function drawPoolTableCanvas(
  ctx: CanvasRenderingContext2D,
  snap: BigInt64Array,
  theme: "pub" | "arcade",
  aim: {
    readonly active: boolean;
    readonly angleRad: number;
    readonly power: number;
    readonly preview: PoolPreviewResult | null;
  },
): void {
  ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);

  // Outer rail wood / club neon frame
  const railOuter = theme === "pub" ? "#432818" : "#1c1d3d";
  const railInner = theme === "pub" ? "#6b3e24" : "#353978";
  const cloth = theme === "pub" ? "#155c3e" : "#1a2559";
  const clothAccent = theme === "pub" ? "#1d734f" : "#253478";

  ctx.fillStyle = railOuter;
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
  ctx.strokeStyle = railInner;
  ctx.lineWidth = 4;
  ctx.strokeRect(10, 10, CANVAS_W - 20, CANVAS_H - 20);

  // Rail diamonds
  ctx.fillStyle = theme === "pub" ? "#d9b46c" : "#7fe9ff";
  for (let i = 1; i <= 7; i++) {
    if (i === 4) continue;
    const dx = PAD_X + (PLAY_W * i) / 8;
    ctx.fillRect(Math.round(dx) - 2, 18, 4, 4);
    ctx.fillRect(Math.round(dx) - 2, CANVAS_H - 22, 4, 4);
  }
  for (let i = 1; i <= 3; i++) {
    const dy = PAD_Y + (PLAY_H * i) / 4;
    ctx.fillRect(18, Math.round(dy) - 2, 4, 4);
    ctx.fillRect(CANVAS_W - 22, Math.round(dy) - 2, 4, 4);
  }

  // Cloth playing surface
  ctx.fillStyle = cloth;
  ctx.fillRect(PAD_X, PAD_Y, PLAY_W, PLAY_H);

  // Subtle baize stripe & head/foot spots
  ctx.fillStyle = clothAccent;
  for (let x = PAD_X; x < PAD_X + PLAY_W; x += 24) {
    ctx.fillRect(x, PAD_Y, 12, PLAY_H);
  }
  ctx.strokeStyle = "rgba(255,255,255,0.12)";
  ctx.lineWidth = 1;
  ctx.strokeRect(PAD_X + 0.5, PAD_Y + 0.5, PLAY_W - 1, PLAY_H - 1);

  // Head string & foot spot
  const headX = Math.round(umToCanvasX(Number(POOL_W) / 4)) + 0.5;
  ctx.strokeStyle = "rgba(255,255,255,0.18)";
  ctx.beginPath();
  ctx.moveTo(headX, PAD_Y + 2);
  ctx.lineTo(headX, PAD_Y + PLAY_H - 2);
  ctx.stroke();

  ctx.fillStyle = "rgba(255,255,255,0.35)";
  ctx.beginPath();
  ctx.arc(umToCanvasX((Number(POOL_W) * 3) / 4), umToCanvasY(Number(POOL_H) / 2), 3, 0, Math.PI * 2);
  ctx.fill();

  // Six pockets
  for (let p = 0; p < POOL_POCKETS.length; p++) {
    const pk = POOL_POCKETS[p]!;
    const px = umToCanvasX(Number(pk.x));
    const py = umToCanvasY(Number(pk.y));
    const pr = p === 1 || p === 4 ? 11 : 13;
    ctx.fillStyle = "#06080d";
    ctx.beginPath();
    ctx.arc(px, py, pr, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = theme === "pub" ? "#9c7244" : "#5e6be8";
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // Aim preview & cue stick (only when cue ball is on table and player can shoot)
  const cueDown = snap[2] === 1n;
  if (aim.active && !cueDown) {
    const cx = umToCanvasX(Number(snap[0]!));
    const cy = umToCanvasY(Number(snap[1]!));

    if (aim.preview && aim.preview.cuePath.length > 1) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = "rgba(127, 233, 255, 0.72)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(umToCanvasX(aim.preview.cuePath[0]!.x), umToCanvasY(aim.preview.cuePath[0]!.y));
      for (let i = 1; i < aim.preview.cuePath.length; i++) {
        ctx.lineTo(
          umToCanvasX(aim.preview.cuePath[i]!.x),
          umToCanvasY(aim.preview.cuePath[i]!.y),
        );
      }
      ctx.stroke();

      if (aim.preview.hitBallPath.length > 1) {
        ctx.strokeStyle = "rgba(255, 211, 107, 0.85)";
        ctx.beginPath();
        ctx.moveTo(
          umToCanvasX(aim.preview.hitBallPath[0]!.x),
          umToCanvasY(aim.preview.hitBallPath[0]!.y),
        );
        for (let i = 1; i < aim.preview.hitBallPath.length; i++) {
          ctx.lineTo(
            umToCanvasX(aim.preview.hitBallPath[i]!.x),
            umToCanvasY(aim.preview.hitBallPath[i]!.y),
          );
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    // Cue stick behind cue ball, pulled back proportionally to power
    const pullback = 12 + (aim.power / 1000) * 34;
    const stickLen = 115;
    const ux = Math.cos(aim.angleRad);
    const uy = Math.sin(aim.angleRad);
    const tipX = cx - ux * pullback;
    const tipY = cy - uy * pullback;
    const buttX = cx - ux * (pullback + stickLen);
    const buttY = cy - uy * (pullback + stickLen);

    ctx.strokeStyle = "#d9a966";
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(buttX, buttY);
    ctx.lineTo(tipX, tipY);
    ctx.stroke();

    ctx.strokeStyle = "#7fe9ff";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(tipX + ux * 4, tipY + uy * 4);
    ctx.stroke();
  }

  // Balls
  const rPx = Math.max(5.5, (Number(POOL_R) / Number(POOL_W)) * PLAY_W);
  for (let b = 0; b < 16; b++) {
    if (snap[b * 3 + 2] === 1n) continue;
    const bx = umToCanvasX(Number(snap[b * 3]!));
    const by = umToCanvasY(Number(snap[b * 3 + 1]!));
    const col = BALL_COLORS[b] ?? "#ffffff";

    // Shadow
    ctx.fillStyle = "rgba(0,0,0,0.42)";
    ctx.beginPath();
    ctx.arc(bx + 1.5, by + 2, rPx, 0, Math.PI * 2);
    ctx.fill();

    // Base sphere
    ctx.fillStyle = b >= 9 ? "#f5f7fb" : col;
    ctx.beginPath();
    ctx.arc(bx, by, rPx, 0, Math.PI * 2);
    ctx.fill();

    // Stripe band for 9..15
    if (b >= 9) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(bx, by, rPx, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = col;
      ctx.fillRect(bx - rPx, by - rPx * 0.48, rPx * 2, rPx * 0.96);
      ctx.restore();
    }

    // Crisp specular dot & dark outline
    ctx.fillStyle = "rgba(255,255,255,0.6)";
    ctx.fillRect(Math.round(bx - rPx * 0.42), Math.round(by - rPx * 0.45), 2, 2);
    ctx.strokeStyle = b === 8 ? "#6c7894" : "rgba(6,8,14,0.75)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(bx, by, rPx, 0, Math.PI * 2);
    ctx.stroke();

    // Tiny readable ball number
    if (b > 0) {
      ctx.fillStyle = b === 8 ? "#f5f7fb" : "#0b0e14";
      ctx.font = "bold 7px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(b), bx, by + 0.5);
    }
  }
}

/**
 * Interactive Pixel Atelier 8-Ball Pool Modal (`<dialog>` native top-layer).
 * Supports instant Solo / vs House AI Practice AND live cross-client `NetMatch`
 * head-to-head games against 3D Godot and 2D web players.
 */
export function PoolTableModal({
  open,
  venueTitle,
  venueTheme,
  signedInWallet,
  activeMatch,
  matchVersion,
  wallet,
  gate,
  resolveChainName,
  onSendMove,
  onConfirmStake,
  onRecheckWager,
  onOpenSocial,
  onClose,
}: PoolTableModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const practiceRef = useRef<EightBall>(new EightBall());

  const [mode, setMode] = useState<"live" | "practice">(() => (activeMatch ? "live" : "practice"));
  const [practiceVsAi, setPracticeVsAi] = useState(true);
  const [practiceTick, setPracticeTick] = useState(0);
  const [practiceNotice, setPracticeNotice] = useState("Aim with pointer or slider, then click Shoot.");

  const [angleRad, setAngleRad] = useState(0.012);
  const [power, setPower] = useState(820);
  const [draggingAim, setDraggingAim] = useState(false);

  const [animFrames, setAnimFrames] = useState<readonly BigInt64Array[] | null>(null);
  const [animIdx, setAnimIdx] = useState(0);
  const lastAnimatedNetTxRef = useRef<string>("");

  const [payBusy, setPayBusy] = useState(false);
  const [payFeedback, setPayFeedback] = useState<{
    readonly tone: "ok" | "warn" | "info";
    readonly text: string;
    readonly txHash?: string;
  } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Automatically jump into Live tab whenever an active live Pool match arrives
  useEffect(() => {
    if (activeMatch && activeMatch.m.kind === "pool") {
      setMode("live");
    }
  }, [activeMatch, matchVersion]);

  useEffect(() => {
    if (!open) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 2000);
    return () => window.clearInterval(id);
  }, [open]);

  // Sync native `<dialog>` top layer
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  // Progressive-enhancement light dismiss where `closedby` is unsupported
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg || "closedBy" in HTMLDialogElement.prototype) return;
    const outside = (e: PointerEvent) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = outside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && outside(e) && dlg.open) dlg.close();
      pressedOutside = false;
    };
    dlg.addEventListener("pointerdown", onDown);
    dlg.addEventListener("pointerup", onUp);
    return () => {
      dlg.removeEventListener("pointerdown", onDown);
      dlg.removeEventListener("pointerup", onUp);
    };
  }, []);

  const liveMatch = mode === "live" && activeMatch && activeMatch.m.kind === "pool" ? activeMatch : null;
  const currentGame: EightBall = liveMatch
    ? (liveMatch.m.game as EightBall)
    : practiceRef.current;
  const myIndex: -1 | 0 | 1 = liveMatch ? liveMatch.indexOf(signedInWallet) : 0;

  // Trigger live animation whenever a new remote/local `NetMatch` shot lands
  useEffect(() => {
    if (!open || !liveMatch) return;
    const ls = liveMatch.m.lastShot;
    if (ls && ls.tx !== lastAnimatedNetTxRef.current && ls.frames && ls.frames.length > 0) {
      lastAnimatedNetTxRef.current = ls.tx;
      setAnimFrames(ls.frames);
      setAnimIdx(0);
    }
  }, [open, liveMatch, matchVersion]);

  // Step through shot playback frames smoothly (~60 fps)
  useEffect(() => {
    if (!animFrames || animFrames.length === 0) return;
    if (animIdx >= animFrames.length - 1) {
      const doneTimer = window.setTimeout(() => {
        setAnimFrames(null);
        setAnimIdx(0);
      }, 90);
      return () => window.clearTimeout(doneTimer);
    }
    const raf = window.requestAnimationFrame(() => {
      setAnimIdx((i) => Math.min(animFrames.length - 1, i + 1));
    });
    return () => window.cancelAnimationFrame(raf);
  }, [animFrames, animIdx]);

  const isAnimating = animFrames !== null && animFrames.length > 0;
  const canShoot = useMemo(() => {
    if (isAnimating) return false;
    if (liveMatch) {
      return (
        liveMatch.m.status === "playing" &&
        !liveMatch.m.abandoned &&
        !liveMatch.m.disputed &&
        myIndex >= 0 &&
        currentGame.turn === myIndex
      );
    }
    return !currentGame.over() && (!practiceVsAi || currentGame.turn === 0);
  }, [isAnimating, liveMatch, myIndex, currentGame, practiceVsAi, matchVersion, practiceTick]);

  const dxInt = Math.round(Math.cos(angleRad) * 10_000);
  const dyInt = Math.round(Math.sin(angleRad) * 10_000);

  const preview = useMemo(() => {
    if (!open || !canShoot) return null;
    return currentGame.sim.preview(dxInt, dyInt, power);
  }, [open, canShoot, currentGame, dxInt, dyInt, power, matchVersion, practiceTick]);

  const displayedSnap = useMemo(() => {
    if (animFrames && animFrames.length > 0) {
      return animFrames[Math.min(animIdx, animFrames.length - 1)]!;
    }
    return currentGame.sim.snapshot();
  }, [animFrames, animIdx, currentGame, matchVersion, practiceTick]);

  // Paint the billiard table canvas
  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    drawPoolTableCanvas(ctx, displayedSnap, venueTheme, {
      active: canShoot,
      angleRad,
      power,
      preview,
    });
  }, [open, displayedSnap, venueTheme, canShoot, angleRad, power, preview]);

  // House AI turn in solo practice mode
  useEffect(() => {
    if (!open || liveMatch || !practiceVsAi || isAnimating) return;
    const g = practiceRef.current;
    if (g.over() || g.turn !== 1) return;
    const timer = window.setTimeout(() => {
      const shot = computePracticePoolShot(g, 1);
      const res = g.shot(1, shot.dx, shot.dy, shot.power, 14);
      if (res.frames && res.frames.length > 0) {
        setAnimFrames(res.frames);
        setAnimIdx(0);
      }
      setPracticeNotice(formatPracticeShotSummary("House", res));
      setPracticeTick((v) => v + 1);
    }, 520);
    return () => window.clearTimeout(timer);
  }, [open, liveMatch, practiceVsAi, isAnimating, practiceTick]);

  const updateAimFromPointer = useCallback(
    (e: ReactPointerEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const sx = ((e.clientX - rect.left) / rect.width) * CANVAS_W;
      const sy = ((e.clientY - rect.top) / rect.height) * CANVAS_H;
      const targetX = canvasToUmX(sx);
      const targetY = canvasToUmY(sy);
      const cueX = Number(currentGame.sim.px[0]!);
      const cueY = Number(currentGame.sim.py[0]!);
      const dx = targetX - cueX;
      const dy = targetY - cueY;
      if (Math.hypot(dx, dy) > 1000) {
        setAngleRad(Math.atan2(dy, dx));
      }
    },
    [currentGame],
  );

  const handleShoot = useCallback(() => {
    if (!canShoot) return;
    if (liveMatch) {
      onSendMove(liveMatch.id(), "shot", [dxInt, dyInt, power]);
      return;
    }
    const g = practiceRef.current;
    const actor = g.turn;
    const res = g.shot(actor, dxInt, dyInt, power, 14);
    if (res.frames && res.frames.length > 0) {
      setAnimFrames(res.frames);
      setAnimIdx(0);
    }
    const whoLabel = actor === 0 ? "You" : practiceVsAi ? "House" : "Player 2";
    setPracticeNotice(formatPracticeShotSummary(whoLabel, res));
    setPracticeTick((v) => v + 1);
  }, [canShoot, liveMatch, onSendMove, dxInt, dyInt, power, practiceVsAi]);

  const handleResetPractice = useCallback(() => {
    practiceRef.current = new EightBall();
    setAnimFrames(null);
    setAnimIdx(0);
    setAngleRad(0.012);
    setPower(820);
    setPracticeNotice("Fresh rack! Break when ready.");
    setPracticeTick((v) => v + 1);
  }, []);

  const handlePayWager = useCallback(async () => {
    if (!liveMatch || payBusy) return;
    const m = liveMatch.m;
    const connected = wallet.account?.toLowerCase() ?? "";
    if (!connected) {
      setPayFeedback({
        tone: "warn",
        text: "Connect or unlock your player wallet first to settle the wager via TxGate.",
      });
      return;
    }
    const localAgreed = loadAgreedStake(m.id, connected);
    const refusal = wagerPayRefusal(m, connected, localAgreed);
    if (refusal !== "") {
      setPayFeedback({ tone: "warn", text: `Blocked: ${refusal}.` });
      return;
    }
    setPayBusy(true);
    setPayFeedback({
      tone: "info",
      text: `Running DRYRUN for AFFECTION.transfer(${shortWallet(m.winner)}, ${formatStakeAffection(m.stake)})…`,
    });
    try {
      const abi = await loadActionAbi("IERC20.json");
      const data = encodeErc20Transfer(m.winner as Address, m.stake);
      const outcome = await gate.send({
        to: AFFECTION_ADDRESS,
        data,
        account: wallet.account as Address,
        abi,
        meta: {
          source: "manual",
          label: `Pool #${m.id} honour-bound wager (${formatStakeAffection(m.stake)})`,
        },
      });
      if (outcome.status === "sent") {
        const blkTxt =
          outcome.receipt?.blockNumber !== null && outcome.receipt?.blockNumber !== undefined
            ? `block ${outcome.receipt.blockNumber.toString()}`
            : "pending block";
        setPayFeedback({
          tone: "ok",
          text: `Wager transfer broadcast (${blkTxt}) — re-checking chain Transfer log…`,
          txHash: outcome.txHash,
        });
        onRecheckWager(m.id);
      } else if (outcome.status === "aborted") {
        setPayFeedback({ tone: "warn", text: `Cancelled: ${outcome.reason}` });
      } else if (outcome.status === "denied") {
        setPayFeedback({ tone: "warn", text: outcome.reasons.join("; ") });
      } else if (outcome.status === "sim-failed") {
        setPayFeedback({
          tone: "warn",
          text:
            outcome.envelope.sim?.error?.decoded ||
            outcome.envelope.sim?.error?.message ||
            "DRYRUN reverted.",
        });
      } else {
        setPayFeedback({ tone: "warn", text: "Wallet signer unavailable." });
      }
    } catch (err) {
      setPayFeedback({
        tone: "warn",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPayBusy(false);
    }
  }, [liveMatch, payBusy, wallet.account, gate, onRecheckWager]);

  // Keyboard aim/fire shortcuts while modal open
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setAngleRad((a) => a - (e.shiftKey ? 0.008 : 0.04));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setAngleRad((a) => a + (e.shiftKey ? 0.008 : 0.04));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setPower((p) => Math.min(1000, p + 40));
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setPower((p) => Math.max(80, p - 40));
      } else if (e.key === "Enter" || e.key === " ") {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag !== "BUTTON" && tag !== "INPUT") {
          e.preventDefault();
          handleShoot();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, handleShoot]);

  const solidsLeft = [1, 2, 3, 4, 5, 6, 7].filter((b) => currentGame.sim.onTable(b));
  const stripesLeft = [9, 10, 11, 12, 13, 14, 15].filter((b) => currentGame.sim.onTable(b));
  const eightUp = currentGame.sim.onTable(8);

  const p0Name = liveMatch ? resolveChainName(liveMatch.m.players[0]) : "You";
  const p1Name = liveMatch
    ? resolveChainName(liveMatch.m.players[1])
    : practiceVsAi
      ? "House AI"
      : "Player 2";

  const claimReady =
    liveMatch !== null &&
    (myIndex === 0 || myIndex === 1) &&
    liveMatch.claimableBy(myIndex, nowMs);
  const idleSecsLeft =
    liveMatch !== null
      ? Math.max(0, Math.ceil((IDLE_CLAIM_MS - (nowMs - liveMatch.lastMoveTime())) / 1000))
      : 0;

  const connectedLower = wallet.account?.toLowerCase() ?? "";
  const showPayButton =
    liveMatch !== null &&
    wagerIOwe(liveMatch.m, connectedLower || signedInWallet.toLowerCase()) &&
    !liveMatch.m.disputed;

  return (
    <dialog
      ref={dialogRef}
      className="atelier-modal game-modal pool-modal"
      aria-labelledby="pool-modal-title"
      closedby="any"
      onClose={onClose}
    >
      <div className="game-modal-shell">
        <header className="game-modal-head">
          <div>
            <span className="game-modal-eyebrow">
              {venueTitle.toUpperCase()} · 2.54 × 1.27 M INTEGER PHYSICS
            </span>
            <h1 id="pool-modal-title" className="game-modal-title">
              8-Ball Pool Table
            </h1>
          </div>
          <div className="game-mode-switch" role="tablist" aria-label="Pool table mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "practice"}
              className={mode === "practice" ? "game-tab is-active" : "game-tab"}
              onClick={() => setMode("practice")}
            >
              Solo Practice
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "live"}
              className={mode === "live" ? "game-tab is-active" : "game-tab"}
              onClick={() => setMode("live")}
            >
              Live Match {activeMatch && activeMatch.m.kind === "pool" ? `(#${activeMatch.id()})` : ""}
            </button>
          </div>
          <button
            type="button"
            className="icon-close"
            onClick={onClose}
            aria-label="Close pool table"
            autoFocus
          >
            ×
          </button>
        </header>

        {/* Status / Match Bar */}
        <div className="game-status-strip">
          <div className={currentGame.turn === 0 && !currentGame.over() ? "game-player-pill is-turn" : "game-player-pill"}>
            <span className="game-player-name">{p0Name}</span>
            <span className="game-player-group mono">
              {currentGame.groups[0] ? currentGame.groups[0].toUpperCase() : "OPEN"}
            </span>
          </div>

          <div className="game-center-badge mono">
            {liveMatch ? (
              liveMatch.m.abandoned ? (
                "ABANDONED"
              ) : liveMatch.m.disputed ? (
                "DISPUTED"
              ) : liveMatch.m.status === "confirm" ? (
                `STAKE ${formatStakeAffection(liveMatch.m.stake)}?`
              ) : liveMatch.over() ? (
                `${resolveChainName(liveMatch.m.winner)} WON`
              ) : (
                `${currentGame.turn === 0 ? p0Name : p1Name}'S SHOT · #${liveMatch.id()}`
              )
            ) : currentGame.over() ? (
              `${currentGame.winner === 0 ? p0Name : p1Name} WON`
            ) : (
              `${currentGame.turn === 0 ? p0Name : p1Name}'S TURN · SHOT ${currentGame.shots + 1}`
            )}
          </div>

          <div className={currentGame.turn === 1 && !currentGame.over() ? "game-player-pill is-turn" : "game-player-pill"}>
            <span className="game-player-name">{p1Name}</span>
            <span className="game-player-group mono">
              {currentGame.groups[1] ? currentGame.groups[1].toUpperCase() : "OPEN"}
            </span>
          </div>
        </div>

        {/* Live Match Stake / No-Match Banner */}
        {mode === "live" && !liveMatch && (
          <div className="game-banner is-info">
            <span>
              No live 8-Ball match is active at this table yet. Challenge a signed-in player from
              Online &amp; Invites (2D web or 3D Godot) or practice right now!
            </span>
            <button type="button" className="action-btn-sm" onClick={onOpenSocial}>
              Challenge Player [P]
            </button>
          </div>
        )}

        {liveMatch && liveMatch.m.status === "confirm" && !liveMatch.m.abandoned && (
          <div className="game-banner is-warn">
            <span>
              {wagerText(liveMatch.m, signedInWallet, resolveChainName)}
            </span>
            <div className="game-banner-actions">
              {(myIndex === 0 || myIndex === 1) && !liveMatch.m.stakeOk[myIndex] && (
                <button
                  type="button"
                  className="action-btn-sm"
                  onClick={() => onConfirmStake(liveMatch.id(), true)}
                >
                  Confirm {formatStakeAffection(liveMatch.m.stake)} Stake
                </button>
              )}
              {myIndex >= 0 && (
                <button
                  type="button"
                  className="ghost-btn-sm"
                  onClick={() => onConfirmStake(liveMatch.id(), false)}
                >
                  Play Without Stake
                </button>
              )}
            </div>
          </div>
        )}

        {liveMatch && liveMatch.m.status !== "confirm" && wagerCode(liveMatch.m) !== "none" && (
          <div className={showPayButton ? "game-banner is-warn" : "game-banner is-info"}>
            <span>{wagerText(liveMatch.m, signedInWallet, resolveChainName)}</span>
            <div className="game-banner-actions">
              {showPayButton && (
                <button
                  type="button"
                  className="action-btn-sm"
                  disabled={payBusy}
                  onClick={() => void handlePayWager()}
                >
                  {payBusy ? "Simulating…" : `Pay ${formatStakeAffection(liveMatch.m.stake)} via TxGate`}
                </button>
              )}
              {liveMatch.over() && wagerCode(liveMatch.m) !== "paid" && (
                <button
                  type="button"
                  className="ghost-btn-sm"
                  onClick={() => onRecheckWager(liveMatch.id())}
                >
                  Re-check Chain
                </button>
              )}
            </div>
          </div>
        )}

        {payFeedback && (
          <div className={`game-banner is-${payFeedback.tone}`}>
            <span>{payFeedback.text}</span>
            {payFeedback.txHash && (
              <a
                href={`${EXPLORER_TX}${payFeedback.txHash}`}
                target="_blank"
                rel="noreferrer"
                className="inline-link mono"
              >
                Explorer ↗
              </a>
            )}
          </div>
        )}

        {/* Table Canvas */}
        <div className="pool-canvas-frame">
          <canvas
            ref={canvasRef}
            width={CANVAS_W}
            height={CANVAS_H}
            className="pool-canvas"
            aria-label="Top-down 8-Ball Pool table. Click or drag to aim the cue."
            onPointerDown={(e) => {
              if (!canShoot) return;
              setDraggingAim(true);
              e.currentTarget.setPointerCapture(e.pointerId);
              updateAimFromPointer(e);
            }}
            onPointerMove={(e) => {
              if (!canShoot || !draggingAim) return;
              updateAimFromPointer(e);
            }}
            onPointerUp={(e) => {
              if (draggingAim) {
                setDraggingAim(false);
                try {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                } catch {
                  /* ignore */
                }
              }
            }}
          />
        </div>

        {/* Ball Rack Tracker */}
        <div className="pool-rack-row">
          <div className="pool-group-tray">
            <span className="pool-group-label">SOLIDS ({solidsLeft.length})</span>
            <div className="pool-ball-dots">
              {[1, 2, 3, 4, 5, 6, 7].map((b) => (
                <span
                  key={b}
                  className={solidsLeft.includes(b) ? "pool-ball-dot" : "pool-ball-dot is-down"}
                  style={{ background: BALL_COLORS[b] }}
                  title={`Solid #${b}`}
                >
                  {b}
                </span>
              ))}
            </div>
          </div>

          <span
            className={eightUp ? "pool-ball-dot is-eight" : "pool-ball-dot is-eight is-down"}
            title="8-Ball"
          >
            8
          </span>

          <div className="pool-group-tray">
            <span className="pool-group-label">STRIPES ({stripesLeft.length})</span>
            <div className="pool-ball-dots">
              {[9, 10, 11, 12, 13, 14, 15].map((b) => (
                <span
                  key={b}
                  className={stripesLeft.includes(b) ? "pool-ball-dot is-stripe" : "pool-ball-dot is-stripe is-down"}
                  style={{ borderColor: BALL_COLORS[b] }}
                  title={`Stripe #${b}`}
                >
                  {b}
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* Controls Footer */}
        <div className="pool-controls-bar">
          <label className="pool-slider-field">
            <span className="mono">ANGLE {Math.round(((angleRad * 180) / Math.PI + 360) % 360)}°</span>
            <input
              type="range"
              min={-3142}
              max={3142}
              value={Math.round(angleRad * 1000)}
              disabled={!canShoot}
              onChange={(e) => setAngleRad(Number(e.target.value) / 1000)}
            />
          </label>
          <label className="pool-slider-field">
            <span className="mono">POWER {Math.round(power / 10)}%</span>
            <input
              type="range"
              min={80}
              max={1000}
              step={10}
              value={power}
              disabled={!canShoot}
              onChange={(e) => setPower(Number(e.target.value))}
            />
          </label>
          <button
            type="button"
            className="action-btn pool-shoot-btn"
            disabled={!canShoot}
            onClick={handleShoot}
          >
            {isAnimating ? "Rolling…" : "Shoot Cue"}
          </button>
        </div>

        {/* Bottom Log & Secondary Actions */}
        <footer className="game-modal-foot">
          <div className="game-log-line mono">
            {liveMatch
              ? liveMatch.m.events[liveMatch.m.events.length - 1] ??
                `Match #${liveMatch.id()} · ${wagerShort(liveMatch.m, signedInWallet)}`
              : practiceNotice}
          </div>
          <div className="game-foot-actions">
            {mode === "practice" ? (
              <>
                <label className="game-toggle-inline">
                  <input
                    type="checkbox"
                    checked={practiceVsAi}
                    onChange={(e) => setPracticeVsAi(e.target.checked)}
                  />
                  vs House AI
                </label>
                <button type="button" className="ghost-btn-sm" onClick={handleResetPractice}>
                  Re-Rack
                </button>
              </>
            ) : (
              liveMatch &&
              !liveMatch.over() &&
              !liveMatch.m.abandoned &&
              (myIndex === 0 || myIndex === 1) && (
                <>
                  {!liveMatch.m.seated[myIndex] && (
                    <button
                      type="button"
                      className="ghost-btn-sm"
                      onClick={() => onSendMove(liveMatch.id(), "sit")}
                    >
                      Sit Down
                    </button>
                  )}
                  {claimReady && (
                    <button
                      type="button"
                      className="action-btn-sm"
                      onClick={() => onSendMove(liveMatch.id(), "claim")}
                    >
                      Claim Idle Win
                    </button>
                  )}
                  {!claimReady && liveMatch.m.status === "playing" && currentGame.turn !== myIndex && (
                    <span className="game-idle-hint mono">
                      Claim in {Math.floor(idleSecsLeft / 60)}m {idleSecsLeft % 60}s
                    </span>
                  )}
                  <button
                    type="button"
                    className="ghost-btn-sm is-danger"
                    onClick={() => onSendMove(liveMatch.id(), "concede")}
                  >
                    Concede
                  </button>
                </>
              )
            )}
          </div>
        </footer>
      </div>
    </dialog>
  );
}

function formatPracticeShotSummary(who: string, res: EightBallShotOutcome): string {
  if (!res.ok) return res.why ?? "Shot refused.";
  const potted = (res.pocketed ?? []).filter((b) => b !== 0);
  const bits: string[] = [];
  if (potted.length > 0) bits.push(`potted ${potted.join(", ")}`);
  if (res.scratch) bits.push("scratch (cue spotted)");
  else if (res.foul) bits.push("foul");
  if (res.assigned) bits.push(`takes ${res.assigned}`);
  if (res.result) bits.push(res.result);
  return `${who}: ${bits.length > 0 ? bits.join(" · ") : "no ball pocketed"}.`;
}

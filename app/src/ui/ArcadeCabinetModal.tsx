import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Address } from "viem";
import { encodeErc20Transfer, loadActionAbi } from "@/core/chain/actions";
import { AFFECTION_ADDRESS, EXPLORER_TX } from "@/core/chain/addresses";
import { makeResilientReadClient } from "@/core/chain/client";
import type { GateApi } from "@/core/chain/GateContext";
import type { WalletApi } from "@/core/wallet/WalletContext";
import {
  ARCADE_H,
  ARCADE_W,
  IN_DOWN,
  IN_FIRE,
  IN_LEFT,
  IN_RIGHT,
  IN_UP,
  replayDailyLog,
  type ArcadeGameBase,
} from "@/games/arcadeMini";
import { createArcadeCabinet } from "@/games/bonusArcade";
import {
  ARCADE_GAME_CATALOG,
  BONUS_ARCADE_GAMES,
  DAILY_ATTEMPTS,
  DAILY_MAX_LOG_CHARS,
  FOLKLORE_GAME_CARTRIDGES,
  FOLKLORE_SPRITE_CARTRIDGES,
  PLAYABLE_ARCADE_GAMES,
  cleanDailyBoard,
  cleanDailyRow,
  dailySeedText,
  dailyTitleOf,
  encodeInputLog,
  findDailySeedBlock,
  gameForDay,
  isArcadeCabinetId,
  isCartridgeCabinetId,
  isPlayableArcadeGame,
  isSpriteCartridgeId,
  leftText,
  localDailySnapshot,
  nextLocalPracticeNonce,
  practiceSeed,
  recordLocalDailyScore,
  sortDailyRows,
  startLocalDailyAttempt,
  syncLocalDailyUsed,
  todayUtc,
  type ArcadeCabinetId,
  type CleanDailyBoard,
  type DailyBoardRow,
  type DailySeedState,
} from "@/games/daily";
import type { NetClient } from "@/net/client";
import { grouped } from "@/net/events";
import { cleanText, shortWallet, strOf } from "@/net/proto";

export interface ArcadeCabinetModalProps {
  readonly open: boolean;
  readonly initialGameId: string;
  readonly initialTab?: "play" | "daily" | "board";
  readonly qingAddress: string;
  readonly venueTitle: string;
  readonly rpcUrl: string;
  readonly netClient: NetClient;
  readonly isOnline: boolean;
  readonly hasDailyFeature: boolean;
  readonly signedInWallet: string;
  readonly wallet: WalletApi;
  readonly gate: GateApi;
  readonly resolveChainName: (wallet: string) => string;
  readonly onRequestSignIn: () => void;
  readonly onClose: () => void;
}

type ArcadeTab = "play" | "daily" | "board";
type CabinetRackGroup = "games" | "cart_games" | "cart_art";

function rackGroupFor(id: ArcadeCabinetId): CabinetRackGroup {
  const kind = ARCADE_GAME_CATALOG[id]?.kind;
  if (kind === "cart_game") return "cart_games";
  if (kind === "cart_sprite") return "cart_art";
  return "games";
}

interface ActiveRunMeta {
  readonly gameId: ArcadeCabinetId;
  readonly kind: "free" | "daily_practice" | "daily_scored";
  readonly boardRun: boolean;
  readonly day: string;
  readonly seed: number;
  readonly attempt: number;
  readonly block: number;
  readonly label: string;
}

const ARCADE_PLAY_FEE_WEI = 1_000_000_000_000_000_000n; // exact 1 Ⓐ (`ArcadePay.FEE_WEI`)

/**
 * Interactive Pixel Atelier Retro CRT Arcade Cabinet & Daily Challenge Modal
 * (`<dialog>` native top-layer).
 *
 * Plays ALL 19 Rave Arcade cabinets natively at 320×240 crisp nearest-neighbor
 * resolution: the 6 UTC Daily Challenge games, 2 bonus cabinets (**Pact Forge**
 * and **Folklore Duel**), 5 interactive **Folklore 6502** game cartridges, and
 * 6 Folklore 6502 sprite exhibition cartridges, alongside live `NetDaily`
 * (`C_DAILY_*`) boards, per-cabinet high scores (`C_LB_TOP` / `C_LB_SUBMIT`),
 * and optional 1 Ⓐ DRYRUN-first `txGate` credits.
 */
export function ArcadeCabinetModal({
  open,
  initialGameId,
  initialTab = "play",
  qingAddress,
  venueTitle,
  rpcUrl,
  netClient,
  isOnline,
  hasDailyFeature,
  signedInWallet,
  wallet,
  gate,
  resolveChainName,
  onRequestSignIn,
  onClose,
}: ArcadeCabinetModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const gameRef = useRef<ArcadeGameBase | null>(null);
  const keyMaskRef = useRef<number>(0);
  const btnMaskRef = useRef<number>(0);
  const runMetaRef = useRef<ActiveRunMeta | null>(null);

  const today = useMemo(() => todayUtc(), [open]);
  const todayGameId = useMemo(() => gameForDay(today), [today]);

  const [tab, setTab] = useState<ArcadeTab>(initialTab);
  const [selectedGame, setSelectedGame] = useState<ArcadeCabinetId>(() =>
    isArcadeCabinetId(initialGameId) ? initialGameId : "void_lanes",
  );
  const [rackGroup, setRackGroup] = useState<CabinetRackGroup>(() =>
    rackGroupFor(isArcadeCabinetId(initialGameId) ? initialGameId : "void_lanes"),
  );
  const [inspectNotice, setInspectNotice] = useState<string>("");
  const [runMeta, setRunMeta] = useState<ActiveRunMeta | null>(null);
  const [runBanner, setRunBanner] = useState<string>("");
  const [runHud, setRunHud] = useState<{
    readonly playing: boolean;
    readonly over: boolean;
    readonly score: number;
    readonly lives: number;
  }>({ playing: false, over: false, score: 0, lives: 3 });

  const [seedState, setSeedState] = useState<DailySeedState>({ state: "checking", day: today });
  const [dailyBoard, setDailyBoard] = useState<CleanDailyBoard | null>(null);
  const [dailyBoardLoading, setDailyBoardLoading] = useState(false);
  const [dailyBoardErr, setDailyBoardErr] = useState("");
  const [localDailyTick, setLocalDailyTick] = useState(0);

  const [cabBoardRows, setCabBoardRows] = useState<readonly DailyBoardRow[]>([]);
  const [cabBoardStatus, setCabBoardStatus] = useState<"idle" | "loading" | "ok" | "error">("idle");
  const [cabBoardErr, setCabBoardErr] = useState("");

  const [creditCount, setCreditCount] = useState(0);
  const [creditBusy, setCreditBusy] = useState(false);
  const [creditMsg, setCreditMsg] = useState<{
    readonly tone: "ok" | "warn" | "info";
    readonly text: string;
    readonly txHash?: string;
  } | null>(null);

  const readClient = useMemo(() => makeResilientReadClient(rpcUrl), [rpcUrl]);
  const whoKey = signedInWallet || wallet.account?.toLowerCase() || "guest";
  const localDaily = useMemo(
    () => localDailySnapshot(today, whoKey),
    [today, whoKey, localDailyTick],
  );

  // Sync incoming selection whenever modal opens
  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    if (isArcadeCabinetId(initialGameId)) {
      setSelectedGame(initialGameId);
      setRackGroup(rackGroupFor(initialGameId));
      setInspectNotice("");
    } else if (initialGameId !== "") {
      const fallback: ArcadeCabinetId = isPlayableArcadeGame(todayGameId)
        ? todayGameId
        : "void_lanes";
      setSelectedGame(fallback);
      setRackGroup(rackGroupFor(fallback));
      setInspectNotice("");
    }
  }, [open, initialGameId, initialTab, todayGameId]);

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

  const refreshDailyBoard = useCallback(async () => {
    if (!isOnline || !hasDailyFeature) {
      setDailyBoard(null);
      setDailyBoardErr(
        !isOnline
          ? "Offline — connect to the live game server for the Daily Challenge board."
          : "This game server does not advertise the daily board feature.",
      );
      return;
    }
    setDailyBoardLoading(true);
    setDailyBoardErr("");
    try {
      const raw = await netClient.dailyBoard(today, 10);
      const cleaned = cleanDailyBoard(raw);
      if (cleaned.ok) {
        setDailyBoard(cleaned);
        if (cleaned.me.signed && signedInWallet !== "") {
          syncLocalDailyUsed(today, signedInWallet, cleaned.me.used);
          setLocalDailyTick((v) => v + 1);
        }
      } else {
        setDailyBoard(null);
        setDailyBoardErr(cleaned.error || "—");
      }
    } catch {
      setDailyBoard(null);
      setDailyBoardErr("—");
    } finally {
      setDailyBoardLoading(false);
    }
  }, [isOnline, hasDailyFeature, netClient, today, signedInWallet]);

  const cabinetBoardId = `${qingAddress.toLowerCase()}/arcade:${selectedGame}`;

  const refreshCabinetBoard = useCallback(async () => {
    if (!isOnline) {
      setCabBoardRows([]);
      setCabBoardStatus("error");
      setCabBoardErr("— (offline)");
      return;
    }
    setCabBoardStatus("loading");
    setCabBoardErr("");
    try {
      const raw = await netClient.lbTop(cabinetBoardId, 10);
      if (raw["ok"] === false) {
        setCabBoardRows([]);
        setCabBoardStatus("error");
        setCabBoardErr(cleanText(strOf(raw["error"]), 140) || "—");
        return;
      }
      const list = Array.isArray(raw["rows"]) ? raw["rows"] : [];
      const rows: DailyBoardRow[] = [];
      for (const item of list) {
        const c = cleanDailyRow(item);
        if (c) rows.push(c);
      }
      setCabBoardRows(sortDailyRows(rows));
      setCabBoardStatus("ok");
    } catch {
      setCabBoardRows([]);
      setCabBoardStatus("error");
      setCabBoardErr("—");
    }
  }, [isOnline, netClient, cabinetBoardId]);

  // Fetch daily seed block from PulseChain & live boards on open
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setSeedState({ state: "checking", day: today });
    void findDailySeedBlock(today, readClient).then((st) => {
      if (!cancelled) setSeedState(st);
    });
    void refreshDailyBoard();
    return () => {
      cancelled = true;
    };
  }, [open, today, readClient, refreshDailyBoard]);

  useEffect(() => {
    if (open && tab === "board") {
      void refreshCabinetBoard();
    }
  }, [open, tab, refreshCabinetBoard]);

  const finishRun = useCallback(
    async (g: ArcadeGameBase, meta: ActiveRunMeta | null) => {
      if (!meta) return;
      const finalScore = g.score;

      if (meta.kind === "daily_practice" || meta.kind === "daily_scored") {
        const isPractice = meta.kind === "daily_practice";
        const isBest = recordLocalDailyScore(meta.day, whoKey, finalScore, isPractice);
        setLocalDailyTick((v) => v + 1);

        const logText = encodeInputLog(g.recStart, g.recSteps);
        const localCheck = replayDailyLog(meta.gameId, meta.seed, logText);
        const replayTag =
          localCheck.ok && localCheck.score === finalScore
            ? `local replay ✓ (${localCheck.steps} steps)`
            : `local replay check: ${localCheck.ok ? localCheck.score : localCheck.error}`;

        if (isPractice) {
          setRunBanner(
            `PRACTICE · ${grouped(finalScore)}${isBest ? " · NEW PRACTICE BEST" : ""} · ${replayTag}`,
          );
          return;
        }
        if (!meta.boardRun) {
          setRunBanner(
            `SCORED ${grouped(finalScore)} · attempt ${meta.attempt}/${DAILY_ATTEMPTS} · local only · ${replayTag}`,
          );
          return;
        }
        if (logText.length > DAILY_MAX_LOG_CHARS) {
          setRunBanner(
            `SCORED ${grouped(finalScore)} · input log exceeded ${DAILY_MAX_LOG_CHARS} chars (not submitted)`,
          );
          return;
        }
        setRunBanner(`SCORED ${grouped(finalScore)} · submitting input log for server replay…`);
        const res = await netClient.dailySubmit(meta.day, meta.attempt, finalScore, logText);
        if (res["ok"] === true) {
          const rank = typeof res["rank"] === "number" ? res["rank"] : 0;
          const kept = strOf(res["kept"]) !== "";
          setRunBanner(
            `SCORED ${grouped(finalScore)} ✓ REPLAYED BY SERVER · ${kept ? `your best stands (#${rank})` : rank > 0 ? `#${rank} today` : "on board"}`,
          );
          void refreshDailyBoard();
        } else {
          const err = cleanText(strOf(res["error"]), 160) || "—";
          setRunBanner(`SCORED ${grouped(finalScore)} · server refused replay: ${err}`);
        }
        return;
      }

      // Free / Cabinet Play: optionally submit to cabinet leaderboard if signed in
      if (isOnline && signedInWallet !== "" && finalScore > 0) {
        setRunBanner(`GAME OVER · ${grouped(finalScore)} · reporting to ${dailyTitleOf(meta.gameId)} board…`);
        const res = await netClient.lbSubmit(cabinetBoardId, {
          score: finalScore,
          game: meta.gameId,
        });
        if (res["ok"] === true) {
          const rank = typeof res["rank"] === "number" ? res["rank"] : 0;
          setRunBanner(
            `GAME OVER · ${grouped(finalScore)} · #${rank || "?"} on ${venueTitle} ${dailyTitleOf(meta.gameId)} board`,
          );
        } else {
          setRunBanner(`GAME OVER · SCORE ${grouped(finalScore)}`);
        }
      } else {
        setRunBanner(`GAME OVER · SCORE ${grouped(finalScore)}`);
      }
    },
    [whoKey, netClient, refreshDailyBoard, isOnline, signedInWallet, cabinetBoardId, venueTitle],
  );

  // Instantiate & animate selected cabinet game at 60 Hz while modal open
  useEffect(() => {
    if (!open) {
      gameRef.current?.stop();
      gameRef.current = null;
      return;
    }

    const g = createArcadeCabinet(selectedGame);
    g.onGameOver = () => {
      const meta = runMetaRef.current;
      void finishRun(g, meta);
    };
    g.attract();
    gameRef.current = g;
    runMetaRef.current = null;
    setRunMeta(null);
    setRunHud({ playing: false, over: false, score: 0, lives: 3 });

    let rafId = 0;
    let lastTs = performance.now();
    let hudTick = 0;

    const frame = (ts: number) => {
      const dt = Math.min(0.1, Math.max(0, (ts - lastTs) / 1000));
      lastTs = ts;
      g.setLiveInput(keyMaskRef.current | btnMaskRef.current);
      g.advance(dt);
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext("2d");
        if (ctx) g.render(ctx);
      }
      hudTick += 1;
      if (hudTick % 6 === 0 || g.over) {
        setRunHud({
          playing: g.playing,
          over: g.over,
          score: g.score,
          lives: g.lives,
        });
      }
      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);
    return () => {
      window.cancelAnimationFrame(rafId);
      g.stop();
    };
  }, [open, selectedGame, finishRun]);

  // Scoped keyboard input while modal is open (never leaks to PixiJS world!)
  useEffect(() => {
    if (!open) return;
    keyMaskRef.current = 0;

    const bitForKey = (code: string): number => {
      switch (code) {
        case "ArrowLeft":
        case "KeyA":
          return IN_LEFT;
        case "ArrowRight":
        case "KeyD":
          return IN_RIGHT;
        case "ArrowUp":
        case "KeyW":
          return IN_UP;
        case "ArrowDown":
        case "KeyS":
          return IN_DOWN;
        case "Space":
        case "KeyJ":
        case "KeyZ":
        case "Enter":
          return IN_FIRE;
        default:
          return 0;
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const bit = bitForKey(e.code);
      if (bit === 0) return;
      const g = gameRef.current;
      if (g?.playing) {
        e.preventDefault();
        e.stopPropagation();
        keyMaskRef.current |= bit;
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      const bit = bitForKey(e.code);
      if (bit !== 0) {
        keyMaskRef.current &= ~bit;
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      keyMaskRef.current = 0;
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [open]);

  const startCabinetRun = useCallback(() => {
    const g = gameRef.current;
    if (!g) return;
    const seed = (Date.now() ^ Math.floor(Math.random() * 0xffffff)) >>> 0;
    const meta: ActiveRunMeta = {
      gameId: selectedGame,
      kind: "free",
      boardRun: false,
      day: today,
      seed,
      attempt: 0,
      block: 0,
      label: `FREE PLAY · ${dailyTitleOf(selectedGame)}`,
    };
    g.recording = true;
    runMetaRef.current = meta;
    setRunMeta(meta);
    setRunBanner(meta.label);
    setTab("play");
    g.start(seed);
  }, [selectedGame, today]);

  const startDailyRun = useCallback(
    async (practice: boolean) => {
      const targetGame = isPlayableArcadeGame(todayGameId) ? todayGameId : null;
      if (!targetGame) {
        setRunBanner(
          `Today's Daily Challenge (${dailyTitleOf(todayGameId || "unknown")}) is a 3D Godot cabinet game. You can still play Void Lanes, Bar Raiser, or Entropy Drift free here!`,
        );
        return;
      }

      if (selectedGame !== targetGame) {
        setSelectedGame(targetGame);
        setRackGroup("games");
      }

      const launchWhenReady = (meta: ActiveRunMeta) => {
        setTab("play");
        // Wait one frame in case `selectedGame` switched
        window.requestAnimationFrame(() => {
          const g = gameRef.current;
          if (!g || g.id !== meta.gameId) return;
          g.recording = true;
          runMetaRef.current = meta;
          setRunMeta(meta);
          setRunBanner(meta.label);
          g.start(meta.seed);
        });
      };

      if (practice) {
        const n = nextLocalPracticeNonce(today);
        const seed = practiceSeed(today, n);
        launchWhenReady({
          gameId: targetGame,
          kind: "daily_practice",
          boardRun: false,
          day: today,
          seed,
          attempt: 0,
          block: 0,
          label: `DAILY PRACTICE · ${dailyTitleOf(targetGame)} · unlimited · not on board`,
        });
        return;
      }

      // Scored Daily Run requires real PulseChain seed block (Truth Contract!)
      let sd = seedState;
      if (sd.state !== "ok") {
        setRunBanner("Finding today's 00:00 UTC PulseChain seed block…");
        sd = await findDailySeedBlock(today, readClient);
        setSeedState(sd);
      }
      if (sd.state !== "ok" || sd.seed === undefined) {
        setRunBanner("The day's seed block could not be read: — (practice only).");
        return;
      }

      if (isOnline && hasDailyFeature && signedInWallet !== "") {
        setRunBanner("Requesting scored Daily Challenge attempt from server…");
        const r = await netClient.dailyStart(today);
        if (r["ok"] !== true) {
          const err = cleanText(strOf(r["error"]), 160) || "—";
          setRunBanner(`Server did not start scored run: ${err}`);
          return;
        }
        const att = typeof r["attempt"] === "number" ? r["attempt"] : 1;
        syncLocalDailyUsed(today, signedInWallet, att);
        setLocalDailyTick((v) => v + 1);
        launchWhenReady({
          gameId: targetGame,
          kind: "daily_scored",
          boardRun: true,
          day: today,
          seed: sd.seed,
          attempt: att,
          block: sd.block ?? 0,
          label: `DAILY SCORED · Attempt ${att}/${DAILY_ATTEMPTS} · Block #${grouped(sd.block ?? 0)} · server replayed`,
        });
        return;
      }

      const local = startLocalDailyAttempt(today, whoKey);
      setLocalDailyTick((v) => v + 1);
      if (!local.ok) {
        setRunBanner(local.error);
        return;
      }
      launchWhenReady({
        gameId: targetGame,
        kind: "daily_scored",
        boardRun: false,
        day: today,
        seed: sd.seed,
        attempt: local.attempt,
        block: sd.block ?? 0,
        label: `DAILY SCORED · Attempt ${local.attempt}/${DAILY_ATTEMPTS} · Block #${grouped(sd.block ?? 0)} · local only`,
      });
    },
    [
      todayGameId,
      selectedGame,
      today,
      seedState,
      readClient,
      isOnline,
      hasDailyFeature,
      signedInWallet,
      netClient,
      whoKey,
    ],
  );

  const handleBuyCredit = useCallback(async () => {
    if (creditBusy) return;
    if (!wallet.account) {
      setCreditMsg({
        tone: "warn",
        text: "Connect or unlock your player wallet first to pay 1 Ⓐ through TxGate.",
      });
      return;
    }
    setCreditBusy(true);
    setCreditMsg({
      tone: "info",
      text: `Simulating 1 Ⓐ arcade credit transfer to ${venueTitle} (${shortWallet(qingAddress)})…`,
    });
    try {
      const abi = await loadActionAbi("IERC20.json");
      const data = encodeErc20Transfer(qingAddress as Address, ARCADE_PLAY_FEE_WEI);
      const outcome = await gate.send({
        to: AFFECTION_ADDRESS,
        data,
        account: wallet.account,
        abi,
        meta: {
          source: "manual",
          label: `Arcade Credit · 1 Ⓐ to ${venueTitle}`,
        },
      });
      if (outcome.status === "sent") {
        setCreditCount((c) => c + 1);
        const blkTxt =
          outcome.receipt?.blockNumber !== null && outcome.receipt?.blockNumber !== undefined
            ? `block ${outcome.receipt.blockNumber.toString()}`
            : "pending block";
        setCreditMsg({
          tone: "ok",
          text: `1 Ⓐ credit sent (${blkTxt})!`,
          txHash: outcome.txHash,
        });
      } else if (outcome.status === "aborted") {
        setCreditMsg({ tone: "warn", text: `Cancelled: ${outcome.reason}` });
      } else if (outcome.status === "denied") {
        setCreditMsg({ tone: "warn", text: outcome.reasons.join("; ") });
      } else if (outcome.status === "sim-failed") {
        setCreditMsg({
          tone: "warn",
          text:
            outcome.envelope.sim?.error?.decoded ||
            outcome.envelope.sim?.error?.message ||
            "DRYRUN reverted.",
        });
      } else {
        setCreditMsg({ tone: "warn", text: "Wallet signer unavailable." });
      }
    } catch (err) {
      setCreditMsg({
        tone: "warn",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setCreditBusy(false);
    }
  }, [creditBusy, wallet.account, venueTitle, qingAddress, gate]);

  const holdBtn = (bit: number, down: boolean) => {
    if (down) btnMaskRef.current |= bit;
    else btnMaskRef.current &= ~bit;
  };

  const selectedMeta = ARCADE_GAME_CATALOG[selectedGame]!;
  const isSpriteCart = isSpriteCartridgeId(selectedGame);
  const isCart = isCartridgeCabinetId(selectedGame);
  const todayPlayable = isPlayableArcadeGame(todayGameId);
  const rackGames: readonly ArcadeCabinetId[] =
    rackGroup === "cart_games"
      ? FOLKLORE_GAME_CARTRIDGES
      : rackGroup === "cart_art"
        ? FOLKLORE_SPRITE_CARTRIDGES
        : [...PLAYABLE_ARCADE_GAMES, ...BONUS_ARCADE_GAMES];
  const usesHorizontalDpad =
    !isSpriteCart && selectedGame !== "bar_raiser" && selectedGame !== "pact_forge";
  const usesVerticalDpad =
    !isSpriteCart &&
    (selectedGame === "entropy_drift" ||
      selectedGame === "qing_orbit" ||
      selectedGame === "yue_courier" ||
      isCart);
  const usesUpOnlyButton = selectedGame === "pact_forge";
  const fireButtonLabel =
    selectedGame === "bar_raiser"
      ? "HOLD POUR"
      : selectedGame === "motzkin_sieve"
        ? "BOLT [SPACE]"
        : selectedGame === "qing_orbit"
          ? "DASH [SPACE]"
          : selectedGame === "yue_courier"
            ? "PULSE [SPACE]"
            : selectedGame === "void_lanes"
              ? "FLAG [SPACE]"
              : selectedGame === "pact_forge"
                ? "SQ × BASE (1) [SPACE]"
                : selectedGame === "folklore_duel"
                  ? "PLAY STAT [SPACE]"
                  : isCart
                    ? "FIRE ($E200) [SPACE]"
                    : "PULSE [SPACE]";
  const effectiveDailyUsed =
    dailyBoard && dailyBoard.me.signed ? dailyBoard.me.used : localDaily.used;
  const effectiveDailyLeft = Math.max(0, DAILY_ATTEMPTS - effectiveDailyUsed);

  return (
    <dialog
      ref={dialogRef}
      className="atelier-modal game-modal arcade-modal"
      aria-labelledby="arcade-modal-title"
      closedby="any"
      onClose={onClose}
    >
      <div className="game-modal-shell">
        <header className="game-modal-head">
          <div>
            <span className="game-modal-eyebrow">
              {venueTitle.toUpperCase()} · 320×240 DEEP FIELD CRT
            </span>
            <h1 id="arcade-modal-title" className="game-modal-title">
              Arcade Cabinet &amp; Daily Challenge
            </h1>
          </div>
          <div className="game-mode-switch" role="tablist" aria-label="Arcade views">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "play"}
              className={tab === "play" ? "game-tab is-active" : "game-tab"}
              onClick={() => setTab("play")}
            >
              Cabinet CRT
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "daily"}
              className={tab === "daily" ? "game-tab is-active" : "game-tab"}
              onClick={() => {
                setTab("daily");
                void refreshDailyBoard();
              }}
            >
              Daily ({dailyTitleOf(todayGameId || "void_lanes")})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "board"}
              className={tab === "board" ? "game-tab is-active" : "game-tab"}
              onClick={() => setTab("board")}
            >
              Cabinet Board
            </button>
          </div>
          <button
            type="button"
            className="icon-close"
            onClick={onClose}
            aria-label="Close arcade cabinet"
            autoFocus
          >
            ×
          </button>
        </header>

        {inspectNotice !== "" && <div className="game-banner is-info">{inspectNotice}</div>}

        {tab === "play" && (
          <div className="arcade-play-grid">
            {/* 19-Cabinet Rack Group Filter + Pills */}
            <div className="arcade-rack-bar">
              <div className="arcade-rack-groups" role="tablist" aria-label="Cabinet collections">
                <button
                  type="button"
                  role="tab"
                  aria-selected={rackGroup === "games"}
                  className={rackGroup === "games" ? "arcade-rack-tab is-active" : "arcade-rack-tab"}
                  onClick={() => setRackGroup("games")}
                >
                  Arcade Games (8)
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={rackGroup === "cart_games"}
                  className={
                    rackGroup === "cart_games" ? "arcade-rack-tab is-active" : "arcade-rack-tab"
                  }
                  onClick={() => setRackGroup("cart_games")}
                >
                  6502 Carts (5)
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={rackGroup === "cart_art"}
                  className={
                    rackGroup === "cart_art" ? "arcade-rack-tab is-active" : "arcade-rack-tab"
                  }
                  onClick={() => setRackGroup("cart_art")}
                >
                  6502 Art (6)
                </button>
              </div>
              <div className="arcade-game-pills">
                {rackGames.map((gid) => {
                  const info = ARCADE_GAME_CATALOG[gid]!;
                  const isToday = gid === todayGameId;
                  return (
                    <button
                      key={gid}
                      type="button"
                      className={
                        selectedGame === gid ? "arcade-pill is-selected" : "arcade-pill"
                      }
                      onClick={() => {
                        setSelectedGame(gid);
                        setRunBanner("");
                      }}
                    >
                      <span>{info.title}</span>
                      {isToday && <em className="arcade-daily-tag">DAILY</em>}
                      {info.kind === "bonus" && <em className="arcade-bonus-tag">BONUS</em>}
                      {info.kind === "cart_game" && <em className="arcade-cart-tag">6502</em>}
                      {info.kind === "cart_sprite" && <em className="arcade-cart-tag">ART</em>}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Crisp CRT Bezel */}
            <div className="arcade-crt-bezel">
              <canvas
                ref={canvasRef}
                width={ARCADE_W}
                height={ARCADE_H}
                className="arcade-crt-canvas"
                aria-label={`${selectedMeta.title} arcade display`}
              />
            </div>

            {/* Run Actions + Tactile Arcade Controls */}
            <div className="arcade-controls-row">
              <div className="arcade-dpad">
                {usesUpOnlyButton && (
                  <button
                    type="button"
                    className="arcade-key-btn arcade-key-wide"
                    onPointerDown={() => holdBtn(IN_UP, true)}
                    onPointerUp={() => holdBtn(IN_UP, false)}
                    onPointerCancel={() => holdBtn(IN_UP, false)}
                    onPointerLeave={() => holdBtn(IN_UP, false)}
                  >
                    ▲ SQUARE (0) [W/↑]
                  </button>
                )}
                {usesHorizontalDpad && (
                  <>
                    <button
                      type="button"
                      className="arcade-key-btn"
                      onPointerDown={() => holdBtn(IN_LEFT, true)}
                      onPointerUp={() => holdBtn(IN_LEFT, false)}
                      onPointerCancel={() => holdBtn(IN_LEFT, false)}
                      onPointerLeave={() => holdBtn(IN_LEFT, false)}
                    >
                      ◀
                    </button>
                    {usesVerticalDpad && (
                      <>
                        <button
                          type="button"
                          className="arcade-key-btn"
                          onPointerDown={() => holdBtn(IN_UP, true)}
                          onPointerUp={() => holdBtn(IN_UP, false)}
                          onPointerCancel={() => holdBtn(IN_UP, false)}
                          onPointerLeave={() => holdBtn(IN_UP, false)}
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          className="arcade-key-btn"
                          onPointerDown={() => holdBtn(IN_DOWN, true)}
                          onPointerUp={() => holdBtn(IN_DOWN, false)}
                          onPointerCancel={() => holdBtn(IN_DOWN, false)}
                          onPointerLeave={() => holdBtn(IN_DOWN, false)}
                        >
                          ▼
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="arcade-key-btn"
                      onPointerDown={() => holdBtn(IN_RIGHT, true)}
                      onPointerUp={() => holdBtn(IN_RIGHT, false)}
                      onPointerCancel={() => holdBtn(IN_RIGHT, false)}
                      onPointerLeave={() => holdBtn(IN_RIGHT, false)}
                    >
                      ▶
                    </button>
                  </>
                )}
                {!isSpriteCart && (
                  <button
                    type="button"
                    className="arcade-fire-btn"
                    onPointerDown={() => holdBtn(IN_FIRE, true)}
                    onPointerUp={() => holdBtn(IN_FIRE, false)}
                    onPointerCancel={() => holdBtn(IN_FIRE, false)}
                    onPointerLeave={() => holdBtn(IN_FIRE, false)}
                  >
                    {fireButtonLabel}
                  </button>
                )}
              </div>

              <div className="arcade-run-buttons">
                {isSpriteCart ? (
                  <>
                    <button
                      type="button"
                      className="action-btn"
                      onClick={() => {
                        gameRef.current?.attract();
                        setRunBanner(`ATTRACT DRAW-IN · ${selectedMeta.title}`);
                      }}
                    >
                      Replay 6502 Draw-In
                    </button>
                    <button
                      type="button"
                      className="ghost-btn"
                      onClick={startCabinetRun}
                    >
                      Run Instant (Full Sprite)
                    </button>
                  </>
                ) : !runHud.playing ? (
                  <>
                    <button type="button" className="action-btn" onClick={startCabinetRun}>
                      {runHud.over ? "Play Again" : "Play Free"}
                    </button>
                    {selectedGame === todayGameId && (
                      <button
                        type="button"
                        className="ghost-btn"
                        disabled={effectiveDailyLeft <= 0 || seedState.state !== "ok"}
                        onClick={() => void startDailyRun(false)}
                      >
                        Daily Scored ({effectiveDailyLeft}/{DAILY_ATTEMPTS})
                      </button>
                    )}
                  </>
                ) : (
                  <button
                    type="button"
                    className="ghost-btn-sm is-danger"
                    onClick={() => gameRef.current?.endGame()}
                  >
                    End Run (Keep Score)
                  </button>
                )}
                {!isSpriteCart && (
                  <button
                    type="button"
                    className="ghost-btn-sm"
                    disabled={creditBusy}
                    onClick={() => void handleBuyCredit()}
                    title="Optional on-chain 1 Ⓐ play credit sent to this QING via TxGate"
                  >
                    {creditBusy ? "TxGate…" : `Tip 1 Ⓐ Credit${creditCount > 0 ? ` (${creditCount})` : ""}`}
                  </button>
                )}
              </div>
            </div>

            {creditMsg && (
              <div className={`game-banner is-${creditMsg.tone}`}>
                <span>{creditMsg.text}</span>
                {creditMsg.txHash && (
                  <a
                    href={`${EXPLORER_TX}${creditMsg.txHash}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-link mono"
                  >
                    Explorer ↗
                  </a>
                )}
              </div>
            )}

            <div className="arcade-help-foot mono">
              <span>{runBanner || selectedMeta.controls}</span>
              <span>
                {runMeta ? `SCORE ${grouped(runHud.score)} · LIVES ${runHud.lives}` : selectedMeta.blurb}
              </span>
            </div>
          </div>
        )}

        {tab === "daily" && (
          <div className="arcade-daily-pane">
            <div className="daily-hero-card">
              <div className="daily-hero-top">
                <div>
                  <span className="daily-eyebrow mono">
                    UTC {today} · {leftText(Math.floor(Date.now() / 1000))}
                  </span>
                  <h2 className="daily-hero-title">{dailyTitleOf(todayGameId || "void_lanes")}</h2>
                  <p className="daily-seed-line mono">{dailySeedText(seedState)}</p>
                </div>
                <div className="daily-hero-stats mono">
                  <div>
                    ATTEMPTS: <strong>{effectiveDailyLeft}</strong>/{DAILY_ATTEMPTS}
                  </div>
                  <div>
                    STREAK: <strong>{dailyBoard?.me.signed ? dailyBoard.me.streak : localDaily.streak}</strong>
                  </div>
                  <div>
                    LOCAL BEST:{" "}
                    <strong>
                      {localDaily.bestScored !== null ? grouped(localDaily.bestScored) : "—"}
                    </strong>
                  </div>
                </div>
              </div>

              <div className="daily-hero-actions">
                <button
                  type="button"
                  className="action-btn"
                  disabled={!todayPlayable || effectiveDailyLeft <= 0 || seedState.state !== "ok"}
                  onClick={() => void startDailyRun(false)}
                >
                  Start Scored Run ({effectiveDailyLeft} left)
                </button>
                <button
                  type="button"
                  className="ghost-btn"
                  disabled={!todayPlayable}
                  onClick={() => void startDailyRun(true)}
                >
                  Practice Run (Unlimited)
                </button>
                <button
                  type="button"
                  className="ghost-btn-sm"
                  disabled={dailyBoardLoading}
                  onClick={() => void refreshDailyBoard()}
                >
                  {dailyBoardLoading ? "…" : "↻ Refresh Board"}
                </button>
                {isOnline && hasDailyFeature && signedInWallet === "" && (
                  <button type="button" className="ghost-btn-sm" onClick={onRequestSignIn}>
                    Sign In for Server Board
                  </button>
                )}
              </div>

              {!todayPlayable && (
                <p className="daily-note">
                  Today&apos;s rotation ({dailyTitleOf(todayGameId)}) uses a 3D Godot cabinet script;
                  you can still inspect today&apos;s live server leaderboard below or play Void Lanes,
                  Bar Raiser, and Entropy Drift in the Cabinet CRT tab!
                </p>
              )}
            </div>

            {dailyBoardErr !== "" ? (
              <p className="arcade-board-empty mono">Daily board: {dailyBoardErr}</p>
            ) : dailyBoard && dailyBoard.rows.length > 0 ? (
              <ol className="arcade-lb-list">
                {dailyBoard.rows.map((row, idx) => (
                  <li key={row.wallet} className="arcade-lb-row">
                    <span className="arcade-lb-rank mono">#{idx + 1}</span>
                    <span className="arcade-lb-name">
                      {resolveChainName(row.wallet)}
                      <small className="mono"> {shortWallet(row.wallet)}</small>
                    </span>
                    <span className="arcade-lb-score mono">
                      {grouped(row.score)}
                      {row.verified && <em className="arcade-verified-pill">✓ replayed</em>}
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="arcade-board-empty mono">
                {dailyBoardLoading
                  ? "Reading live Daily Challenge leaderboard…"
                  : `No verified runs on daily:${today} yet — be the first #1 today!`}
              </p>
            )}

            {dailyBoard?.yesterday.winner && (
              <div className="daily-yesterday mono">
                Yesterday ({dailyBoard.yesterday.day} · {dailyTitleOf(dailyBoard.yesterday.game)}):{" "}
                <strong>{resolveChainName(dailyBoard.yesterday.winner.wallet)}</strong> ·{" "}
                {grouped(dailyBoard.yesterday.winner.score)}
              </div>
            )}
          </div>
        )}

        {tab === "board" && (
          <div className="arcade-daily-pane">
            <div className="daily-hero-top">
              <div>
                <span className="daily-eyebrow mono">{cabinetBoardId}</span>
                <h2 className="daily-hero-title">
                  {venueTitle} · {selectedMeta.title} High Scores
                </h2>
              </div>
              <button
                type="button"
                className="ghost-btn-sm"
                disabled={cabBoardStatus === "loading"}
                onClick={() => void refreshCabinetBoard()}
              >
                {cabBoardStatus === "loading" ? "…" : "↻ Refresh"}
              </button>
            </div>

            {cabBoardStatus === "error" ? (
              <p className="arcade-board-empty mono">Leaderboard unavailable: {cabBoardErr}</p>
            ) : cabBoardRows.length > 0 ? (
              <ol className="arcade-lb-list">
                {cabBoardRows.map((row, idx) => (
                  <li key={row.wallet} className="arcade-lb-row">
                    <span className="arcade-lb-rank mono">#{idx + 1}</span>
                    <span className="arcade-lb-name">
                      {resolveChainName(row.wallet)}
                      <small className="mono"> {shortWallet(row.wallet)}</small>
                    </span>
                    <span className="arcade-lb-score mono">
                      {grouped(row.score)}
                      {row.verified ? (
                        <em className="arcade-verified-pill">✓</em>
                      ) : (
                        <em className="arcade-unverified-pill">self-reported</em>
                      )}
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="arcade-board-empty mono">
                {cabBoardStatus === "loading"
                  ? "Reading cabinet leaderboard…"
                  : "No scores submitted on this cabinet yet."}
              </p>
            )}
          </div>
        )}
      </div>
    </dialog>
  );
}

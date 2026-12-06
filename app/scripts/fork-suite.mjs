#!/usr/bin/env node
/**
 * Tier 2 — Opt-In Anvil PulseChain Fork Integration Suite (`npm run test:fork`).
 *
 * Strictly excluded from fast offline `npm run test`!
 * Spawns a local Foundry `anvil --fork-url https://rpc.pulsechain.com` process
 * (skipping gracefully with install instructions if `anvil` is absent), funds
 * TWO independent test wallets (`player` + `companion`, 2,000,000 PLS each via
 * `anvil_setBalance`), and verifies real end-to-end broadcasts on forked PulseChain:
 *   1. Full Player Onboarding (`LAUFactory.New → LAU.Username → SEI.Start → CHOA.Play`)
 *   2. Full Companion Onboarding (`vault:companion` independent LAU & YUE)
 *   3. PulseX V2 live quote & swap (`100 PLS → AFFECTION`) + real `CHEON.Su(Illinois)`
 *   4. Concurrent dual-wallet broadcasts (`Promise.all`) verifying zero nonce collision!
 *
 * Writes structured JSON report into gitignored `runs/fork-suite-<ts>.json`.
 *
 * Usage:
 *   npm run test:fork
 *   npm run test:fork -- --fork-url=https://pulsechain-rpc.publicnode.com
 */

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeFunctionData,
  formatUnits,
  http,
  parseAbi,
  toHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, "..");
const ROOT_DIR = path.resolve(APP_DIR, "..");
const RUNS_DIR = path.join(ROOT_DIR, "runs");
const ADDRESSES_PATH = path.join(APP_DIR, "src", "core", "data", "addresses.json");

const ADDRESS_BOOK = JSON.parse(fs.readFileSync(ADDRESSES_PATH, "utf8"));
const CONTRACTS = ADDRESS_BOOK.contracts;
const INFRA = ADDRESS_BOOK.infra;

const ILLINOIS_QING = "0xd127839b83cbf537c29b7d268c135f745a0da2e8";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

// Standard Foundry/Anvil deterministic test keys ONLY (NEVER real funds / mainnet keys!)
const PLAYER_TEST_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const COMPANION_TEST_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";

const DEFAULT_FORK_RPC =
  process.env.FORK_RPC_URL?.trim() || "https://rpc.pulsechain.com";

const ABI = parseAbi([
  "function New(string name, string symbol) returns (address)",
  "function Username(string newUsername)",
  "function Username() view returns (string)",
  "function Start(address LauToken, string name, string symbol) returns (address)",
  "function Play(address UserToken)",
  "function GetUserTokenAddress(address a) view returns (address)",
  "function Yan(address a) view returns (address)",
  "function Su(address Qing) returns (uint256 Charge, uint256 Hypobar, uint256 Epibar)",
  "function Bar(address Qing) view returns (uint256 Hypobar, uint256 Epibar)",
  "function Pi()",
  "function balanceOf(address a) view returns (uint256)",
  "function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)",
  "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)",
]);

function parseForkRpcArg() {
  const flag = process.argv.find((a) => a.startsWith("--fork-url="));
  return flag ? flag.slice("--fork-url=".length).trim() : DEFAULT_FORK_RPC;
}

function findAnvilBinary() {
  const candidates = [
    process.env.ANVIL_BIN?.trim(),
    path.join(os.homedir(), ".foundry", "bin", "anvil"),
    "anvil",
  ].filter(Boolean);

  for (const bin of candidates) {
    const check = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 5_000 });
    if (check.status === 0) {
      return { bin, version: (check.stdout || "").split("\n")[0].trim() };
    }
  }
  return null;
}

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Could not allocate loopback port")));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForRpc(rpcUrl, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }),
      });
      if (res.ok) {
        const j = await res.json();
        if (typeof j.result === "string") return BigInt(j.result);
      }
    } catch {
      /* retry until ready */
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new Error(`Timed out waiting for Anvil fork RPC at ${rpcUrl}`);
}

async function anvilRpc(rpcUrl, method, params = []) {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = await res.json();
  if (j.error) throw new Error(`${method} failed: ${j.error.message}`);
  return j.result;
}

function extractCreatedAddress(receipt, simHex, factoryAddr) {
  if (typeof simHex === "string" && simHex.length >= 66) {
    const word = BigInt(`0x${simHex.slice(2, 66)}`);
    const candidate = `0x${word.toString(16).padStart(40, "0")}`;
    if (candidate.toLowerCase() !== ZERO_ADDRESS) return candidate;
  }
  const facLower = factoryAddr.toLowerCase();
  for (const log of receipt.logs ?? []) {
    if (log.topics?.length >= 3 && log.topics[0].toLowerCase() === TRANSFER_TOPIC) {
      const from = `0x${log.topics[1].slice(26)}`.toLowerCase();
      if (from === ZERO_ADDRESS && log.address.toLowerCase() !== facLower) {
        return log.address;
      }
    }
  }
  return null;
}

async function onboardActor({ label, publicClient, walletClient, account, username, yueName, yueSym }) {
  const steps = [];

  // 1. LAUFactory.New
  const newData = encodeFunctionData({
    abi: ABI,
    functionName: "New",
    args: [`${username} LAU`, yueSym],
  });
  const simNew = await publicClient.call({
    to: CONTRACTS.LAUFactory,
    data: newData,
    account: account.address,
  });
  const txNew = await walletClient.sendTransaction({
    to: CONTRACTS.LAUFactory,
    data: newData,
    account,
  });
  const recNew = await publicClient.waitForTransactionReceipt({ hash: txNew });
  if (recNew.status !== "success") throw new Error(`${label} LAUFactory.New reverted`);
  const lau = extractCreatedAddress(recNew, simNew.data, CONTRACTS.LAUFactory);
  if (!lau) throw new Error(`${label} failed to capture created LAU address`);
  steps.push({ step: "LAUFactory.New", txHash: txNew, lau, gasUsed: recNew.gasUsed.toString() });

  // 2. LAU.Username (<= 12 bytes)
  const userData = encodeFunctionData({
    abi: ABI,
    functionName: "Username",
    args: [username],
  });
  const txUser = await walletClient.sendTransaction({ to: lau, data: userData, account });
  const recUser = await publicClient.waitForTransactionReceipt({ hash: txUser });
  if (recUser.status !== "success") throw new Error(`${label} LAU.Username reverted`);
  steps.push({ step: "LAU.Username", txHash: txUser, username, gasUsed: recUser.gasUsed.toString() });

  // 3. SEI.Start(LAU, name, symbol)
  const startData = encodeFunctionData({
    abi: ABI,
    functionName: "Start",
    args: [lau, yueName, yueSym],
  });
  const txStart = await walletClient.sendTransaction({
    to: CONTRACTS.SEI,
    data: startData,
    account,
  });
  const recStart = await publicClient.waitForTransactionReceipt({ hash: txStart });
  if (recStart.status !== "success") throw new Error(`${label} SEI.Start reverted`);
  steps.push({ step: "SEI.Start", txHash: txStart, gasUsed: recStart.gasUsed.toString() });

  // 4. CHOA.Play(LAU)
  const playData = encodeFunctionData({
    abi: ABI,
    functionName: "Play",
    args: [lau],
  });
  const txPlay = await walletClient.sendTransaction({
    to: CONTRACTS.CHOA,
    data: playData,
    account,
  });
  const recPlay = await publicClient.waitForTransactionReceipt({ hash: txPlay });
  if (recPlay.status !== "success") throw new Error(`${label} CHOA.Play reverted`);
  steps.push({ step: "CHOA.Play", txHash: txPlay, gasUsed: recPlay.gasUsed.toString() });

  // Verify on-chain resolution via CHO & CHAN & LAU.Username
  const [resolvedLau, resolvedYue, resolvedUser] = await Promise.all([
    publicClient.readContract({
      address: CONTRACTS.CHO,
      abi: ABI,
      functionName: "GetUserTokenAddress",
      args: [account.address],
    }),
    publicClient.readContract({
      address: CONTRACTS.CHAN,
      abi: ABI,
      functionName: "Yan",
      args: [account.address],
    }),
    publicClient.readContract({
      address: lau,
      abi: ABI,
      functionName: "Username",
    }),
  ]);

  if (resolvedLau.toLowerCase() !== lau.toLowerCase()) {
    throw new Error(`${label} CHO.GetUserTokenAddress mismatch: ${resolvedLau} !== ${lau}`);
  }
  if (resolvedYue.toLowerCase() === ZERO_ADDRESS) {
    throw new Error(`${label} CHAN.Yan returned ZERO_ADDRESS`);
  }
  if (resolvedUser !== username) {
    throw new Error(`${label} LAU.Username mismatch: "${resolvedUser}" !== "${username}"`);
  }

  return { lau: resolvedLau, yue: resolvedYue, username: resolvedUser, steps };
}

async function main() {
  const anvilInfo = findAnvilBinary();
  if (!anvilInfo) {
    console.log(
      "SKIP: Foundry `anvil` not found on PATH or ~/.foundry/bin/anvil.\n" +
        "Install Foundry (https://book.getfoundry.sh) to run the opt-in PulseChain fork integration suite (`npm run test:fork`).",
    );
    process.exit(0);
  }

  const forkUrl = parseForkRpcArg();
  const port = await pickFreePort();
  const localRpc = `http://127.0.0.1:${port}`;
  console.log(`Starting ${anvilInfo.version} fork of ${forkUrl} on ${localRpc} …`);

  const anvilProc = spawn(
    anvilInfo.bin,
    [
      "--fork-url",
      forkUrl,
      "--hardfork",
      "shanghai",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--chain-id",
      "369",
      "--silent",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  let stderrBuf = "";
  anvilProc.stderr?.on("data", (chunk) => {
    stderrBuf += String(chunk);
  });

  const report = {
    timestamp: new Date().toISOString(),
    anvilVersion: anvilInfo.version,
    forkUrl,
    forkBlock: null,
    scenarios: {},
    passed: false,
  };

  try {
    const forkBlock = await waitForRpc(localRpc, 35_000);
    report.forkBlock = forkBlock.toString();
    console.log(`  ✓ Anvil fork ready at PulseChain block #${forkBlock.toString()}`);

    const pulseFork = defineChain({
      id: 369,
      name: "PulseChain Anvil Fork",
      nativeCurrency: { name: "Pulse", symbol: "PLS", decimals: 18 },
      rpcUrls: { default: { http: [localRpc] } },
    });

    const playerAcc = privateKeyToAccount(PLAYER_TEST_KEY);
    const companionAcc = privateKeyToAccount(COMPANION_TEST_KEY);

    // Fund BOTH test wallets with 2,000,000 PLS each
    const twoMillionPlsHex = toHex(2_000_000n * 10n ** 18n);
    await anvilRpc(localRpc, "anvil_setBalance", [playerAcc.address, twoMillionPlsHex]);
    await anvilRpc(localRpc, "anvil_setBalance", [companionAcc.address, twoMillionPlsHex]);

    const publicClient = createPublicClient({
      chain: pulseFork,
      transport: http(localRpc, { timeout: 30_000 }),
    });
    const playerWalletClient = createWalletClient({
      account: playerAcc,
      chain: pulseFork,
      transport: http(localRpc, { timeout: 30_000 }),
    });
    const companionWalletClient = createWalletClient({
      account: companionAcc,
      chain: pulseFork,
      transport: http(localRpc, { timeout: 30_000 }),
    });

    // Scenario 1: Player Full Onboarding
    process.stdout.write("  [1/4] Player Onboarding (LAUFactory.New → Username → SEI.Start → CHOA.Play) … ");
    const playerOnb = await onboardActor({
      label: "Player",
      publicClient,
      walletClient: playerWalletClient,
      account: playerAcc,
      username: "DysPlayer",
      yueName: "Player YUE",
      yueSym: "PYUE",
    });
    report.scenarios.playerOnboarding = {
      ok: true,
      account: playerAcc.address,
      ...playerOnb,
    };
    console.log(`PASS (LAU ${playerOnb.lau.slice(0, 10)}…, YUE ${playerOnb.yue.slice(0, 10)}…)`);

    // Scenario 2: Companion Full Onboarding (`vault:companion` independent identity)
    process.stdout.write("  [2/4] Companion Onboarding (independent LAU + YUE) … ");
    const compOnb = await onboardActor({
      label: "Companion",
      publicClient,
      walletClient: companionWalletClient,
      account: companionAcc,
      username: "KitsuneAI",
      yueName: "Kitsune YUE",
      yueSym: "KYUE",
    });
    if (compOnb.lau.toLowerCase() === playerOnb.lau.toLowerCase()) {
      throw new Error("Companion LAU collided with Player LAU");
    }
    if (compOnb.yue.toLowerCase() === playerOnb.yue.toLowerCase()) {
      throw new Error("Companion YUE collided with Player YUE");
    }
    report.scenarios.companionOnboarding = {
      ok: true,
      account: companionAcc.address,
      ...compOnb,
    };
    console.log(`PASS (LAU ${compOnb.lau.slice(0, 10)}…, YUE ${compOnb.yue.slice(0, 10)}…)`);

    // Scenario 3: PulseX V2 Live Quote & Swap + CHEON.Su
    process.stdout.write("  [3/4] PulseX V2 Swap (100 PLS → AFFECTION) + CHEON.Su(Illinois) … ");
    const swapInWei = 100n * 10n ** 18n;
    const swapPath = [INFRA.wpls, CONTRACTS.AFFECTION];
    const amountsOut = await publicClient.readContract({
      address: INFRA.pulsexV2Router,
      abi: ABI,
      functionName: "getAmountsOut",
      args: [swapInWei, swapPath],
    });
    const expectedAff = amountsOut[amountsOut.length - 1];
    const minOut = (expectedAff * 95n) / 100n;
    const affBefore = await publicClient.readContract({
      address: CONTRACTS.AFFECTION,
      abi: ABI,
      functionName: "balanceOf",
      args: [companionAcc.address],
    });
    const swapData = encodeFunctionData({
      abi: ABI,
      functionName: "swapExactETHForTokens",
      args: [minOut, swapPath, companionAcc.address, BigInt(Math.floor(Date.now() / 1000) + 1200)],
    });
    const txSwap = await companionWalletClient.sendTransaction({
      to: INFRA.pulsexV2Router,
      data: swapData,
      value: swapInWei,
      account: companionAcc,
    });
    const recSwap = await publicClient.waitForTransactionReceipt({ hash: txSwap });
    if (recSwap.status !== "success") throw new Error("PulseX V2 swap reverted");
    const affAfter = await publicClient.readContract({
      address: CONTRACTS.AFFECTION,
      abi: ABI,
      functionName: "balanceOf",
      args: [companionAcc.address],
    });
    if (affAfter <= affBefore) throw new Error("Companion AFFECTION balance did not increase after swap");

    const suDataIll = encodeFunctionData({
      abi: ABI,
      functionName: "Su",
      args: [ILLINOIS_QING],
    });
    const txSu = await playerWalletClient.sendTransaction({
      to: CONTRACTS.CHEON,
      data: suDataIll,
      account: playerAcc,
    });
    const recSu = await publicClient.waitForTransactionReceipt({ hash: txSu });
    if (recSu.status !== "success") throw new Error("Player CHEON.Su(Illinois) reverted");
    const [hypoAfter, epiAfter] = await publicClient.readContract({
      address: playerOnb.yue,
      abi: ABI,
      functionName: "Bar",
      args: [ILLINOIS_QING],
    });
    if (hypoAfter <= 0n) throw new Error("Player YUE Hypobar did not advance after CHEON.Su");

    report.scenarios.pulsexAndSu = {
      ok: true,
      swapTxHash: txSwap,
      affectionReceived: formatUnits(affAfter - affBefore, 18),
      suTxHash: txSu,
      hypobarAfter: hypoAfter.toString(),
      epibarAfter: epiAfter.toString(),
    };
    console.log(
      `PASS (+${Number(formatUnits(affAfter - affBefore, 18)).toFixed(4)} AFFECTION, Hypobar=${hypoAfter.toString()})`,
    );

    // Scenario 4: Concurrent Dual-Wallet Broadcasts (Zero Nonce Collision!)
    process.stdout.write("  [4/4] Concurrent Player + Companion Broadcasts (Zero Nonce Collision) … ");
    const [playerNonceBefore, compNonceBefore] = await Promise.all([
      publicClient.getTransactionCount({ address: playerAcc.address }),
      publicClient.getTransactionCount({ address: companionAcc.address }),
    ]);

    const piData = encodeFunctionData({ abi: ABI, functionName: "Pi" });

    // Submit concurrently from BOTH wallets simultaneously (zero nonce collision across player + companion!)
    const [txPlayerConcurrent, txCompConcurrent] = await Promise.all([
      playerWalletClient.sendTransaction({
        to: CONTRACTS.CHEON,
        data: suDataIll,
        account: playerAcc,
      }),
      companionWalletClient.sendTransaction({
        to: CONTRACTS.CHEON,
        data: suDataIll,
        account: companionAcc,
      }),
    ]);

    const [recPlayerConc, recCompConc] = await Promise.all([
      publicClient.waitForTransactionReceipt({ hash: txPlayerConcurrent }),
      publicClient.waitForTransactionReceipt({ hash: txCompConcurrent }),
    ]);

    // Also broadcast a second companion tx (AFFECTION.Pi) to confirm clean sequential companion nonce progression
    const txCompPi = await companionWalletClient.sendTransaction({
      to: CONTRACTS.AFFECTION,
      data: piData,
      account: companionAcc,
    });
    const recCompPi = await publicClient.waitForTransactionReceipt({ hash: txCompPi });

    if (recPlayerConc.status !== "success" || recCompConc.status !== "success" || recCompPi.status !== "success") {
      throw new Error("Concurrent dual-wallet transaction reverted");
    }

    const [compHypoAfter] = await publicClient.readContract({
      address: compOnb.yue,
      abi: ABI,
      functionName: "Bar",
      args: [ILLINOIS_QING],
    });
    if (compHypoAfter <= 0n) {
      throw new Error("Companion YUE Hypobar did not advance after CHEON.Su(Illinois)");
    }

    const [playerNonceAfter, compNonceAfter] = await Promise.all([
      publicClient.getTransactionCount({ address: playerAcc.address }),
      publicClient.getTransactionCount({ address: companionAcc.address }),
    ]);

    if (playerNonceAfter !== playerNonceBefore + 1) {
      throw new Error(`Player nonce mismatch: ${playerNonceBefore} -> ${playerNonceAfter}`);
    }
    if (compNonceAfter !== compNonceBefore + 2) {
      throw new Error(`Companion nonce mismatch: ${compNonceBefore} -> ${compNonceAfter}`);
    }

    report.scenarios.concurrentDualWallet = {
      ok: true,
      playerTxHash: txPlayerConcurrent,
      companionSuTxHash: txCompConcurrent,
      companionPiTxHash: txCompPi,
      playerNonce: `${playerNonceBefore} -> ${playerNonceAfter}`,
      companionNonce: `${compNonceBefore} -> ${compNonceAfter}`,
    };
    console.log(
      `PASS (player nonce ${playerNonceBefore}→${playerNonceAfter}, companion nonce ${compNonceBefore}→${compNonceAfter})`,
    );

    report.passed = true;
    fs.mkdirSync(RUNS_DIR, { recursive: true });
    const outPath = path.join(RUNS_DIR, `fork-suite-${Date.now()}.json`);
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.log(`\nALL 4/4 PULSECHAIN FORK SCENARIOS PASSED! Report → ${path.relative(ROOT_DIR, outPath)}`);
  } catch (err) {
    report.error = err instanceof Error ? err.message : String(err);
    if (stderrBuf.trim()) report.anvilStderr = stderrBuf.trim().slice(0, 600);
    console.error(`\nFORK SUITE FAILED: ${report.error}`);
    if (stderrBuf.trim()) console.error(`Anvil stderr: ${stderrBuf.trim().slice(0, 400)}`);
    process.exitCode = 1;
  } finally {
    try {
      anvilProc.kill("SIGTERM");
    } catch {
      /* ignore */
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

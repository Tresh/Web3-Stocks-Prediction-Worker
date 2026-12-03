import { createPublicClient, createWalletClient, encodeAbiParameters, http } from "viem";
import { baseSepolia } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { config, AssetConfig } from "./config";
import { adapterAbi, marketAbi, reportParams } from "./abis";
import { isRegularSession } from "./session";
import { snapshotAt, Snapshot } from "./feeds";
import { log, warn, errorLog } from "./log";

type Hex = `0x${string}`;

const keeper = privateKeyToAccount(config.keeperKey);
const signer = privateKeyToAccount(config.signerKey);
const pub = createPublicClient({ chain: baseSepolia, transport: http(config.baseSepoliaRpc) });
const wallet = createWalletClient({ account: keeper, chain: baseSepolia, transport: http(config.baseSepoliaRpc) });

// Rotation settings (from environment variables)
// BATCHES example: [[1,2],[3,4],[5,6]]  = groups of asset ids that run together
// SCAN_ROUNDS: how many recent rounds to check for open ones
const BATCHES: number[][] = JSON.parse(process.env.BATCHES ?? "[]");
const SCAN_ROUNDS = BigInt(process.env.SCAN_ROUNDS ?? 120);

const REPORT_TYPES = {
  PriceReport: [
    { name: "assetId", type: "uint32" },
    { name: "timestamp", type: "uint64" },
    { name: "observedAt", type: "uint64" },
    { name: "price", type: "uint256" },
  ],
} as const;

type Pending = { roundId: bigint; assetId: number; lockTime: number; endTime: number };
const pending = new Map<string, Pending>();
const nextCreateAt = new Map<string, number>();
let batchIdx = 0; // which group in BATCHES is running
let batchStartedAt = 0;
let batchKeyLogged = "";
const cycleOpened = new Set<string>(); // "assetId:duration" already opened in the running batch
const NO_PRICE_TIMEOUT = 180; // seconds before a batch with no openable rounds moves on

// One queue for every keeper transaction. Each send waits for its receipt before the next starts,
// so two transactions can never use the same nonce.
let txQueue: Promise<unknown> = Promise.resolve();

function sendKeeperTx(build: (nonce: number) => Promise<Hex>): Promise<Hex> {
  const run = txQueue.then(async () => {
    const nonce = await pub.getTransactionCount({ address: keeper.address, blockTag: "pending" });
    const hash = await build(nonce);
    await pub.waitForTransactionReceipt({ hash });
    return hash;
  });
  txQueue = run.catch(() => undefined);
  return run;
}

export const pendingCount = () => pending.size;

/** The asset ids of the batch that is running now. Empty BATCHES means all assets run. */
export function activeAssetIds(): number[] {
  if (BATCHES.length === 0) return config.assets.map((a) => a.id);
  return BATCHES[batchIdx];
}

/** Stops the worker from running with the wrong contracts or missing permissions. */
export async function bootChecks() {
  const onMarket = await pub.readContract({ address: config.market, abi: marketAbi, functionName: "priceAdapter" });
  if (onMarket.toLowerCase() !== config.adapter.toLowerCase()) {
    throw new Error(`Market uses adapter ${onMarket}, expected ${config.adapter}`);
  }
  const adapterSigner = await pub.readContract({ address: config.adapter, abi: adapterAbi, functionName: "signer" });
  if (adapterSigner.toLowerCase() !== signer.address.toLowerCase()) {
    throw new Error(`Adapter trusts ${adapterSigner}, but signer is ${signer.address}`);
  }
  const role = await pub.readContract({ address: config.market, abi: marketAbi, functionName: "KEEPER_ROLE" });
  const hasRole = await pub.readContract({
    address: config.market, abi: marketAbi, functionName: "hasRole", args: [role, keeper.address],
  });
  if (!hasRole) throw new Error("Keeper wallet does not have KEEPER_ROLE on the market");
  log(`boot ok. keeper ${keeper.address}, signer ${signer.address}, dryRun=${config.dryRun}`);
}

/** Rebuilds the list of open rounds from chain state. Safe to run after a restart. */
export async function refreshPending() {
  const next = await pub.readContract({ address: config.market, abi: marketAbi, functionName: "nextRoundId" });
  const from = next > SCAN_ROUNDS ? next - SCAN_ROUNDS : 1n;
  for (let id = from; id < next; id++) {
    const r = await pub.readContract({ address: config.market, abi: marketAbi, functionName: "getRound", args: [id] });
    const key = id.toString();
    if (r.status === 1) {
      pending.set(key, { roundId: id, assetId: Number(r.assetId), lockTime: Number(r.lockTime), endTime: Number(r.endTime) });
    } else {
      pending.delete(key);
    }
  }
}

/**
 * Runs one batch at a time. A batch opens one round per asset and duration,
 * and the next batch starts only after every round in the running batch has settled.
 */
export async function keeperTick(now: number) {
  if (BATCHES.length > 0 && batchStartedAt === 0) batchStartedAt = now;

  if (BATCHES.length > 0) {
    const running = new Set(activeAssetIds());
    const stillRunning = [...pending.values()].some((p) => running.has(p.assetId));
    const emptyTimeout = cycleOpened.size === 0 && now - batchStartedAt > NO_PRICE_TIMEOUT;
    if (!stillRunning && (cycleOpened.size > 0 || emptyTimeout)) {
      batchIdx = (batchIdx + 1) % BATCHES.length;
      cycleOpened.clear();
      batchStartedAt = now;
    }
  }

  const active = new Set(activeAssetIds());
  const batchKey = [...active].sort((x, y) => x - y).join(",");
  if (batchKey !== batchKeyLogged) {
    batchKeyLogged = batchKey;
    log(`active batch: asset ids ${batchKey}`);
  }

  for (const a of config.assets) {
    if (!active.has(a.id)) continue;
    for (const d of config.durations) {
      try {
        await openRound(a, d, now);
      } catch (e) {
        errorLog(`keeper ${a.ticker} ${d}s`, e);
        nextCreateAt.set(`${a.id}:${d}`, now + 10); // try again in 10 seconds
      }
    }
  }
}

async function openRound(a: AssetConfig, d: number, now: number) {
  const key = `${a.id}:${d}`;
  if (cycleOpened.has(key)) return;
  if (now < (nextCreateAt.get(key) ?? 0)) return;

  const lockTime = now + config.betWindow;
  const endTime = lockTime + d;

  if (a.session === "24-5" && !(isRegularSession(lockTime) && isRegularSession(endTime - 1))) {
    nextCreateAt.set(key, now + 60); // market closed, check again in a minute
    return;
  }
  if (!snapshotAt(a.id, now)) {
    warn(`${a.ticker}: no fresh price, not opening a ${d}s round`);
    nextCreateAt.set(key, now + 10);
    return;
  }

  if (config.dryRun) {
    log(`DRY RUN: would open ${a.ticker} ${d}s round, lock ${lockTime}`);
    cycleOpened.add(key);
    return;
  }

  const hash = await sendKeeperTx((nonce) =>
    wallet.writeContract({
      address: config.market, abi: marketAbi, functionName: "createRound",
      args: [a.id, BigInt(lockTime), d], nonce,
    })
  );

  // Transactions are serialized, so the round we just created is the latest one
  const next = await pub.readContract({ address: config.market, abi: marketAbi, functionName: "nextRoundId" });
  const roundId = next - 1n;
  pending.set(roundId.toString(), { roundId, assetId: a.id, lockTime, endTime });
  cycleOpened.add(key);
  log(`opened ${a.ticker} ${d}s round ${roundId}, tx ${hash}`);
}

async function signReport(assetId: number, timestamp: number, snap: Snapshot) {
  const signature = await signer.signTypedData({
    domain: {
      name: "PredictionMarketSignedPrice",
      version: "1",
      chainId: config.chainIdSepolia,
      verifyingContract: config.adapter,
    },
    types: REPORT_TYPES,
    primaryType: "PriceReport",
    message: {
      assetId,
      timestamp: BigInt(timestamp),
      observedAt: BigInt(snap.updatedAt),
      price: snap.price8,
    },
  });
  return { timestamp: BigInt(timestamp), observedAt: BigInt(snap.updatedAt), price: snap.price8, signature };
}

/** Settles rounds that have ended with signed prices, and refunds rounds that cannot be settled. */
export async function settlerTick(now: number) {
  for (const [key, p] of pending) {
    try {
      await settleOne(key, p, now);
    } catch (e) {
      errorLog(`settler round ${key}`, e);
      // Give up on a round only long after its refund window has passed
      if (now > p.endTime + config.refundTimeout + 60) pending.delete(key);
    }
  }
}

async function settleOne(key: string, p: Pending, now: number) {
  if (now < p.endTime + 3) return;

  if (now > p.endTime + config.refundTimeout + 5) {
    if (config.dryRun) {
      log(`DRY RUN: would refund round ${key}`);
    } else {
      const hash = await sendKeeperTx((nonce) =>
        wallet.writeContract({
          address: config.market, abi: marketAbi, functionName: "refundStale",
          args: [p.roundId], nonce,
        })
      );
      log(`refunded stale round ${key}, tx ${hash}`);
    }
    pending.delete(key);
    return;
  }

  const open = snapshotAt(p.assetId, p.lockTime);
  const close = snapshotAt(p.assetId, p.endTime);
  if (!open || !close || open.price8 === 0n) return; // no fresh prices yet, retry next tick

  const diff = open.price8 > close.price8 ? open.price8 - close.price8 : close.price8 - open.price8;
  const moveBps = (diff * 10000n) / open.price8;
  if (moveBps > BigInt(config.maxMoveBps)) {
    warn(`round ${key}: move of ${moveBps} bps is over the cap, leaving it to refund`);
    return;
  }

  const openReport = await signReport(p.assetId, p.lockTime, open);
  const closeReport = await signReport(p.assetId, p.endTime, close);
  const data = encodeAbiParameters(reportParams, [openReport, closeReport]);

  if (config.dryRun) {
    log(`DRY RUN: would settle round ${key} open ${open.price8} close ${close.price8}`);
    pending.delete(key);
    return;
  }

  const hash = await sendKeeperTx((nonce) =>
    wallet.writeContract({
      address: config.market, abi: marketAbi, functionName: "settle",
      args: [p.roundId, data], nonce,
    })
  );
  log(`settled round ${key}, tx ${hash}`);
  pending.delete(key);
}

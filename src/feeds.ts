import { createPublicClient, http } from "viem";
import { base } from "viem/chains";
import { aggregatorAbi } from "./abis";
import { config, AssetConfig } from "./config";
import { warn } from "./log";

export type Snapshot = { updatedAt: number; price8: bigint };

const client = createPublicClient({ chain: base, transport: http(config.baseMainnetRpc) });
const history = new Map<number, Snapshot[]>();
const decimalsCache = new Map<string, number>();
const MAX_HISTORY = 1200; // about 1.5 hours at 5s polling

async function feedDecimals(feed: `0x${string}`): Promise<number> {
  const cached = decimalsCache.get(feed);
  if (cached !== undefined) return cached;
  const d = await client.readContract({ address: feed, abi: aggregatorAbi, functionName: "decimals" });
  decimalsCache.set(feed, d);
  return d;
}

/** Reads the latest feed value and stores it, scaled to 8 decimals (same format the adapter expects). */
export async function pollFeed(a: AssetConfig) {
  const [, answer, , updatedAtRaw] = await client.readContract({
    address: a.feed,
    abi: aggregatorAbi,
    functionName: "latestRoundData",
  });
  const now = Math.floor(Date.now() / 1000);
  const updatedAt = Number(updatedAtRaw);

  if (answer <= 0n) return warn(`${a.ticker}: feed returned ${answer}, ignored`);
  if (updatedAt === 0 || updatedAt > now + 5) return warn(`${a.ticker}: bad updatedAt ${updatedAt}, ignored`);

  const d = await feedDecimals(a.feed);
  const price8 = d >= 8 ? answer / 10n ** BigInt(d - 8) : answer * 10n ** BigInt(8 - d);
  if (price8 === 0n) return;

  const list = history.get(a.id) ?? [];
  if (list.length && list[list.length - 1].updatedAt === updatedAt) return; // same update, skip
  list.push({ updatedAt, price8 });
  if (list.length > MAX_HISTORY) list.shift();
  history.set(a.id, list);
}

/** The latest snapshot at or before `target`, only if it is fresh enough for the adapter. */
export function snapshotAt(assetId: number, target: number): Snapshot | undefined {
  const list = history.get(assetId) ?? [];
  let best: Snapshot | undefined;
  for (const s of list) {
    if (s.updatedAt <= target) best = s;
    else break;
  }
  if (!best || target - best.updatedAt > config.maxStaleness) return undefined;
  return best;
}

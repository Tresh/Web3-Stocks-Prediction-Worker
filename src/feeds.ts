import { createPublicClient, http } from "viem";
import { base } from "viem/chains";
import { config, AssetConfig } from "./config";
import { warn } from "./log";

export type Snapshot = { updatedAt: number; price8: bigint };

// Settings from environment variables (see the list at the bottom of this message)
const USDC = (process.env.USDC_MAINNET_ADDRESS ?? "").toLowerCase();
const TWAP_WINDOW = Number(process.env.TWAP_WINDOW_SECONDS ?? 60);
const MIN_LIQUIDITY = BigInt(process.env.MIN_POOL_LIQUIDITY ?? "0");
const MAX_SPOT_DEV_TICKS = Number(process.env.MAX_SPOT_DEVIATION_TICKS ?? 200);
const MAX_HISTORY = 1200;

const client = createPublicClient({ chain: base, transport: http(config.baseMainnetRpc) });

// Uniswap V3 style pool interface (Aerodrome Slipstream uses this shape)
const poolAbi = [
  { type: "function", name: "token0", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "token1", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "liquidity", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint128" }] },
  {
    type: "function", name: "slot0", stateMutability: "view", inputs: [],
    outputs: [
      { name: "sqrtPriceX96", type: "uint160" },
      { name: "tick", type: "int24" },
      { name: "observationIndex", type: "uint16" },
      { name: "observationCardinality", type: "uint16" },
      { name: "observationCardinalityNext", type: "uint16" },
      { name: "unlocked", type: "bool" },
    ],
  },
  {
    type: "function", name: "observe", stateMutability: "view",
    inputs: [{ name: "secondsAgos", type: "uint32[]" }],
    outputs: [
      { name: "tickCumulatives", type: "int56[]" },
      { name: "secondsPerLiquidityCumulativeX128s", type: "uint160[]" },
    ],
  },
] as const;

const erc20Abi = [
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint8" }] },
] as const;

type PoolInfo = { stockIsToken0: boolean; stockDecimals: number; quoteDecimals: number };

const poolInfo = new Map<string, PoolInfo>();
const history = new Map<number, Snapshot[]>();

/** Reads the pool's two tokens once, finds the stock side and the USDC side. */
async function loadPool(a: AssetConfig): Promise<PoolInfo> {
  const key = a.feed.toLowerCase();
  const cached = poolInfo.get(key);
  if (cached) return cached;

  if (!USDC) throw new Error("USDC_MAINNET_ADDRESS is not set");

  const token0 = await client.readContract({ address: a.feed, abi: poolAbi, functionName: "token0" });
  const token1 = await client.readContract({ address: a.feed, abi: poolAbi, functionName: "token1" });

  let stockIsToken0: boolean;
  if (token1.toLowerCase() === USDC) stockIsToken0 = true;
  else if (token0.toLowerCase() === USDC) stockIsToken0 = false;
  else throw new Error(`${a.ticker}: pool ${a.feed} does not pair the stock with USDC`);

  const stockToken = stockIsToken0 ? token0 : token1;
  const quoteToken = stockIsToken0 ? token1 : token0;

  const stockDecimals = await client.readContract({ address: stockToken, abi: erc20Abi, functionName: "decimals" });
  const quoteDecimals = await client.readContract({ address: quoteToken, abi: erc20Abi, functionName: "decimals" });

  const info = { stockIsToken0, stockDecimals, quoteDecimals };
  poolInfo.set(key, info);
  return info;
}

/** Converts a pool tick into USDC per 1 whole stock token. */
function priceFromTick(tick: number, info: PoolInfo): number {
  const raw = Math.pow(1.0001, tick); // token1 per token0, in base units
  const perStock = info.stockIsToken0 ? raw : 1 / raw;
  return perStock * Math.pow(10, info.stockDecimals - info.quoteDecimals);
}

/**
 * Reads a time-weighted price from the pool and stores it as a snapshot.
 * Skips the price if the pool is too thin or the spot price is far from the average.
 */
export async function pollFeed(a: AssetConfig) {
  const info = await loadPool(a);
  const now = Math.floor(Date.now() / 1000);

  const liquidity = await client.readContract({ address: a.feed, abi: poolAbi, functionName: "liquidity" });
  if (liquidity < MIN_LIQUIDITY) return warn(`${a.ticker}: pool liquidity below minimum, skipped`);

  const slot = await client.readContract({ address: a.feed, abi: poolAbi, functionName: "slot0" });
  const obs = await client.readContract({
    address: a.feed, abi: poolAbi, functionName: "observe", args: [[TWAP_WINDOW, 0]],
  });

  const cums = obs[0];
  const avgTick = Math.floor(Number(cums[1] - cums[0]) / TWAP_WINDOW);

  if (Math.abs(Number(slot.tick) - avgTick) > MAX_SPOT_DEV_TICKS) {
    return warn(`${a.ticker}: spot price far from average, skipped`);
  }

  const human = priceFromTick(avgTick, info);
  if (!isFinite(human) || human <= 0) return warn(`${a.ticker}: invalid price, skipped`);

  const price8 = BigInt(Math.round(human * 1e8)); // 8 decimals, same format as before
  if (price8 === 0n) return;

  const list = history.get(a.id) ?? [];
  list.push({ updatedAt: now, price8 });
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

/*
ENV VARIABLES TO ADD OR CHANGE ON RENDER
- USDC_MAINNET_ADDRESS: Base mainnet USDC. Verify it on Circle's developer docs before you paste it.
- TWAP_WINDOW_SECONDS=60
- MIN_POOL_LIQUIDITY: set a real minimum after you check the pool's liquidity. 0 disables the check.
- MAX_SPOT_DEVIATION_TICKS=200
- ASSETS_JSON, with the pool address in "feed" and session 24-7, for example:
  [{"id":1,"ticker":"STOCK","feed":"0xPOOL_ADDRESS","session":"24-7"}]
- MAX_STALENESS_SECONDS=60 must still match the adapter.
*/

import "dotenv/config";

export type AssetConfig = {
  id: number;
  ticker: string;
  feed: `0x${string}`;
  session: "24-5" | "24-7";
};

function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env var ${name}`);
  return v;
}

const keeperKey = req("KEEPER_PRIVATE_KEY") as `0x${string}`;
const signerKey = req("SIGNER_PRIVATE_KEY") as `0x${string}`;
if (keeperKey === signerKey) throw new Error("Keeper and signer must be different wallets");

export const config = {
  dryRun: process.env.DRY_RUN === "true",
  port: Number(process.env.PORT ?? 3000),
  pollMs: Number(process.env.POLL_MS ?? 5000),
  tickMs: Number(process.env.TICK_MS ?? 5000),
  baseMainnetRpc: req("BASE_MAINNET_RPC_URL"),
  baseSepoliaRpc: req("BASE_SEPOLIA_RPC_URL"),
  market: req("MARKET_ADDRESS") as `0x${string}`,
  adapter: req("ADAPTER_ADDRESS") as `0x${string}`,
  keeperKey,
  signerKey,
  assets: JSON.parse(req("ASSETS_JSON")) as AssetConfig[],
  durations: (process.env.DURATIONS ?? "30,60").split(",").map(Number),
  betWindow: Number(process.env.BET_WINDOW_SECONDS ?? 20),
  maxStaleness: Number(process.env.MAX_STALENESS_SECONDS ?? 60),
  maxMoveBps: Number(process.env.MAX_MOVE_BPS ?? 1500),
  refundTimeout: Number(process.env.REFUND_TIMEOUT_SECONDS ?? 300),
  holidays: (process.env.HOLIDAYS ?? "").split(",").filter(Boolean),
  chainIdSepolia: 84532,
};

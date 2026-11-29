export const aggregatorAbi = [
  {
    type: "function", name: "latestRoundData", stateMutability: "view", inputs: [],
    outputs: [
      { name: "roundId", type: "uint80" },
      { name: "answer", type: "int256" },
      { name: "startedAt", type: "uint256" },
      { name: "updatedAt", type: "uint256" },
      { name: "answeredInRound", type: "uint80" },
    ],
  },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint8" }] },
] as const;

const roundTuple = {
  name: "", type: "tuple",
  components: [
    { name: "assetId", type: "uint32" },
    { name: "duration", type: "uint32" },
    { name: "lockTime", type: "uint64" },
    { name: "endTime", type: "uint64" },
    { name: "feeBps", type: "uint16" },
    { name: "status", type: "uint8" },
    { name: "outcome", type: "uint8" },
    { name: "upPool", type: "uint128" },
    { name: "downPool", type: "uint128" },
    { name: "distributable", type: "uint128" },
    { name: "unpaid", type: "uint128" },
    { name: "claimedStake", type: "uint128" },
    { name: "openPrice", type: "uint256" },
    { name: "closePrice", type: "uint256" },
  ],
} as const;

export const marketAbi = [
  { type: "function", name: "nextRoundId", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint256" }] },
  { type: "function", name: "getRound", stateMutability: "view", inputs: [{ name: "roundId", type: "uint256" }], outputs: [roundTuple] },
  {
    type: "function", name: "createRound", stateMutability: "nonpayable",
    inputs: [{ name: "assetId", type: "uint32" }, { name: "lockTime", type: "uint64" }, { name: "duration", type: "uint32" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function", name: "settle", stateMutability: "nonpayable",
    inputs: [{ name: "roundId", type: "uint256" }, { name: "data", type: "bytes" }], outputs: [],
  },
  { type: "function", name: "refundStale", stateMutability: "nonpayable", inputs: [{ name: "roundId", type: "uint256" }], outputs: [] },
  { type: "function", name: "priceAdapter", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "KEEPER_ROLE", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "bytes32" }] },
  {
    type: "function", name: "hasRole", stateMutability: "view",
    inputs: [{ name: "role", type: "bytes32" }, { name: "account", type: "address" }], outputs: [{ name: "", type: "bool" }],
  },
] as const;

export const adapterAbi = [
  { type: "function", name: "signer", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
] as const;

const reportTuple = [
  { name: "timestamp", type: "uint64" },
  { name: "observedAt", type: "uint64" },
  { name: "price", type: "uint256" },
  { name: "signature", type: "bytes" },
] as const;

export const reportParams = [
  { name: "open", type: "tuple", components: reportTuple },
  { name: "close", type: "tuple", components: reportTuple },
] as const;

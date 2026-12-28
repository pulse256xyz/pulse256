export interface Env {
  DB: D1Database;
  CHAIN_ID: string;
  BASE_RPC_PRIMARY_URL?: string;
  BASE_RPC_URL: string;
  PULSE_TOKEN_ADDRESS: string;
  FEE_CONVERTER_ADDRESS: string;
  START_BLOCK?: string;
  GENESIS_TARGET_TS?: string;
  ALLOWED_ORIGINS: string;
}

export interface TelemetryResponse {
  source: "d1" | "rpc" | "fallback";
  capturedAt: number;
  chainId: number;
  pulseTokenAddress: string;
  feeConverterAddress: string;
  genesis: {
    start: number;
    end: number;
    maxEnd: number;
    targetHitAt: number;
    finalized: boolean;
    failed: boolean;
    totalParticipants: number;
    totalEth: string;
    targetEth: string;
    minDeposit: string;
    maxDeposit: string;
    fillBps: number;
    lpPool: string;
    lpFee: number;
    burnedLpTokenId: string;
  };
  supply: {
    maxSupply: string;
    circulating: string;
    percentMined: number;
    permanentlyBurned: string;
    effectiveCap: string;
    remainingReserve: string;
    minerSupply: string;
    liquidTraderSupply: string;
    minerHoldRatioPct: number;
  };
  inflation: {
    dailyGrossEmission: string;
    dailyBurned: string;
    netAnnualizedInflationPct: number;
    isNetDeflationary: boolean;
    stockToFlow: number;
    nextDecayEpoch: number;
    secondsUntilNextEpoch: number;
  };
  yield: {
    emissionApyPct: number;
    realFeeApyPct: number;
    liveExitTaxBps: number;
    liveExitTaxPct: number;
    pendingNextEpochFeePool: string;
    lastFinalizedFeeReward: string;
  };
  network: {
    currentEpoch: number;
    totalMiners: number;
    activeNodes24h: number;
    dormantMiners: number;
    averageStreakDays: number;
    averageStreakMultiplier: number;
    netMinerInflow24h: string;
    minMinerHold: string;
  };
  converter: {
    pulseBalance: string;
    totalPulseConverted: string;
    totalEthSent: string;
    readyToFlush: boolean;
    nextFlushChunk: string;
  };
}

export interface SupplyResponse {
  circulating_supply: string;
  total_supply: string;
  max_supply: string;
  burned_supply: string;
  hard_cap: string;
  excluded: {
    contract_fee_escrow: string;
    fee_converter: string;
    treasury: string;
    dead_address: string;
  };
  addresses: {
    token: string;
    fee_converter: string;
    treasury: string;
    dead_address: string;
  };
  decimals: number;
  chain_id: number;
  captured_at: number;
}

export interface EpochHistoryPoint {
  epoch: number;
  recordedAt: number;
  circulatingSupply: string;
  minerSupply: string;
  liquidSupply: string;
  totalBurned: string;
  dailyEmission: string;
  dailyBurned: string;
  feeReward: string;
  activeNodes: number;
  dormantNodes: number;
  avgStreakBps: number;
  exitTaxBps: number;
  netMinerInflow: string;
}

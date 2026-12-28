import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  type Hex,
  parseAbiItem,
  toHex,
} from "viem";
import worker from "../index";
import {
  collectClosedEpochsInRange,
  computeSupplySnapshot,
  FEE_CONVERTER_ABI,
  INDEXED_FROM_EPOCH_KEY,
  PULSE_TOKEN_ABI,
  resolveRpcUrls,
  runIndexerTick,
} from "../indexer";
import type { Env } from "../types";

/**
 * Lightweight bun:sqlite-backed D1Database adapter for deterministic unit & integration testing.
 */
function createTestD1(sqlLog?: string[]): D1Database {
  const sqlite = new Database(":memory:");
  const migrationSql = readFileSync(
    join(import.meta.dir, "../../migrations/0001_init.sql"),
    "utf8",
  );
  sqlite.exec(migrationSql);

  const wrapPrepared = (sql: string, bound: unknown[] = []): D1PreparedStatement =>
    ({
      bind(...values: unknown[]) {
        return wrapPrepared(sql, values);
      },
      async first<T = unknown>() {
        sqlLog?.push(sql.trim());
        const row = sqlite.query(sql).get(...(bound as never[]));
        return (row ?? null) as T | null;
      },
      async all<T = unknown>() {
        sqlLog?.push(sql.trim());
        const results = sqlite.query(sql).all(...(bound as never[])) as T[];
        return { success: true, results, meta: { changes: 0 } } as unknown as D1Result<T>;
      },
      async run() {
        sqlLog?.push(sql.trim());
        const info = sqlite.query(sql).run(...(bound as never[]));
        return {
          success: true,
          results: [],
          meta: { changes: info.changes },
        } as unknown as D1Result;
      },
    }) as unknown as D1PreparedStatement;

  return {
    prepare(sql: string) {
      return wrapPrepared(sql);
    },
    async batch(stmts: D1PreparedStatement[]) {
      const results: D1Result[] = [];
      for (const s of stmts) {
        results.push(await s.run());
      }
      return results;
    },
  } as unknown as D1Database;
}

describe("Worker read-only telemetry & D1 indexer API", () => {
  const userAddr = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
  const tokenAddr = "0x1111111111111111111111111111111111111111";

  let env: Env;

  beforeEach(() => {
    env = {
      DB: createTestD1(),
      CHAIN_ID: "8453",
      BASE_RPC_URL: "http://127.0.0.1:8545",
      PULSE_TOKEN_ADDRESS: tokenAddr,
      FEE_CONVERTER_ADDRESS: "0x2222222222222222222222222222222222222222",
      ALLOWED_ORIGINS: "https://pulse256.xyz,http://localhost:5173",
    };
  });

  test("GET /api/health reports read-only indexer mode with zero signing keys", async () => {
    const res = await worker.fetch(new Request("https://pulse256.xyz/api/health"), env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.mode).toBe("read-only-indexer");
    expect(body.signerAddress).toBeUndefined();
  });

  test("Removed attestation and passkey endpoints return 404, malformed paths return 400", async () => {
    const removedAttest = await worker.fetch(
      new Request("https://pulse256.xyz/api/pulse/attest", { method: "POST" }),
      env,
    );
    expect(removedAttest.status).toBe(404);

    const removedPasskey = await worker.fetch(
      new Request("https://pulse256.xyz/api/passkey/register/options", { method: "POST" }),
      env,
    );
    expect(removedPasskey.status).toBe(404);

    const badPathRes = await worker.fetch(
      new Request("https://pulse256.xyz/api/miner/%E0%A4%A", {
        headers: { Origin: "https://pulse256.xyz" },
      }),
      env,
    );
    expect(badPathRes.status).toBe(400);
    expect(badPathRes.headers.get("Access-Control-Allow-Origin")).toBe("https://pulse256.xyz");
  });

  test("Unclaimed lookup works when lastPulseEpoch === nowEpoch, reconciles >120 claimed D1 rows, seals epoch_history, caches telemetry in D1, and prunes old snapshots", async () => {
    let currentEpochVal = 20790n;
    const PREV_EPOCH = 20789n;
    let rpcCalls = 0;

    const mockRpc = Bun.serve({
      port: 0,
      async fetch(req) {
        rpcCalls++;
        const payload = (await req.json()) as
          | { id: number; method: string; params: unknown[] }
          | Array<{ id: number; method: string; params: unknown[] }>;
        const handleOne = (item: { id: number; method: string; params: unknown[] }) => {
          if (item.method === "eth_blockNumber") {
            return { jsonrpc: "2.0", id: item.id, result: toHex(500n) };
          }
          if (item.method === "eth_getLogs") {
            return { jsonrpc: "2.0", id: item.id, result: [] };
          }
          if (item.method === "eth_call") {
            const callObj = item.params[0] as { to: string; data: Hex };
            const isConverter =
              callObj.to.toLowerCase() === env.FEE_CONVERTER_ADDRESS.toLowerCase();
            if (isConverter) {
              const dec = decodeFunctionData({ abi: FEE_CONVERTER_ABI, data: callObj.data });
              if (dec.functionName === "totalPulseConverted") {
                return {
                  jsonrpc: "2.0",
                  id: item.id,
                  result: encodeFunctionResult({
                    abi: FEE_CONVERTER_ABI,
                    functionName: "totalPulseConverted",
                    result: 0n,
                  }),
                };
              }
              if (dec.functionName === "totalEthSent") {
                return {
                  jsonrpc: "2.0",
                  id: item.id,
                  result: encodeFunctionResult({
                    abi: FEE_CONVERTER_ABI,
                    functionName: "totalEthSent",
                    result: 0n,
                  }),
                };
              }
              if (dec.functionName === "previewFlush") {
                return {
                  jsonrpc: "2.0",
                  id: item.id,
                  result: encodeFunctionResult({
                    abi: FEE_CONVERTER_ABI,
                    functionName: "previewFlush",
                    result: [0n, 0n, 0, false],
                  }),
                };
              }
            }

            const dec = decodeFunctionData({ abi: PULSE_TOKEN_ABI, data: callObj.data });
            const fn = dec.functionName;
            const res = (() => {
              if (fn === "balanceOf") return 500n * 10n ** 18n;
              if (fn === "isMiner") return true;
              if (fn === "minerIdOf") return 1n;
              if (fn === "miningStartEpoch") return 20760n;
              if (fn === "currentEpoch") return currentEpochVal;
              if (fn === "lastFinalizedEpoch") return PREV_EPOCH;
              if (fn === "genesisEntries") {
                return [
                  "0x0000000000000000000000000000000000000000000000000000000000000001" as Hex,
                  50_000_000_000_000_000n,
                  true,
                  false,
                ] as const;
              }
              if (fn === "previewGenesisAllocation") return 500n * 10n ** 18n;
              if (fn === "getReferralStats") {
                return [
                  "0x0000000000000000000000000000000000000000" as Hex,
                  3,
                  7,
                  45n * 10n ** 18n,
                  12n * 10n ** 18n,
                ] as const;
              }
              if (fn === "miners") {
                return [
                  userAddr,
                  "0x0000000000000000000000000000000000000000000000000000000000000001" as Hex,
                  currentEpochVal,
                  5,
                  0n,
                  0n,
                ] as const;
              }
              if (fn === "userEpochWeight") return 600n * 10n ** 18n;
              if (fn === "carryoverFeePool") return 100n * 10n ** 18n;
              if (fn === "previewEpochReward") {
                const ep = dec.args[1] as bigint;
                if (ep >= 20785n && ep <= 20789n) {
                  return [10n * 10n ** 18n, 2n * 10n ** 18n] as const;
                }
                return [0n, 0n] as const;
              }
              if (fn === "epochs") {
                const ep = dec.args[0] as bigint;
                if (ep === PREV_EPOCH) {
                  return [
                    true,
                    42n,
                    84n,
                    10_000n * 10n ** 18n,
                    39_000n * 10n ** 18n,
                    500n * 10n ** 18n,
                    1n * 10n ** 18n,
                    38_958n * 10n ** 18n,
                    1_200n * 10n ** 18n,
                    800n * 10n ** 18n,
                  ] as const;
                }
                return [false, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n] as const;
              }
              if (fn === "getGlobalTelemetry") {
                return {
                  circulatingSupply: 250_000n * 10n ** 18n,
                  totalBurned: 1_200n * 10n ** 18n,
                  effectiveCap: 20_998_800n * 10n ** 18n,
                  remainingReserve: 20_750_000n * 10n ** 18n,
                  totalMinerSupply: 180_000n * 10n ** 18n,
                  totalMinerCount: 50n,
                  currentEpoch: currentEpochVal,
                  activeMinersToday: 12n,
                  dormantMinersToday: 38n,
                  averageStreakBps: 11_000n,
                  currentExitFeeBps: 800n,
                  minMinerHold: 100n * 10n ** 18n,
                  lastFinalizedEmission: 39_000n * 10n ** 18n,
                  lastFinalizedFeeReward: 500n * 10n ** 18n,
                  burnedToday: 100n * 10n ** 18n,
                  netMinerInflowToday: 400n * 10n ** 18n,
                  pendingNextEpochFeePool: 250n * 10n ** 18n,
                };
              }
              if (fn === "genesisStart") return 1_796_000_000n;
              if (fn === "genesisEnd") return 1_796_086_400n;
              if (fn === "genesisMaxEnd") return 1_796_604_800n;
              if (fn === "genesisTargetHitAt") return 1_796_021_600n;
              if (fn === "genesisFinalized") return true;
              if (fn === "genesisFailed") return false;
              if (fn === "totalGenesisParticipants") return 200n;
              if (fn === "totalGenesisEth") return 4_000_000_000_000_000_000n;
              if (fn === "genesisFillBps") return 20_000n;
              if (fn === "GENESIS_TARGET_ETH") return 2_000_000_000_000_000_000n;
              if (fn === "MIN_GENESIS_DEPOSIT") return 10_000_000_000_000_000n;
              if (fn === "MAX_GENESIS_DEPOSIT") return 100_000_000_000_000_000n;
              if (fn === "lpPool") return "0x3333333333333333333333333333333333333333" as Hex;
              if (fn === "lpFee") return 3000;
              if (fn === "burnedLpTokenId") return 42n;
              throw new Error(`Unhandled fn ${fn}`);
            })();

            return {
              jsonrpc: "2.0",
              id: item.id,
              result: encodeFunctionResult({
                abi: PULSE_TOKEN_ABI,
                functionName: fn as never,
                result: res as never,
              }),
            };
          }
          return { jsonrpc: "2.0", id: item.id, result: "0x0" };
        };

        const out = Array.isArray(payload) ? payload.map(handleOne) : handleOne(payload);
        return new Response(JSON.stringify(out), {
          headers: { "Content-Type": "application/json" },
        });
      },
    });

    try {
      env.BASE_RPC_URL = `http://127.0.0.1:${mockRpc.port}`;

      // Even with EMPTY D1 and lastPulseEpoch === CURRENT_EPOCH, closed unclaimed epochs 20785..20789 are found
      const statusEmptyD1 = await worker.fetch(
        new Request(`https://pulse256.xyz/api/miner/${userAddr}`),
        env,
      );
      expect(statusEmptyD1.status).toBe(200);
      const bodyEmpty = (await statusEmptyD1.json()) as {
        onChain: { unclaimedEpochs: Array<{ epoch: number }> };
      };
      expect(bodyEmpty.onChain.unclaimedEpochs.map((e) => e.epoch)).toEqual([
        20785, 20786, 20787, 20788, 20789,
      ]);

      // Seed 130 miner_epochs rows (20660..20789) with claimed = 0; 20660..20784 already claimed on-chain
      const seedStmts: D1PreparedStatement[] = [];
      for (let ep = 20660; ep <= 20789; ep++) {
        seedStmts.push(
          env.DB.prepare(
            `INSERT INTO miner_epochs (miner_id, epoch, miner_address, weight, streak, claimed)
             VALUES (1, ?, ?, '500000000000000000000', 1, 0)`,
          ).bind(ep, userAddr.toLowerCase()),
        );
      }
      await env.DB.batch(seedStmts);

      const status130 = await worker.fetch(
        new Request(`https://pulse256.xyz/api/miner/${userAddr}`),
        env,
      );
      expect(status130.status).toBe(200);
      const body130 = (await status130.json()) as {
        onChain: { unclaimedEpochs: Array<{ epoch: number }> };
      };
      expect(body130.onChain.unclaimedEpochs.map((e) => e.epoch)).toEqual([
        20785, 20786, 20787, 20788, 20789,
      ]);

      const stillOpen = await env.DB.prepare(
        "SELECT COUNT(*) AS cnt FROM miner_epochs WHERE miner_id = 1 AND claimed = 0",
      ).first<{ cnt: number }>();
      expect(stillOpen?.cnt).toBe(5);

      // Insert stale (>25h old) snapshot + stale unsealed epoch_history row for 20789, then run cron tick
      await env.DB.prepare(
        `INSERT INTO telemetry_snapshots (
          captured_at, block_number, epoch, circulating_supply, total_burned, effective_cap,
          remaining_reserve, miner_supply, miner_count, active_nodes, dormant_nodes,
          avg_streak_bps, exit_tax_bps, min_miner_hold, daily_emission, daily_fee_reward,
          burned_today, net_miner_inflow_today, pending_next_fee_pool
        ) VALUES (?, 1, 20788, '0','0','0','0','0', 0, 0, 0, 0, 800, '0','0','0','0','0','0')`,
      )
        .bind(Date.now() - 25 * 60 * 60 * 1000)
        .run();

      await env.DB.prepare(
        `INSERT INTO epoch_history (
          epoch, recorded_at, circulating_supply, miner_supply, liquid_supply, total_burned,
          daily_emission, daily_burned, fee_reward, active_nodes, dormant_nodes,
          avg_streak_bps, exit_tax_bps, net_miner_inflow
        ) VALUES (20789, 1000, '240000000000000000000000', '170000000000000000000000', '70000000000000000000000', '1000000000000000000000', '1', '1', '1', 1, 0, 10000, 800, '0')`,
      ).run();

      await runIndexerTick(env);

      const snapCount = await env.DB.prepare(
        "SELECT COUNT(*) AS cnt FROM telemetry_snapshots",
      ).first<{ cnt: number }>();
      expect(snapCount?.cnt).toBe(1);

      const sealedRow = await env.DB.prepare(
        "SELECT daily_emission, fee_reward, daily_burned, active_nodes FROM epoch_history WHERE epoch = 20789",
      ).first<{
        daily_emission: string;
        fee_reward: string;
        daily_burned: string;
        active_nodes: number;
      }>();
      expect(sealedRow?.daily_emission).toBe((39_000n * 10n ** 18n).toString());
      expect(sealedRow?.fee_reward).toBe((500n * 10n ** 18n).toString());
      expect(sealedRow?.daily_burned).toBe((1_200n * 10n ** 18n).toString());
      expect(sealedRow?.active_nodes).toBe(42);

      // GET /api/telemetry serves fresh D1 snapshot (source: "d1") with ZERO live RPC calls
      const rpcCallsBefore = rpcCalls;
      const telRes = await worker.fetch(new Request("https://pulse256.xyz/api/telemetry"), env);
      expect(telRes.status).toBe(200);
      const telBody = (await telRes.json()) as {
        source: string;
        genesis: { lpFee: number };
        network: { currentEpoch: number };
      };
      expect(telBody.source).toBe("d1");
      expect(telBody.genesis.lpFee).toBe(3000);
      expect(telBody.network.currentEpoch).toBe(20790);
      expect(rpcCalls).toBe(rpcCallsBefore);

      // Roll UTC day to 20791 where closed day 20790 had 0 active miners (Zero-Active Guard)
      currentEpochVal = 20791n;
      await runIndexerTick(env);
      const zeroActiveRow = await env.DB.prepare(
        "SELECT daily_emission, fee_reward, active_nodes FROM epoch_history WHERE epoch = 20790",
      ).first<{ daily_emission: string; fee_reward: string; active_nodes: number }>();
      expect(zeroActiveRow?.daily_emission).toBe("0");
      expect(zeroActiveRow?.fee_reward).toBe("0");
      expect(zeroActiveRow?.active_nodes).toBe(0);
    } finally {
      mockRpc.stop(true);
    }
  });

  test("GET /api/telemetry/history returns chronological epoch history from D1", async () => {
    await env.DB.prepare(
      `INSERT INTO epoch_history (
        epoch, recorded_at, circulating_supply, miner_supply, liquid_supply, total_burned,
        daily_emission, daily_burned, fee_reward, active_nodes, dormant_nodes,
        avg_streak_bps, exit_tax_bps, net_miner_inflow
      ) VALUES
        (20788, 1796000000000, '200000000000000000000000', '100000000000000000000000', '100000000000000000000000', '1000000000000000000000', '39499000000000000000000', '1000000000000000000000', '1000000000000000000000', 200, 10, 10500, 800, '5000000000000000000000'),
        (20789, 1796086400000, '238000000000000000000000', '145000000000000000000000', '93000000000000000000000', '4500000000000000000000', '39424000000000000000000', '4400000000000000000000', '4400000000000000000000', 245, 5, 11000, 1100, '45000000000000000000000')`,
    ).run();

    const res = await worker.fetch(
      new Request("https://pulse256.xyz/api/telemetry/history?days=30"),
      env,
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as { history: Array<{ epoch: number; activeNodes: number }> };
    expect(data.history.length).toBe(2);
    expect(data.history[0]?.epoch).toBe(20788);
    expect(data.history[1]?.epoch).toBe(20789);
    expect(data.history[1]?.activeNodes).toBe(245);
  });

  test("Audit #4 regression: JSON-RPC batching keeps HTTP subrequests <= 6 for 130-epoch miner lookup and 60-epoch RewardsCompounded cron tick", async () => {
    const compoundedEvent = parseAbiItem(
      "event RewardsCompounded(address indexed miner, uint64 indexed minerId, uint256 emissionReward, uint256 feeReward)",
    );
    const compoundedTopics = encodeEventTopics({
      abi: [compoundedEvent],
      eventName: "RewardsCompounded",
      args: { miner: userAddr, minerId: 2n },
    });
    const compoundedData = encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint256" }],
      [50n * 10n ** 18n, 5n * 10n ** 18n],
    );
    const compoundedTopic0 = compoundedTopics[0]?.toLowerCase();

    let httpFetchCount = 0;
    const mockRpc = Bun.serve({
      port: 0,
      async fetch(req) {
        httpFetchCount++;
        const payload = (await req.json()) as
          | { id: number; method: string; params: unknown[] }
          | Array<{ id: number; method: string; params: unknown[] }>;
        const handleOne = (item: { id: number; method: string; params: unknown[] }) => {
          if (item.method === "eth_blockNumber") {
            return { jsonrpc: "2.0", id: item.id, result: toHex(500n) };
          }
          if (item.method === "eth_getLogs") {
            const filter = item.params[0] as { topics?: string[] };
            if (filter?.topics?.[0]?.toLowerCase() === compoundedTopic0) {
              return {
                jsonrpc: "2.0",
                id: item.id,
                result: [
                  {
                    address: tokenAddr,
                    topics: compoundedTopics,
                    data: compoundedData,
                    blockNumber: toHex(499n),
                    transactionHash:
                      "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    transactionIndex: "0x0",
                    blockHash: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                    logIndex: "0x0",
                    removed: false,
                  },
                ],
              };
            }
            return { jsonrpc: "2.0", id: item.id, result: [] };
          }
          if (item.method === "eth_call") {
            const callObj = item.params[0] as { to: string; data: Hex };
            if (callObj.to.toLowerCase() === env.FEE_CONVERTER_ADDRESS.toLowerCase()) {
              const dec = decodeFunctionData({ abi: FEE_CONVERTER_ABI, data: callObj.data });
              const result =
                dec.functionName === "previewFlush" ? ([0n, 0n, 0, false] as const) : 0n;
              return {
                jsonrpc: "2.0",
                id: item.id,
                result: encodeFunctionResult({
                  abi: FEE_CONVERTER_ABI,
                  functionName: dec.functionName as never,
                  result: result as never,
                }),
              };
            }
            const dec = decodeFunctionData({ abi: PULSE_TOKEN_ABI, data: callObj.data });
            const fn = dec.functionName;
            const res = (() => {
              if (fn === "balanceOf") return 500n * 10n ** 18n;
              if (fn === "isMiner") return true;
              if (fn === "minerIdOf") return 1n;
              if (fn === "miningStartEpoch") return 20660n;
              if (fn === "currentEpoch") return 20790n;
              if (fn === "lastFinalizedEpoch") return 20789n;
              if (fn === "genesisEntries") {
                return [
                  "0x0000000000000000000000000000000000000000000000000000000000000001" as Hex,
                  50_000_000_000_000_000n,
                  true,
                  false,
                ] as const;
              }
              if (fn === "previewGenesisAllocation") return 500n * 10n ** 18n;
              if (fn === "getReferralStats") {
                return [
                  "0x0000000000000000000000000000000000000000" as Hex,
                  3,
                  7,
                  45n * 10n ** 18n,
                  12n * 10n ** 18n,
                ] as const;
              }
              if (fn === "miners") {
                return [
                  userAddr,
                  "0x0000000000000000000000000000000000000000000000000000000000000001" as Hex,
                  20790n,
                  10,
                  0n,
                  0n,
                ] as const;
              }
              if (fn === "userEpochWeight") {
                // Miner #2 already compounded all 60 past epochs -> on-chain weight is 0n
                const mId = dec.args[0] as bigint;
                return mId === 2n ? 0n : 600n * 10n ** 18n;
              }
              if (fn === "previewEpochReward") {
                const ep = dec.args[1] as bigint;
                return ep >= 20785n
                  ? ([10n * 10n ** 18n, 1n * 10n ** 18n] as const)
                  : ([0n, 0n] as const);
              }
              if (fn === "epochs")
                return [true, 10n, 20n, 1000n, 100n, 10n, 1n, 90n, 5n, 20n] as const;
              if (fn === "carryoverFeePool") return 100n * 10n ** 18n;
              if (fn === "getGlobalTelemetry") {
                return {
                  circulatingSupply: 250_000n * 10n ** 18n,
                  totalBurned: 1_200n * 10n ** 18n,
                  effectiveCap: 20_998_800n * 10n ** 18n,
                  remainingReserve: 20_750_000n * 10n ** 18n,
                  totalMinerSupply: 180_000n * 10n ** 18n,
                  totalMinerCount: 50n,
                  currentEpoch: 20790n,
                  activeMinersToday: 12n,
                  dormantMinersToday: 38n,
                  averageStreakBps: 11_000n,
                  currentExitFeeBps: 800n,
                  minMinerHold: 100n * 10n ** 18n,
                  lastFinalizedEmission: 39_000n * 10n ** 18n,
                  lastFinalizedFeeReward: 500n * 10n ** 18n,
                  burnedToday: 100n * 10n ** 18n,
                  netMinerInflowToday: 400n * 10n ** 18n,
                  pendingNextEpochFeePool: 250n * 10n ** 18n,
                };
              }
              if (fn === "genesisStart") return 1_796_000_000n;
              if (fn === "genesisEnd") return 1_796_086_400n;
              if (fn === "genesisMaxEnd") return 1_796_604_800n;
              if (fn === "genesisTargetHitAt") return 1_796_021_600n;
              if (fn === "genesisFinalized") return true;
              if (fn === "genesisFailed") return false;
              if (fn === "totalGenesisParticipants") return 200n;
              if (fn === "totalGenesisEth") return 4_000_000_000_000_000_000n;
              if (fn === "genesisFillBps") return 20_000n;
              if (fn === "GENESIS_TARGET_ETH") return 2_000_000_000_000_000_000n;
              if (fn === "MIN_GENESIS_DEPOSIT") return 10_000_000_000_000_000n;
              if (fn === "MAX_GENESIS_DEPOSIT") return 100_000_000_000_000_000n;
              if (fn === "lpPool") return "0x3333333333333333333333333333333333333333" as Hex;
              if (fn === "lpFee") return 3000;
              if (fn === "burnedLpTokenId") return 42n;
              throw new Error(`Unhandled fn ${fn}`);
            })();
            return {
              jsonrpc: "2.0",
              id: item.id,
              result: encodeFunctionResult({
                abi: PULSE_TOKEN_ABI,
                functionName: fn as never,
                result: res as never,
              }),
            };
          }
          return { jsonrpc: "2.0", id: item.id, result: "0x0" };
        };
        const out = Array.isArray(payload) ? payload.map(handleOne) : handleOne(payload);
        return new Response(JSON.stringify(out), {
          headers: { "Content-Type": "application/json" },
        });
      },
    });

    try {
      env.BASE_RPC_URL = `http://127.0.0.1:${mockRpc.port}`;

      // Seed 130 unclaimed rows for miner #1 + 60 unclaimed rows for miner #2
      const seedStmts: D1PreparedStatement[] = [];
      for (let ep = 20660; ep <= 20789; ep++) {
        seedStmts.push(
          env.DB.prepare(
            "INSERT INTO miner_epochs (miner_id, epoch, miner_address, weight, streak, claimed) VALUES (1, ?, ?, '500', 1, 0)",
          ).bind(ep, userAddr.toLowerCase()),
        );
      }
      for (let ep = 20730; ep <= 20789; ep++) {
        seedStmts.push(
          env.DB.prepare(
            "INSERT INTO miner_epochs (miner_id, epoch, miner_address, weight, streak, claimed) VALUES (2, ?, ?, '500', 1, 0)",
          ).bind(ep, userAddr.toLowerCase()),
        );
      }
      await env.DB.batch(seedStmts);

      // 1. GET /api/miner/:addr with 130 D1 rows must batch into <= 5 HTTP subrequests
      httpFetchCount = 0;
      const res = await worker.fetch(
        new Request(`https://pulse256.xyz/api/miner/${userAddr}`),
        env,
      );
      expect(res.status).toBe(200);
      expect(httpFetchCount).toBeLessThanOrEqual(5);

      // 2. runIndexerTick() reconciling a 60-epoch RewardsCompounded event must stay <= 6 HTTP subrequests
      httpFetchCount = 0;
      const tick = await runIndexerTick(env);
      expect(tick.blockNumber).toBe(500);
      expect(httpFetchCount).toBeLessThanOrEqual(6);

      const m2Remaining = await env.DB.prepare(
        "SELECT COUNT(*) AS cnt FROM miner_epochs WHERE miner_id = 2 AND claimed = 0",
      ).first<{ cnt: number }>();
      expect(m2Remaining?.cnt).toBe(0);

      const lastIndexed = await env.DB.prepare(
        "SELECT value FROM indexer_meta WHERE key = 'last_indexed_block'",
      ).first<{ value: string }>();
      expect(lastIndexed?.value).toBe("500");
    } finally {
      mockRpc.stop(true);
    }
  });

  test("Audit #7 regression: /api/miner returns all 400 unclaimed epochs without LIMIT 365 truncation and batches D1 reconciliation", async () => {
    const sqlLog: string[] = [];
    env.DB = createTestD1(sqlLog);

    let claimedCutoff = 0n;
    let httpFetchCount = 0;
    let maxBatchLen = 0;
    const mockRpc = Bun.serve({
      port: 0,
      async fetch(req) {
        httpFetchCount++;
        const payload = (await req.json()) as
          | { id: number; method: string; params: unknown[] }
          | Array<{ id: number; method: string; params: unknown[] }>;
        if (Array.isArray(payload)) {
          maxBatchLen = Math.max(maxBatchLen, payload.length);
        }
        const handleOne = (item: { id: number; method: string; params: unknown[] }) => {
          if (item.method === "eth_call") {
            const callObj = item.params[0] as { to: string; data: Hex };
            const dec = decodeFunctionData({ abi: PULSE_TOKEN_ABI, data: callObj.data });
            const fn = dec.functionName;
            const res = (() => {
              if (fn === "balanceOf") return 1_000n * 10n ** 18n;
              if (fn === "isMiner") return true;
              if (fn === "minerIdOf") return 1n;
              if (fn === "miningStartEpoch") return 20001n;
              if (fn === "currentEpoch") return 20401n;
              if (fn === "genesisEntries") {
                return [
                  "0x0000000000000000000000000000000000000000000000000000000000000001" as Hex,
                  50_000_000_000_000_000n,
                  true,
                  false,
                ] as const;
              }
              if (fn === "previewGenesisAllocation") return 500n * 10n ** 18n;
              if (fn === "getReferralStats") {
                return [
                  "0x0000000000000000000000000000000000000000" as Hex,
                  3,
                  7,
                  45n * 10n ** 18n,
                  12n * 10n ** 18n,
                ] as const;
              }
              if (fn === "miners") {
                return [
                  userAddr,
                  "0x0000000000000000000000000000000000000000000000000000000000000001" as Hex,
                  20400n,
                  21,
                  0n,
                  0n,
                ] as const;
              }
              if (fn === "userEpochWeight") return 0n;
              if (fn === "epochs") return [false, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n] as const;
              if (fn === "carryoverFeePool") return 0n;
              if (fn === "previewEpochReward") {
                const ep = dec.args[1] as bigint;
                if (ep >= 20001n && ep <= 20400n && ep > claimedCutoff) {
                  return [5n * 10n ** 18n, 1n * 10n ** 18n] as const;
                }
                return [0n, 0n] as const;
              }
              throw new Error(`Unhandled fn ${fn}`);
            })();
            return {
              jsonrpc: "2.0",
              id: item.id,
              result: encodeFunctionResult({
                abi: PULSE_TOKEN_ABI,
                functionName: fn as never,
                result: res as never,
              }),
            };
          }
          return { jsonrpc: "2.0", id: item.id, result: "0x0" };
        };
        const out = Array.isArray(payload) ? payload.map(handleOne) : handleOne(payload);
        return new Response(JSON.stringify(out), {
          headers: { "Content-Type": "application/json" },
        });
      },
    });

    try {
      env.BASE_RPC_URL = `http://127.0.0.1:${mockRpc.port}`;
      await env.DB.prepare("INSERT INTO indexer_meta (key, value) VALUES (?, '1')")
        .bind(INDEXED_FROM_EPOCH_KEY)
        .run();

      const seedStmts: D1PreparedStatement[] = [];
      for (let ep = 20001; ep <= 20400; ep++) {
        seedStmts.push(
          env.DB.prepare(
            "INSERT INTO miner_epochs (miner_id, epoch, miner_address, weight, streak, claimed) VALUES (1, ?, ?, '1000', 21, 0)",
          ).bind(ep, userAddr.toLowerCase()),
        );
      }
      await env.DB.batch(seedStmts);

      // All 400 epochs (including oldest 20001..20035) must be returned with sequential 100-item chunks
      httpFetchCount = 0;
      maxBatchLen = 0;
      const res = await worker.fetch(
        new Request(`https://pulse256.xyz/api/miner/${userAddr}`),
        env,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        onChain: { unclaimedEpochs: Array<{ epoch: number }> };
      };
      expect(body.onChain.unclaimedEpochs.length).toBe(400);
      expect(body.onChain.unclaimedEpochs[0]?.epoch).toBe(20001);
      expect(body.onChain.unclaimedEpochs[34]?.epoch).toBe(20035);
      expect(body.onChain.unclaimedEpochs[399]?.epoch).toBe(20400);
      expect(maxBatchLen).toBeLessThanOrEqual(100);
      expect(httpFetchCount).toBeLessThanOrEqual(6);

      // Reconciling 150 newly-claimed epochs must use <= 2 chunked D1 UPDATE queries (not 150)
      claimedCutoff = 20150n;
      sqlLog.length = 0;
      const resReconcile = await worker.fetch(
        new Request(`https://pulse256.xyz/api/miner/${userAddr}`),
        env,
      );
      expect(resReconcile.status).toBe(200);
      const bodyReconcile = (await resReconcile.json()) as {
        onChain: { unclaimedEpochs: Array<{ epoch: number }> };
      };
      expect(bodyReconcile.onChain.unclaimedEpochs.length).toBe(250);
      expect(bodyReconcile.onChain.unclaimedEpochs[0]?.epoch).toBe(20151);

      const updateQueries = sqlLog.filter((s) => s.startsWith("UPDATE miner_epochs"));
      expect(updateQueries.length).toBeLessThanOrEqual(2);

      const remaining = await env.DB.prepare(
        "SELECT COUNT(*) AS cnt FROM miner_epochs WHERE miner_id = 1 AND claimed = 0",
      ).first<{ cnt: number }>();
      expect(remaining?.cnt).toBe(250);
    } finally {
      mockRpc.stop(true);
    }
  });

  test("Audit #7 regression: cold or late-booted D1 scans from miningStartEpoch instead of truncating at 30 days", async () => {
    // Also verify Day-0 edge case (miningStartEpoch === nowEpoch) scans zero epochs
    expect(collectClosedEpochsInRange(20120, 20120, 20120, 30)).toEqual([]);

    const mockRpc = Bun.serve({
      port: 0,
      async fetch(req) {
        const payload = (await req.json()) as
          | { id: number; method: string; params: unknown[] }
          | Array<{ id: number; method: string; params: unknown[] }>;
        const handleOne = (item: { id: number; method: string; params: unknown[] }) => {
          if (item.method === "eth_call") {
            const callObj = item.params[0] as { to: string; data: Hex };
            const dec = decodeFunctionData({ abi: PULSE_TOKEN_ABI, data: callObj.data });
            const fn = dec.functionName;
            const res = (() => {
              if (fn === "balanceOf") return 500n * 10n ** 18n;
              if (fn === "isMiner") return true;
              if (fn === "minerIdOf") return 1n;
              if (fn === "miningStartEpoch") return 20001n;
              if (fn === "currentEpoch") return 20120n;
              if (fn === "genesisEntries") {
                return [
                  "0x0000000000000000000000000000000000000000000000000000000000000001" as Hex,
                  50_000_000_000_000_000n,
                  true,
                  false,
                ] as const;
              }
              if (fn === "previewGenesisAllocation") return 500n * 10n ** 18n;
              if (fn === "getReferralStats") {
                return [
                  "0x0000000000000000000000000000000000000000" as Hex,
                  3,
                  7,
                  45n * 10n ** 18n,
                  12n * 10n ** 18n,
                ] as const;
              }
              if (fn === "miners") {
                return [
                  userAddr,
                  "0x0000000000000000000000000000000000000000000000000000000000000001" as Hex,
                  20120n,
                  10,
                  0n,
                  0n,
                ] as const;
              }
              if (fn === "userEpochWeight") return 500n * 10n ** 18n;
              if (fn === "epochs")
                return [false, 5n, 25n, 2500n * 10n ** 18n, 0n, 0n, 0n, 0n, 0n, 0n] as const;
              if (fn === "carryoverFeePool") return 50n * 10n ** 18n;
              if (fn === "previewEpochReward") {
                const ep = dec.args[1] as bigint;
                // Epoch 20005 is 115 days old (> 30d), 20105 is in D1, 20118 is recent
                if (ep === 20005n || ep === 20105n || ep === 20118n) {
                  return [8n * 10n ** 18n, 2n * 10n ** 18n] as const;
                }
                return [0n, 0n] as const;
              }
              throw new Error(`Unhandled fn ${fn}`);
            })();
            return {
              jsonrpc: "2.0",
              id: item.id,
              result: encodeFunctionResult({
                abi: PULSE_TOKEN_ABI,
                functionName: fn as never,
                result: res as never,
              }),
            };
          }
          return { jsonrpc: "2.0", id: item.id, result: "0x0" };
        };
        const out = Array.isArray(payload) ? payload.map(handleOne) : handleOne(payload);
        return new Response(JSON.stringify(out), {
          headers: { "Content-Type": "application/json" },
        });
      },
    });

    try {
      env.BASE_RPC_URL = `http://127.0.0.1:${mockRpc.port}`;

      // 1. Cold empty D1 (no miner_epochs rows, no indexed_from_epoch) still discovers epoch 20005 (>30d old)
      const coldRes = await worker.fetch(
        new Request(`https://pulse256.xyz/api/miner/${userAddr}`),
        env,
      );
      expect(coldRes.status).toBe(200);
      const coldBody = (await coldRes.json()) as {
        onChain: { unclaimedEpochs: Array<{ epoch: number }> };
      };
      expect(coldBody.onChain.unclaimedEpochs.map((e) => e.epoch)).toEqual([20005, 20105, 20118]);

      // 2. Late-booted D1 (indexed_from_epoch = 20091, only has epoch 20105) still covers pre-boot gap 20001..20090
      await env.DB.prepare("INSERT INTO indexer_meta (key, value) VALUES (?, '20091')")
        .bind(INDEXED_FROM_EPOCH_KEY)
        .run();
      await env.DB.prepare(
        "INSERT INTO miner_epochs (miner_id, epoch, miner_address, weight, streak, claimed) VALUES (1, 20105, ?, '500', 10, 0)",
      )
        .bind(userAddr.toLowerCase())
        .run();

      const lateRes = await worker.fetch(
        new Request(`https://pulse256.xyz/api/miner/${userAddr}`),
        env,
      );
      expect(lateRes.status).toBe(200);
      const lateBody = (await lateRes.json()) as {
        onChain: { unclaimedEpochs: Array<{ epoch: number }> };
      };
      expect(lateBody.onChain.unclaimedEpochs.map((e) => e.epoch)).toEqual([20005, 20105, 20118]);
    } finally {
      mockRpc.stop(true);
    }
  });

  test("Audit #7 regression: runIndexerTick reconciles 60 distinct RewardsCompounded miners in <= 2 D1 SELECTs and <= 3 D1 UPDATEs", async () => {
    const sqlLog: string[] = [];
    env.DB = createTestD1(sqlLog);

    const compoundedEvent = parseAbiItem(
      "event RewardsCompounded(address indexed miner, uint64 indexed minerId, uint256 emissionReward, uint256 feeReward)",
    );
    const pulsedEvent = parseAbiItem(
      "event Pulsed(address indexed miner, uint64 indexed minerId, uint64 indexed epoch, uint256 weight, uint16 streak)",
    );
    const exitedEvent = parseAbiItem(
      "event SwitchedToTrader(address indexed account, uint64 indexed minerId, uint256 claimedRewards, uint256 grossExitBalance, uint256 exitFeeBps, uint256 feeAmount, uint256 netTraderAmount)",
    );
    const compoundedLogs = Array.from({ length: 60 }, (_, idx) => {
      const mId = BigInt(idx + 1);
      const topics = encodeEventTopics({
        abi: [compoundedEvent],
        eventName: "RewardsCompounded",
        args: { miner: userAddr, minerId: mId },
      });
      return {
        address: tokenAddr,
        topics,
        data: encodeAbiParameters(
          [{ type: "uint256" }, { type: "uint256" }],
          [10n * 10n ** 18n, 1n * 10n ** 18n],
        ),
        blockNumber: toHex(9999n),
        transactionHash: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        transactionIndex: toHex(idx),
        blockHash: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        logIndex: toHex(idx),
        removed: false,
      };
    });
    const pulsedLogs = Array.from({ length: 20 }, (_, idx) => {
      const mId = BigInt(idx + 101);
      const topics = encodeEventTopics({
        abi: [pulsedEvent],
        eventName: "Pulsed",
        args: { miner: userAddr, minerId: mId, epoch: 20790n },
      });
      return {
        address: tokenAddr,
        topics,
        data: encodeAbiParameters(
          [{ type: "uint256" }, { type: "uint16" }],
          [500n * 10n ** 18n, 3],
        ),
        blockNumber: toHex(9999n),
        transactionHash: "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
        transactionIndex: toHex(idx),
        blockHash: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        logIndex: toHex(100 + idx),
        removed: false,
      };
    });
    const exitedLogs = [201n, 202n].map((mId, idx) => ({
      address: tokenAddr,
      topics: encodeEventTopics({
        abi: [exitedEvent],
        eventName: "SwitchedToTrader",
        args: { account: userAddr, minerId: mId },
      }),
      data: encodeAbiParameters(
        [
          { type: "uint256" },
          { type: "uint256" },
          { type: "uint256" },
          { type: "uint256" },
          { type: "uint256" },
        ],
        [0n, 500n * 10n ** 18n, 800n, 40n * 10n ** 18n, 460n * 10n ** 18n],
      ),
      blockNumber: toHex(9999n),
      transactionHash: "0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
      transactionIndex: toHex(idx),
      blockHash: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      logIndex: toHex(200 + idx),
      removed: false,
    }));
    const compoundedTopic0 = compoundedLogs[0]?.topics[0]?.toLowerCase();
    const pulsedTopic0 = pulsedLogs[0]?.topics[0]?.toLowerCase();
    const exitedTopic0 = exitedLogs[0]?.topics[0]?.toLowerCase();

    let httpFetchCount = 0;
    const mockRpc = Bun.serve({
      port: 0,
      async fetch(req) {
        httpFetchCount++;
        const payload = (await req.json()) as
          | { id: number; method: string; params: unknown[] }
          | Array<{ id: number; method: string; params: unknown[] }>;
        const handleOne = (item: { id: number; method: string; params: unknown[] }) => {
          if (item.method === "eth_blockNumber") {
            return { jsonrpc: "2.0", id: item.id, result: toHex(10_000n) };
          }
          if (item.method === "eth_getLogs") {
            const filter = item.params[0] as { topics?: string[] };
            const t0 = filter?.topics?.[0]?.toLowerCase();
            if (t0 === compoundedTopic0) {
              return { jsonrpc: "2.0", id: item.id, result: compoundedLogs };
            }
            if (t0 === pulsedTopic0) {
              return { jsonrpc: "2.0", id: item.id, result: pulsedLogs };
            }
            if (t0 === exitedTopic0) {
              return { jsonrpc: "2.0", id: item.id, result: exitedLogs };
            }
            return { jsonrpc: "2.0", id: item.id, result: [] };
          }
          if (item.method === "eth_call") {
            const callObj = item.params[0] as { to: string; data: Hex };
            if (callObj.to.toLowerCase() === env.FEE_CONVERTER_ADDRESS.toLowerCase()) {
              const dec = decodeFunctionData({ abi: FEE_CONVERTER_ABI, data: callObj.data });
              const result =
                dec.functionName === "previewFlush" ? ([0n, 0n, 0, false] as const) : 0n;
              return {
                jsonrpc: "2.0",
                id: item.id,
                result: encodeFunctionResult({
                  abi: FEE_CONVERTER_ABI,
                  functionName: dec.functionName as never,
                  result: result as never,
                }),
              };
            }
            const dec = decodeFunctionData({ abi: PULSE_TOKEN_ABI, data: callObj.data });
            const fn = dec.functionName;
            const res = (() => {
              if (fn === "balanceOf") return 0n;
              if (fn === "userEpochWeight") return 0n;
              if (fn === "lastFinalizedEpoch") return 20789n;
              if (fn === "epochs")
                return [true, 60n, 120n, 1000n, 100n, 10n, 1n, 90n, 5n, 20n] as const;
              if (fn === "getGlobalTelemetry") {
                return {
                  circulatingSupply: 250_000n * 10n ** 18n,
                  totalBurned: 1_200n * 10n ** 18n,
                  effectiveCap: 20_998_800n * 10n ** 18n,
                  remainingReserve: 20_750_000n * 10n ** 18n,
                  totalMinerSupply: 180_000n * 10n ** 18n,
                  totalMinerCount: 60n,
                  currentEpoch: 20790n,
                  activeMinersToday: 60n,
                  dormantMinersToday: 0n,
                  averageStreakBps: 11_000n,
                  currentExitFeeBps: 800n,
                  minMinerHold: 100n * 10n ** 18n,
                  lastFinalizedEmission: 39_000n * 10n ** 18n,
                  lastFinalizedFeeReward: 500n * 10n ** 18n,
                  burnedToday: 100n * 10n ** 18n,
                  netMinerInflowToday: 400n * 10n ** 18n,
                  pendingNextEpochFeePool: 250n * 10n ** 18n,
                };
              }
              if (fn === "genesisStart") return 1_796_000_000n;
              if (fn === "genesisEnd") return 1_796_086_400n;
              if (fn === "genesisMaxEnd") return 1_796_604_800n;
              if (fn === "genesisTargetHitAt") return 1_796_021_600n;
              if (fn === "genesisFinalized") return true;
              if (fn === "genesisFailed") return false;
              if (fn === "totalGenesisParticipants") return 200n;
              if (fn === "totalGenesisEth") return 4_000_000_000_000_000_000n;
              if (fn === "genesisFillBps") return 20_000n;
              if (fn === "GENESIS_TARGET_ETH") return 2_000_000_000_000_000_000n;
              if (fn === "MIN_GENESIS_DEPOSIT") return 10_000_000_000_000_000n;
              if (fn === "MAX_GENESIS_DEPOSIT") return 100_000_000_000_000_000n;
              if (fn === "lpPool") return "0x3333333333333333333333333333333333333333" as Hex;
              if (fn === "lpFee") return 3000;
              if (fn === "burnedLpTokenId") return 42n;
              throw new Error(`Unhandled fn ${fn}`);
            })();
            return {
              jsonrpc: "2.0",
              id: item.id,
              result: encodeFunctionResult({
                abi: PULSE_TOKEN_ABI,
                functionName: fn as never,
                result: res as never,
              }),
            };
          }
          return { jsonrpc: "2.0", id: item.id, result: "0x0" };
        };
        const out = Array.isArray(payload) ? payload.map(handleOne) : handleOne(payload);
        return new Response(JSON.stringify(out), {
          headers: { "Content-Type": "application/json" },
        });
      },
    });

    try {
      env.BASE_RPC_URL = `http://127.0.0.1:${mockRpc.port}`;
      // Seed 60 distinct miners × 2 unclaimed epochs each = 120 open D1 rows
      const seedStmts: D1PreparedStatement[] = [];
      for (let mId = 1; mId <= 60; mId++) {
        for (const ep of [20788, 20789]) {
          seedStmts.push(
            env.DB.prepare(
              "INSERT INTO miner_epochs (miner_id, epoch, miner_address, weight, streak, claimed) VALUES (?, ?, ?, '500', 2, 0)",
            ).bind(mId, ep, userAddr.toLowerCase()),
          );
        }
      }
      for (const exitedId of [201, 202]) {
        seedStmts.push(
          env.DB.prepare(
            "INSERT INTO miner_epochs (miner_id, epoch, miner_address, weight, streak, claimed) VALUES (?, 20789, ?, '500', 2, 0)",
          ).bind(exitedId, userAddr.toLowerCase()),
        );
      }
      await env.DB.batch(seedStmts);

      sqlLog.length = 0;
      httpFetchCount = 0;
      const tick = await runIndexerTick(env);
      expect(tick.blockNumber).toBe(10_000);
      expect(tick.indexedLogs).toBe(82);
      expect(httpFetchCount).toBeLessThanOrEqual(7);

      const selectMinerEpochQueries = sqlLog.filter((s) =>
        s.startsWith("SELECT miner_id, epoch FROM miner_epochs"),
      );
      const insertMinerEpochQueries = sqlLog.filter((s) =>
        s.startsWith("INSERT INTO miner_epochs"),
      );
      const updateMinerEpochQueries = sqlLog.filter((s) =>
        s.startsWith("UPDATE miner_epochs SET claimed = 1"),
      );
      expect(selectMinerEpochQueries.length).toBeLessThanOrEqual(2);
      // 20 Pulsed rows batched at 15/statement -> 2 INSERTs (not 20)
      expect(insertMinerEpochQueries.length).toBe(2);
      // 1 exited IN update + 3 compounded pair updates = 4 total UPDATEs (not 122)
      expect(updateMinerEpochQueries.length).toBeLessThanOrEqual(4);

      const remainingOld = await env.DB.prepare(
        "SELECT COUNT(*) AS cnt FROM miner_epochs WHERE claimed = 0 AND epoch < 20790",
      ).first<{ cnt: number }>();
      expect(remainingOld?.cnt).toBe(0);

      const insertedPulsed = await env.DB.prepare(
        "SELECT COUNT(*) AS cnt FROM miner_epochs WHERE epoch = 20790",
      ).first<{ cnt: number }>();
      expect(insertedPulsed?.cnt).toBe(20);

      const lastIndexed = await env.DB.prepare(
        "SELECT value FROM indexer_meta WHERE key = 'last_indexed_block'",
      ).first<{ value: string }>();
      expect(lastIndexed?.value).toBe("10000");

      // Post-genesis late start (fromBlock = 8001 > 1) records conservative curEpoch + 1 = 20791
      const indexedFrom = await env.DB.prepare("SELECT value FROM indexer_meta WHERE key = ?")
        .bind(INDEXED_FROM_EPOCH_KEY)
        .first<{ value: string }>();
      expect(indexedFrom?.value).toBe("20791");
    } finally {
      mockRpc.stop(true);
    }
  });

  test("Genesis v2 & 1-tier referral payloads expose live fillBps, target-triggered genesisEnd, and on-chain referral stats", async () => {
    const referrerAddr = "0x9999999999999999999999999999999999999999" as Hex;
    let totalEthVal = 1_640_000_000_000_000_000n; // 1.64 ETH = 82%
    let fillBpsVal = 8200n;
    let targetHitAtVal = 0n;
    let genesisEndVal = 1_796_604_800n; // Day 7 max end

    const mockRpc = Bun.serve({
      port: 0,
      async fetch(req) {
        const payload = (await req.json()) as
          | { id: number; method: string; params: unknown[] }
          | Array<{ id: number; method: string; params: unknown[] }>;
        const handleOne = (item: { id: number; method: string; params: unknown[] }) => {
          if (item.method === "eth_blockNumber") {
            return { jsonrpc: "2.0", id: item.id, result: toHex(100n) };
          }
          if (item.method === "eth_getLogs") {
            return { jsonrpc: "2.0", id: item.id, result: [] };
          }
          if (item.method === "eth_call") {
            const callObj = item.params[0] as { to: string; data: Hex };
            if (callObj.to.toLowerCase() === env.FEE_CONVERTER_ADDRESS.toLowerCase()) {
              const dec = decodeFunctionData({ abi: FEE_CONVERTER_ABI, data: callObj.data });
              const result =
                dec.functionName === "previewFlush" ? ([0n, 0n, 0, false] as const) : 0n;
              return {
                jsonrpc: "2.0",
                id: item.id,
                result: encodeFunctionResult({
                  abi: FEE_CONVERTER_ABI,
                  functionName: dec.functionName as never,
                  result: result as never,
                }),
              };
            }
            const dec = decodeFunctionData({ abi: PULSE_TOKEN_ABI, data: callObj.data });
            const fn = dec.functionName;
            const res = (() => {
              if (fn === "balanceOf") return 0n;
              if (fn === "isMiner") return false;
              if (fn === "minerIdOf") return 0n;
              if (fn === "miningStartEpoch") return 0n;
              if (fn === "currentEpoch") return 20790n;
              if (fn === "lastFinalizedEpoch") return 0n;
              if (fn === "genesisEntries") {
                return [
                  "0x0000000000000000000000000000000000000000000000000000000000000002" as Hex,
                  50_000_000_000_000_000n, // 0.05 ETH
                  false,
                  false,
                ] as const;
              }
              if (fn === "previewGenesisAllocation") return 3_048_780_487_804_878_048_780n;
              if (fn === "getReferralStats") {
                return [
                  referrerAddr,
                  5,
                  9,
                  123_000_000_000_000_000_000n,
                  15_000_000_000_000_000_000n,
                ] as const;
              }
              if (fn === "getGlobalTelemetry") {
                return {
                  circulatingSupply: 0n,
                  totalBurned: 0n,
                  effectiveCap: 21_000_000n * 10n ** 18n,
                  remainingReserve: 20_800_000n * 10n ** 18n,
                  totalMinerSupply: 0n,
                  totalMinerCount: 0n,
                  currentEpoch: 20790n,
                  activeMinersToday: 0n,
                  dormantMinersToday: 0n,
                  averageStreakBps: 0n,
                  currentExitFeeBps: 800n,
                  minMinerHold: 100n * 10n ** 18n,
                  lastFinalizedEmission: 39_499n * 10n ** 18n,
                  lastFinalizedFeeReward: 0n,
                  burnedToday: 0n,
                  netMinerInflowToday: 0n,
                  pendingNextEpochFeePool: 0n,
                };
              }
              if (fn === "genesisStart") return 1_796_000_000n;
              if (fn === "genesisEnd") return genesisEndVal;
              if (fn === "genesisMaxEnd") return 1_796_604_800n;
              if (fn === "genesisTargetHitAt") return targetHitAtVal;
              if (fn === "genesisFinalized") return false;
              if (fn === "genesisFailed") return false;
              if (fn === "totalGenesisParticipants") return 40n;
              if (fn === "totalGenesisEth") return totalEthVal;
              if (fn === "genesisFillBps") return fillBpsVal;
              if (fn === "GENESIS_TARGET_ETH") return 2_000_000_000_000_000_000n;
              if (fn === "MIN_GENESIS_DEPOSIT") return 10_000_000_000_000_000n;
              if (fn === "MAX_GENESIS_DEPOSIT") return 100_000_000_000_000_000n;
              if (fn === "lpPool") return "0x0000000000000000000000000000000000000000" as Hex;
              if (fn === "lpFee") return 0;
              if (fn === "burnedLpTokenId") return 0n;
              throw new Error(`Unhandled fn ${fn}`);
            })();
            return {
              jsonrpc: "2.0",
              id: item.id,
              result: encodeFunctionResult({
                abi: PULSE_TOKEN_ABI,
                functionName: fn as never,
                result: res as never,
              }),
            };
          }
          return { jsonrpc: "2.0", id: item.id, result: "0x0" };
        };
        const out = Array.isArray(payload) ? payload.map(handleOne) : handleOne(payload);
        return new Response(JSON.stringify(out), {
          headers: { "Content-Type": "application/json" },
        });
      },
    });

    try {
      env.BASE_RPC_URL = `http://127.0.0.1:${mockRpc.port}`;

      // Phase A: Seeking target (82% filled, targetHitAt == 0, end == maxEnd)
      const tel1Res = await worker.fetch(new Request("https://pulse256.xyz/api/telemetry"), env);
      expect(tel1Res.status).toBe(200);
      const tel1 = (await tel1Res.json()) as {
        genesis: {
          fillBps: number;
          totalEth: string;
          targetEth: string;
          targetHitAt: number;
          end: number;
          maxEnd: number;
        };
      };
      expect(tel1.genesis.fillBps).toBe(8200);
      expect(tel1.genesis.targetHitAt).toBe(0);
      expect(tel1.genesis.end).toBe(1_796_604_800);
      expect(tel1.genesis.targetEth).toBe("2000000000000000000");

      // Phase B: Target hit -> 420% overflow + snapped genesisEnd
      totalEthVal = 8_400_000_000_000_000_000n;
      fillBpsVal = 42_000n;
      targetHitAtVal = 1_796_120_000n;
      genesisEndVal = 1_796_206_400n;
      await runIndexerTick(env);

      const tel2Res = await worker.fetch(new Request("https://pulse256.xyz/api/telemetry"), env);
      expect(tel2Res.status).toBe(200);
      const tel2 = (await tel2Res.json()) as {
        genesis: { fillBps: number; targetHitAt: number; end: number };
      };
      expect(tel2.genesis.fillBps).toBe(42_000);
      expect(tel2.genesis.targetHitAt).toBe(1_796_120_000);
      expect(tel2.genesis.end).toBe(1_796_206_400);

      // Miner endpoint returns genesis deposit + referral stats
      const minerRes = await worker.fetch(
        new Request(`https://pulse256.xyz/api/miner/${userAddr}`),
        env,
      );
      expect(minerRes.status).toBe(200);
      const minerBody = (await minerRes.json()) as {
        onChain: {
          genesis: { joined: boolean; ethDeposited: string; estimatedAllocation: string };
          referral: {
            referrer: string;
            genesisInvites: number;
            totalInvites: number;
            earnedPulse: string;
            savedFeePulse: string;
          };
        };
      };
      expect(minerBody.onChain.genesis.joined).toBe(true);
      expect(minerBody.onChain.genesis.ethDeposited).toBe("50000000000000000");
      expect(minerBody.onChain.genesis.estimatedAllocation).toBe("3048780487804878048780");
      expect(minerBody.onChain.referral.referrer.toLowerCase()).toBe(referrerAddr.toLowerCase());
      expect(minerBody.onChain.referral.genesisInvites).toBe(5);
      expect(minerBody.onChain.referral.totalInvites).toBe(9);
      expect(minerBody.onChain.referral.earnedPulse).toBe("123000000000000000000");
      expect(minerBody.onChain.referral.savedFeePulse).toBe("15000000000000000000");
    } finally {
      mockRpc.stop(true);
    }
  });

  test("computeSupplySnapshot handles exact 18-decimal precision, 0xdead burns, deduplication, and underflow clamping", () => {
    const dead = "0x000000000000000000000000000000000000dEaD";
    const conv = "0x2222222222222222222222222222222222222222";
    const treas = "0x3333333333333333333333333333333333333333";

    // Full precision with voluntary 0xdead transfer + protocol burns
    const snap = computeSupplySnapshot({
      chainId: 8453,
      capturedAt: 1_796_200_000_000,
      tokenAddress: tokenAddr,
      feeConverterAddress: conv,
      treasuryAddress: treas,
      deadAddress: dead,
      totalSupplyWei: 250_000_500_000_000_000_000_001n, // 250000.500000000000000001
      totalBurnedWei: 1_200_250_000_000_000_000_000n, // 1200.25
      effectiveCapWei: 20_998_799_750_000_000_000_000_000n, // 21,000,000 - 1200.25
      maxSupplyWei: 21_000_000n * 10n ** 18n,
      contractEscrowWei: 800n * 10n ** 18n,
      feeConverterWei: 200n * 10n ** 18n,
      treasuryWei: 300_125_000_000_000_000_000n, // 300.125
      deadBalanceWei: 50_125_000_000_000_000_000n, // 50.125
    });

    expect(snap.total_supply).toBe("249950.375000000000000001");
    expect(snap.burned_supply).toBe("1250.375");
    expect(snap.max_supply).toBe("20998749.625");
    expect(snap.circulating_supply).toBe("248650.250000000000000001");
    expect(snap.hard_cap).toBe("21000000");

    // Pre-Genesis zero supply + duplicate address deduplication + underflow guard
    const clamped = computeSupplySnapshot({
      chainId: 8453,
      capturedAt: 1_796_200_000_000,
      tokenAddress: tokenAddr,
      feeConverterAddress: conv,
      treasuryAddress: conv.toUpperCase().replace("0X", "0x"), // duplicate of feeConverter
      deadAddress: dead,
      totalSupplyWei: 100n * 10n ** 18n,
      totalBurnedWei: 0n,
      effectiveCapWei: 21_000_000n * 10n ** 18n,
      maxSupplyWei: 21_000_000n * 10n ** 18n,
      contractEscrowWei: 40n * 10n ** 18n,
      feeConverterWei: 50n * 10n ** 18n,
      treasuryWei: 50n * 10n ** 18n, // must NOT double-subtract
      deadBalanceWei: 0n,
    });
    expect(clamped.circulating_supply).toBe("10");

    const zero = computeSupplySnapshot({
      chainId: 8453,
      capturedAt: 1_796_200_000_000,
      tokenAddress: tokenAddr,
      feeConverterAddress: conv,
      treasuryAddress: treas,
      deadAddress: dead,
      totalSupplyWei: 0n,
      totalBurnedWei: 0n,
      effectiveCapWei: 21_000_000n * 10n ** 18n,
      maxSupplyWei: 21_000_000n * 10n ** 18n,
      contractEscrowWei: 10n * 10n ** 18n,
      feeConverterWei: 0n,
      treasuryWei: 0n,
      deadBalanceWei: 0n,
    });
    expect(zero.circulating_supply).toBe("0");
    expect(zero.total_supply).toBe("0");
    expect(zero.max_supply).toBe("21000000");
  });

  test("GET /api/supply and plain-text /api/supply/* serve CoinGecko & CMC feeds and fail closed on unconfigured/RPC error", async () => {
    const convAddr = "0x2222222222222222222222222222222222222222" as Hex;
    const treasuryAddr = "0x3333333333333333333333333333333333333333" as Hex;
    const deadAddr = "0x000000000000000000000000000000000000dEaD" as Hex;

    // 1. Unconfigured PULSE_TOKEN_ADDRESS must fail closed with 503 (never return bogus "0")
    const unconfiguredEnv: Env = {
      ...env,
      PULSE_TOKEN_ADDRESS: "0x0000000000000000000000000000000000000000",
    };
    const badJsonRes = await worker.fetch(
      new Request("https://pulse256.xyz/api/supply"),
      unconfiguredEnv,
    );
    expect(badJsonRes.status).toBe(503);
    expect(badJsonRes.headers.get("Cache-Control")).toBe("no-store");
    const badTextRes = await worker.fetch(
      new Request("https://pulse256.xyz/api/supply/circulating"),
      unconfiguredEnv,
    );
    expect(badTextRes.status).toBe(503);
    expect(badTextRes.headers.get("Cache-Control")).toBe("no-store");

    // 2. Live RPC supply response with CoinGecko headers
    let failRpc = false;
    const mockRpc = Bun.serve({
      port: 0,
      async fetch(req) {
        if (failRpc) {
          return new Response("RPC unavailable", { status: 502 });
        }
        const payload = (await req.json()) as
          | { id: number; method: string; params: unknown[] }
          | Array<{ id: number; method: string; params: unknown[] }>;
        const handleOne = (item: { id: number; method: string; params: unknown[] }) => {
          if (item.method === "eth_call") {
            const callObj = item.params[0] as { to: string; data: Hex };
            const decoded = decodeFunctionData({ abi: PULSE_TOKEN_ABI, data: callObj.data });
            const fn = decoded.functionName;
            const res = (() => {
              if (fn === "totalSupply") return 200_000_000_000_000_000_000_000n; // 200,000 PULSE
              if (fn === "totalBurned") return 500_000_000_000_000_000_000n; // 500 PULSE
              if (fn === "effectiveCap") return 20_999_500n * 10n ** 18n;
              if (fn === "MAX_SUPPLY") return 21_000_000n * 10n ** 18n;
              if (fn === "treasury") return treasuryAddr;
              if (fn === "feeConverter") return convAddr;
              if (fn === "BURN_ADDRESS") return deadAddr;
              if (fn === "balanceOf") {
                const who = String(decoded.args?.[0] ?? "").toLowerCase();
                if (who === tokenAddr.toLowerCase()) return 1_200_500_000_000_000_000_000n; // 1200.5
                if (who === convAddr.toLowerCase()) return 300_250_000_000_000_000_000n; // 300.25
                if (who === treasuryAddr.toLowerCase()) return 499_250_000_000_000_000_000n; // 499.25
                if (who === deadAddr.toLowerCase()) return 100n * 10n ** 18n; // 100 manual dead burn
                return 0n;
              }
              throw new Error(`Unhandled fn ${fn}`);
            })();
            return {
              jsonrpc: "2.0",
              id: item.id,
              result: encodeFunctionResult({
                abi: PULSE_TOKEN_ABI,
                functionName: fn as never,
                result: res as never,
              }),
            };
          }
          return { jsonrpc: "2.0", id: item.id, result: "0x0" };
        };
        const out = Array.isArray(payload) ? payload.map(handleOne) : handleOne(payload);
        return new Response(JSON.stringify(out), {
          headers: { "Content-Type": "application/json" },
        });
      },
    });

    try {
      env.BASE_RPC_URL = `http://127.0.0.1:${mockRpc.port}`;
      const cgHeaders = {
        "User-Agent": "Coingecko +https://coingecko.com/",
        "X-Requested-With": "com.coingecko",
      };

      const jsonRes = await worker.fetch(
        new Request("https://pulse256.xyz/api/supply", { headers: cgHeaders }),
        env,
      );
      expect(jsonRes.status).toBe(200);
      expect(jsonRes.headers.get("Content-Type")).toContain("application/json");
      expect(jsonRes.headers.get("Cache-Control")).toBe("public, max-age=30");
      const body = (await jsonRes.json()) as {
        circulating_supply: string;
        total_supply: string;
        max_supply: string;
        burned_supply: string;
        hard_cap: string;
        decimals: number;
        chain_id: number;
        excluded: {
          contract_fee_escrow: string;
          fee_converter: string;
          treasury: string;
          dead_address: string;
        };
      };
      // totalSupply(200,000) - dead(100) = 199,900; minus escrow(1200.5)+conv(300.25)+treasury(499.25)=2000 -> 197,900
      expect(body.circulating_supply).toBe("197900");
      expect(body.total_supply).toBe("199900");
      expect(body.max_supply).toBe("20999400");
      expect(body.burned_supply).toBe("600");
      expect(body.hard_cap).toBe("21000000");
      expect(body.decimals).toBe(18);
      expect(body.chain_id).toBe(8453);
      expect(body.excluded.contract_fee_escrow).toBe("1200.5");
      expect(body.excluded.fee_converter).toBe("300.25");
      expect(body.excluded.treasury).toBe("499.25");
      expect(body.excluded.dead_address).toBe("100");

      const circRes = await worker.fetch(
        new Request("https://pulse256.xyz/api/supply/circulating"),
        env,
      );
      expect(circRes.status).toBe(200);
      expect(circRes.headers.get("Content-Type")).toContain("text/plain");
      expect(await circRes.text()).toBe("197900");

      const totalRes = await worker.fetch(
        new Request("https://pulse256.xyz/api/supply/total"),
        env,
      );
      expect(totalRes.status).toBe(200);
      expect(totalRes.headers.get("Content-Type")).toContain("text/plain");
      expect(await totalRes.text()).toBe("199900");

      const maxRes = await worker.fetch(new Request("https://pulse256.xyz/api/supply/max"), env);
      expect(maxRes.status).toBe(200);
      expect(maxRes.headers.get("Content-Type")).toContain("text/plain");
      expect(await maxRes.text()).toBe("20999400");

      // 3. Upstream RPC error fails closed with 503 + no-store
      failRpc = true;
      const errRes = await worker.fetch(new Request("https://pulse256.xyz/api/supply"), env);
      expect(errRes.status).toBe(503);
      expect(errRes.headers.get("Cache-Control")).toBe("no-store");
    } finally {
      mockRpc.stop(true);
    }
  });

  test("Audit v4 regression: pre-Genesis runIndexerTick caches telemetry without inserting zero-supply rows into epoch_history", async () => {
    let genesisFinalizedVal = false;
    let currentEpochVal = 20780n;
    let circulatingVal = 0n;
    let activeMinersVal = 0n;

    const mockRpc = Bun.serve({
      port: 0,
      async fetch(req) {
        const payload = (await req.json()) as
          | { id: number; method: string; params: unknown[] }
          | Array<{ id: number; method: string; params: unknown[] }>;
        const handleOne = (item: { id: number; method: string; params: unknown[] }) => {
          if (item.method === "eth_blockNumber") {
            return { jsonrpc: "2.0", id: item.id, result: toHex(100n) };
          }
          if (item.method === "eth_getLogs") {
            return { jsonrpc: "2.0", id: item.id, result: [] };
          }
          if (item.method === "eth_call") {
            const call = item.params[0] as { to: string; data: Hex };
            if (call.to.toLowerCase() === env.FEE_CONVERTER_ADDRESS.toLowerCase()) {
              const decoded = decodeFunctionData({ abi: FEE_CONVERTER_ABI, data: call.data });
              const res =
                decoded.functionName === "previewFlush" ? ([0n, 0n, 0, false] as const) : 0n;
              return {
                jsonrpc: "2.0",
                id: item.id,
                result: encodeFunctionResult({
                  abi: FEE_CONVERTER_ABI,
                  functionName: decoded.functionName as never,
                  result: res as never,
                }),
              };
            }
            const decoded = decodeFunctionData({ abi: PULSE_TOKEN_ABI, data: call.data });
            const fn = decoded.functionName;
            const res = (() => {
              if (fn === "getGlobalTelemetry") {
                return {
                  circulatingSupply: circulatingVal,
                  totalBurned: 0n,
                  effectiveCap: 21_000_000n * 10n ** 18n,
                  remainingReserve: 20_800_000n * 10n ** 18n,
                  totalMinerSupply: 0n,
                  totalMinerCount: 0n,
                  currentEpoch: currentEpochVal,
                  activeMinersToday: activeMinersVal,
                  dormantMinersToday: 0n,
                  averageStreakBps: 0n,
                  currentExitFeeBps: 800n,
                  minMinerHold: 100n * 10n ** 18n,
                  lastFinalizedEmission: 39_499n * 10n ** 18n,
                  lastFinalizedFeeReward: 0n,
                  burnedToday: 0n,
                  netMinerInflowToday: 0n,
                  pendingNextEpochFeePool: 0n,
                };
              }
              if (fn === "genesisStart") return 20782n * 86400n;
              if (fn === "genesisEnd") return 20783n * 86400n;
              if (fn === "genesisMaxEnd") return 20789n * 86400n;
              if (fn === "genesisTargetHitAt") return genesisFinalizedVal ? 20782n * 86400n : 0n;
              if (fn === "genesisFinalized") return genesisFinalizedVal;
              if (fn === "genesisFailed") return false;
              if (fn === "totalGenesisParticipants") return 10n;
              if (fn === "totalGenesisEth")
                return genesisFinalizedVal ? 2n * 10n ** 18n : 10n ** 18n;
              if (fn === "genesisFillBps") return genesisFinalizedVal ? 10_000n : 5_000n;
              if (fn === "GENESIS_TARGET_ETH") return 2n * 10n ** 18n;
              if (fn === "MIN_GENESIS_DEPOSIT") return 10n ** 16n;
              if (fn === "MAX_GENESIS_DEPOSIT") return 10n ** 17n;
              if (fn === "lpPool") return "0x3333333333333333333333333333333333333333" as Hex;
              if (fn === "lpFee") return 3000;
              if (fn === "burnedLpTokenId") return genesisFinalizedVal ? 1n : 0n;
              if (fn === "lastFinalizedEpoch") return 0n;
              if (fn === "balanceOf") return 0n;
              if (fn === "epochs") return [false, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n] as const;
              throw new Error(`Unhandled fn ${fn}`);
            })();
            return {
              jsonrpc: "2.0",
              id: item.id,
              result: encodeFunctionResult({
                abi: PULSE_TOKEN_ABI,
                functionName: fn as never,
                result: res as never,
              }),
            };
          }
          return { jsonrpc: "2.0", id: item.id, result: "0x0" };
        };
        const out = Array.isArray(payload) ? payload.map(handleOne) : handleOne(payload);
        return new Response(JSON.stringify(out), {
          headers: { "Content-Type": "application/json" },
        });
      },
    });

    try {
      env.BASE_RPC_URL = `http://127.0.0.1:${mockRpc.port}`;
      // Pre-Genesis ticks across multiple days (Day -2 and Day 0) must write 0 epoch_history rows
      await runIndexerTick(env);
      currentEpochVal = 20782n;
      await runIndexerTick(env);

      const preRows = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM epoch_history").first<{
        cnt: number;
      }>();
      expect(preRows?.cnt).toBe(0);

      // Telemetry D1 cache still serves live pre-Genesis state cleanly
      const preTel = await worker.fetch(new Request("https://pulse256.xyz/api/telemetry"), env);
      expect(preTel.status).toBe(200);
      const preTelBody = (await preTel.json()) as {
        source: string;
        genesis: { finalized: boolean };
      };
      expect(preTelBody.source).toBe("d1");
      expect(preTelBody.genesis.finalized).toBe(false);

      // Once Genesis finalizes on Day 1 (20783), epoch_history begins recording from 20783 onward
      genesisFinalizedVal = true;
      currentEpochVal = 20783n;
      circulatingVal = 100_000n * 10n ** 18n;
      activeMinersVal = 10n;
      await runIndexerTick(env);

      const postHist = await worker.fetch(
        new Request("https://pulse256.xyz/api/telemetry/history?days=90"),
        env,
      );
      const postBody = (await postHist.json()) as {
        history: Array<{ epoch: number; circulatingSupply: string }>;
      };
      expect(postBody.history.map((r) => r.epoch)).toEqual([20783]);
      expect(postBody.history[0]?.circulatingSupply).toBe((100_000n * 10n ** 18n).toString());
    } finally {
      mockRpc.stop(true);
    }
  });

  test("GET /api/telemetry serves adjustable off-chain GENESIS_TARGET_TS before deploy while /api/supply stays fail-closed 503", async () => {
    const preEnv: Env = {
      ...env,
      PULSE_TOKEN_ADDRESS: "0x0000000000000000000000000000000000000000",
      FEE_CONVERTER_ADDRESS: "0x0000000000000000000000000000000000000000",
      GENESIS_TARGET_TS: "1800000000",
    };

    const telRes = await worker.fetch(new Request("https://pulse256.xyz/api/telemetry"), preEnv);
    expect(telRes.status).toBe(200);
    expect(telRes.headers.get("Cache-Control")).toContain("max-age=30");
    const telBody = (await telRes.json()) as {
      source: string;
      genesis: { start: number; end: number; maxEnd: number; finalized: boolean };
    };
    expect(telBody.source).toBe("fallback");
    expect(telBody.genesis.start).toBe(1_800_000_000);
    expect(telBody.genesis.end).toBe(1_800_000_000 + 7 * 86400);
    expect(telBody.genesis.maxEnd).toBe(1_800_000_000 + 7 * 86400);
    expect(telBody.genesis.finalized).toBe(false);

    // Updating GENESIS_TARGET_TS reflects immediately without D1 cache lock-in
    const extendedRes = await worker.fetch(new Request("https://pulse256.xyz/api/telemetry"), {
      ...preEnv,
      GENESIS_TARGET_TS: "1800432000",
    });
    const extendedBody = (await extendedRes.json()) as { genesis: { start: number } };
    expect(extendedBody.genesis.start).toBe(1_800_432_000);

    // /api/supply must still fail closed with 503 so CoinGecko never ingests pre-launch zeros
    const supplyRes = await worker.fetch(new Request("https://pulse256.xyz/api/supply"), preEnv);
    expect(supplyRes.status).toBe(503);

    // Invalid or empty GENESIS_TARGET_TS without a deployed contract falls back to 503
    const invalidRes = await worker.fetch(new Request("https://pulse256.xyz/api/telemetry"), {
      ...preEnv,
      GENESIS_TARGET_TS: "not-a-timestamp",
    });
    expect(invalidRes.status).toBe(503);
    expect(invalidRes.headers.get("Cache-Control")).toBe("no-store");

    // Health and history carry explicit edge s-maxage TTLs to absorb bot/refresh load
    const healthRes = await worker.fetch(new Request("https://pulse256.xyz/api/health"), preEnv);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("Cache-Control")).toContain("s-maxage=30");

    const histRes = await worker.fetch(
      new Request("https://pulse256.xyz/api/telemetry/history?days=90"),
      preEnv,
    );
    expect(histRes.status).toBe(200);
    expect(histRes.headers.get("Cache-Control")).toContain("s-maxage=120");
  });

  test("resolveRpcUrls prioritizes private BASE_RPC_PRIMARY_URL and deduplicates fallback RPC list", () => {
    expect(
      resolveRpcUrls({
        BASE_RPC_PRIMARY_URL: "https://private.drpc.example/key",
        BASE_RPC_URL:
          "https://base.drpc.org, https://private.drpc.example/key , https://mainnet.base.org",
      }),
    ).toEqual([
      "https://private.drpc.example/key",
      "https://base.drpc.org",
      "https://mainnet.base.org",
    ]);
    expect(resolveRpcUrls({ BASE_RPC_URL: "http://127.0.0.1:8545" })).toEqual([
      "http://127.0.0.1:8545",
    ]);
  });
});

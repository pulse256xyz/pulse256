import { type Address, getAddress, isAddress } from "viem";
import {
  buildMarkClaimedStatements,
  buildPreLaunchTelemetry,
  collectClosedEpochsInRange,
  collectRecentClosedEpochs,
  createRpcClient,
  fetchLiveChainState,
  fetchLiveSupply,
  INDEXED_FROM_EPOCH_KEY,
  isConfiguredAddress,
  PULSE_TOKEN_ABI,
  parseGenesisTargetTs,
  RPC_CHUNK_SIZE,
  readCachedTelemetry,
  readEpochHistory,
  runIndexerTick,
  writeCachedTelemetry,
} from "./indexer";
import type { Env } from "./types";

function currentUtcEpoch(nowMs = Date.now()): number {
  return Math.floor(nowMs / 1000 / 86400);
}

function parseAllowedOrigins(env: Env): string[] {
  const list = (env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length > 0 ? list : ["https://pulse256.xyz"];
}

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get("Origin") ?? "";
  const allowed = parseAllowedOrigins(env);
  const matched = allowed.includes(origin) ? origin : (allowed[0] ?? "*");
  return {
    "Access-Control-Allow-Origin": matched,
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(
  data: unknown,
  status: number,
  request: Request,
  env: Env,
  cacheControl = "no-store",
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cacheControl,
      ...corsHeaders(request, env),
    },
  });
}

function text(
  body: string,
  status: number,
  request: Request,
  env: Env,
  cacheControl = "no-store",
): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": cacheControl,
      ...corsHeaders(request, env),
    },
  });
}

function normalizeAddress(raw: unknown): Address | null {
  if (typeof raw !== "string" || !isAddress(raw)) return null;
  return getAddress(raw);
}

function getDefaultEdgeCache(): Cache | null {
  if (typeof caches === "undefined") return null;
  const cfCaches = caches as unknown as { default?: Cache };
  return cfCaches.default ?? null;
}

function buildEdgeCacheKey(request: Request): Request {
  const url = new URL(request.url);
  return new Request(`${url.origin}${url.pathname}${url.search}`, { method: "GET" });
}

async function withEdgeCache(
  request: Request,
  env: Env,
  ctx: ExecutionContext | undefined,
  bypass: boolean,
  producer: () => Promise<Response>,
): Promise<Response> {
  const cache = bypass ? null : getDefaultEdgeCache();
  const cacheKey = cache ? buildEdgeCacheKey(request) : null;

  if (cache && cacheKey) {
    const hit = await cache.match(cacheKey);
    if (hit) {
      const headers = new Headers(hit.headers);
      for (const [k, v] of Object.entries(corsHeaders(request, env))) {
        headers.set(k, v);
      }
      return new Response(hit.body, { status: hit.status, headers });
    }
  }

  const res = await producer();
  if (cache && cacheKey && res.status === 200) {
    const put = cache.put(cacheKey, res.clone()).catch(() => undefined);
    if (ctx) ctx.waitUntil(put);
    else await put;
  }
  return res;
}

async function handleHealth(request: Request, env: Env): Promise<Response> {
  const metaRow = await env.DB.prepare(
    "SELECT value FROM indexer_meta WHERE key = 'last_indexed_block'",
  ).first<{ value: string }>();

  return json(
    {
      ok: true,
      mode: "read-only-indexer",
      chainId: Number(env.CHAIN_ID || "8453"),
      pulseTokenAddress: env.PULSE_TOKEN_ADDRESS,
      feeConverterAddress: env.FEE_CONVERTER_ADDRESS,
      lastIndexedBlock: metaRow ? Number(metaRow.value) : null,
      utcEpoch: currentUtcEpoch(),
    },
    200,
    request,
    env,
    "public, max-age=15, s-maxage=30",
  );
}

async function handleTelemetry(request: Request, env: Env): Promise<Response> {
  if (!isConfiguredAddress(env.PULSE_TOKEN_ADDRESS)) {
    const preLaunchTarget = parseGenesisTargetTs(env.GENESIS_TARGET_TS);
    if (preLaunchTarget !== null) {
      return json(
        buildPreLaunchTelemetry(env, preLaunchTarget),
        200,
        request,
        env,
        "public, max-age=30, s-maxage=60",
      );
    }
  }
  try {
    const cached = await readCachedTelemetry(env);
    if (cached) {
      return json(cached, 200, request, env, "public, max-age=15, s-maxage=30");
    }
    const { telemetry } = await fetchLiveChainState(env);
    await writeCachedTelemetry(env, telemetry).catch(() => undefined);
    return json(telemetry, 200, request, env, "public, max-age=15, s-maxage=30");
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to fetch telemetry";
    return json({ error: msg }, 503, request, env);
  }
}

async function handleTelemetryHistory(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const days = Number(url.searchParams.get("days") ?? "90");
  const history = await readEpochHistory(env, Number.isFinite(days) ? days : 90);
  return json({ history }, 200, request, env, "public, max-age=60, s-maxage=120");
}

type PlainSupplyField = "circulating_supply" | "total_supply" | "max_supply";

async function handleSupply(
  request: Request,
  env: Env,
  plainField?: PlainSupplyField,
): Promise<Response> {
  try {
    const supply = await fetchLiveSupply(env);
    if (plainField) {
      return text(supply[plainField], 200, request, env, "public, max-age=30");
    }
    return json(supply, 200, request, env, "public, max-age=30");
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to fetch live supply";
    if (plainField) {
      return text(msg, 503, request, env, "no-store");
    }
    return json({ error: msg }, 503, request, env, "no-store");
  }
}

async function handleMinerStatus(
  addressRaw: string,
  request: Request,
  env: Env,
  fresh = false,
): Promise<Response> {
  const address = normalizeAddress(addressRaw);
  if (!address) return json({ error: "Invalid Ethereum address" }, 400, request, env);

  const cacheHeader = fresh ? "no-store" : "public, max-age=5, s-maxage=10";
  if (!isConfiguredAddress(env.PULSE_TOKEN_ADDRESS)) {
    return json({ address, onChain: null }, 200, request, env, "public, max-age=30, s-maxage=60");
  }

  try {
    const client = createRpcClient(env);
    const tokenAddr = env.PULSE_TOKEN_ADDRESS;

    const [
      balance,
      isMiner,
      minerId,
      genesisEntry,
      estimatedAllocation,
      referralStats,
      chainEpoch,
      startEpochBig,
    ] = await Promise.all([
      client.readContract({
        address: tokenAddr,
        abi: PULSE_TOKEN_ABI,
        functionName: "balanceOf",
        args: [address],
      }),
      client.readContract({
        address: tokenAddr,
        abi: PULSE_TOKEN_ABI,
        functionName: "isMiner",
        args: [address],
      }),
      client.readContract({
        address: tokenAddr,
        abi: PULSE_TOKEN_ABI,
        functionName: "minerIdOf",
        args: [address],
      }),
      client.readContract({
        address: tokenAddr,
        abi: PULSE_TOKEN_ABI,
        functionName: "genesisEntries",
        args: [address],
      }),
      client.readContract({
        address: tokenAddr,
        abi: PULSE_TOKEN_ABI,
        functionName: "previewGenesisAllocation",
        args: [address],
      }),
      client.readContract({
        address: tokenAddr,
        abi: PULSE_TOKEN_ABI,
        functionName: "getReferralStats",
        args: [address],
      }),
      client.readContract({
        address: tokenAddr,
        abi: PULSE_TOKEN_ABI,
        functionName: "currentEpoch",
      }),
      client.readContract({
        address: tokenAddr,
        abi: PULSE_TOKEN_ABI,
        functionName: "miningStartEpoch",
      }),
    ]);
    const nowEpoch = Number(chainEpoch);
    const startEpoch = Number(startEpochBig);

    let minerData: {
      owner: string;
      vaultHash: string;
      lastPulseEpoch: number;
      streak: number;
      pendingBalanceEpoch: number;
      pendingBalanceDelta: string;
      pulsedToday: boolean;
      todayWeight: string;
      todayActiveCount: number;
      todayTotalWeight: string;
      todayFeePool: string;
    } | null = null;

    const unclaimedEpochs: Array<{
      epoch: number;
      emissionReward: string;
      feeReward: string;
    }> = [];

    if (isMiner && minerId > 0n) {
      const [mTuple, todayW, todayEpTuple, feePoolBig] = await Promise.all([
        client.readContract({
          address: tokenAddr,
          abi: PULSE_TOKEN_ABI,
          functionName: "miners",
          args: [minerId],
        }),
        client.readContract({
          address: tokenAddr,
          abi: PULSE_TOKEN_ABI,
          functionName: "userEpochWeight",
          args: [minerId, BigInt(nowEpoch)],
        }),
        client
          .readContract({
            address: tokenAddr,
            abi: PULSE_TOKEN_ABI,
            functionName: "epochs",
            args: [BigInt(nowEpoch)],
          })
          .catch(() => null),
        client
          .readContract({
            address: tokenAddr,
            abi: PULSE_TOKEN_ABI,
            functionName: "carryoverFeePool",
          })
          .catch(() => 0n),
      ]);

      minerData = {
        owner: mTuple[0],
        vaultHash: mTuple[1],
        lastPulseEpoch: Number(mTuple[2]),
        streak: Number(mTuple[3]),
        pendingBalanceEpoch: Number(mTuple[4]),
        pendingBalanceDelta: mTuple[5].toString(),
        pulsedToday: todayW > 0n,
        todayWeight: todayW.toString(),
        todayActiveCount: todayEpTuple ? Number(todayEpTuple[1]) : 0,
        todayTotalWeight: todayEpTuple ? todayEpTuple[3].toString() : "0",
        todayFeePool: feePoolBig.toString(),
      };

      // Gather ALL unclaimed closed epochs from D1 (no 365-day ceiling), plus the recent 30-day
      // overlap, plus any historical range before D1 started indexing (cold/reset D1 or late start)
      // so switchToTrader() can never forfeit older unclaimed rewards.
      const [d1Rows, indexedFromRow] = await Promise.all([
        env.DB.prepare(
          "SELECT epoch FROM miner_epochs WHERE miner_id = ? AND claimed = 0 AND epoch < ? ORDER BY epoch ASC",
        )
          .bind(Number(minerId), nowEpoch)
          .all<{ epoch: number }>(),
        env.DB.prepare("SELECT value FROM indexer_meta WHERE key = ?")
          .bind(INDEXED_FROM_EPOCH_KEY)
          .first<{ value: string }>(),
      ]);

      const d1EpochSet = new Set<number>((d1Rows.results ?? []).map((r) => r.epoch));
      const candidateSet = new Set<number>(d1EpochSet);
      const lastP = Number(mTuple[2]);
      for (const ep of collectRecentClosedEpochs(lastP, nowEpoch, 30)) {
        candidateSet.add(ep);
      }

      const indexedFromEpoch =
        indexedFromRow && /^\d+$/.test(indexedFromRow.value) ? Number(indexedFromRow.value) : null;
      if (indexedFromEpoch === null || (startEpoch > 0 && indexedFromEpoch > startEpoch)) {
        const gapEnd = indexedFromEpoch !== null ? Math.min(lastP, indexedFromEpoch - 1) : lastP;
        for (const ep of collectClosedEpochsInRange(startEpoch, gapEnd, nowEpoch, 30)) {
          candidateSet.add(ep);
        }
      }

      const candidates = Array.from(candidateSet).sort((a, b) => a - b);
      const claimedToReconcile: Array<{ mId: number; ep: number }> = [];
      for (let offset = 0; offset < candidates.length; offset += RPC_CHUNK_SIZE) {
        const chunk = candidates.slice(offset, offset + RPC_CHUNK_SIZE);
        const previews = await Promise.all(
          chunk.map((ep) =>
            client.readContract({
              address: tokenAddr,
              abi: PULSE_TOKEN_ABI,
              functionName: "previewEpochReward",
              args: [minerId, BigInt(ep)],
            }),
          ),
        );

        for (let i = 0; i < chunk.length; i++) {
          const ep = chunk[i];
          const reward = previews[i];
          if (ep === undefined || !reward) continue;
          const [em, fee] = reward;
          if (em > 0n || fee > 0n) {
            unclaimedEpochs.push({
              epoch: ep,
              emissionReward: em.toString(),
              feeReward: fee.toString(),
            });
          } else if (d1EpochSet.has(ep)) {
            claimedToReconcile.push({ mId: Number(minerId), ep });
          }
        }
      }

      const reconcileStmts = buildMarkClaimedStatements(env.DB, claimedToReconcile);
      if (reconcileStmts.length > 0) {
        await env.DB.batch(reconcileStmts).catch(() => undefined);
      }
    }

    const ethDeposited = genesisEntry[1];
    return json(
      {
        address,
        onChain: {
          balance: balance.toString(),
          isMiner,
          minerId: minerId.toString(),
          genesis: {
            vaultHash: genesisEntry[0],
            joined: ethDeposited > 0n,
            ethDeposited: ethDeposited.toString(),
            estimatedAllocation: estimatedAllocation.toString(),
            claimed: genesisEntry[2],
            refunded: genesisEntry[3],
          },
          referral: {
            referrer: referralStats[0],
            genesisInvites: Number(referralStats[1]),
            totalInvites: Number(referralStats[2]),
            earnedPulse: referralStats[3].toString(),
            savedFeePulse: referralStats[4].toString(),
          },
          miner: minerData,
          unclaimedEpochs,
        },
      },
      200,
      request,
      env,
      cacheHeader,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to query miner status";
    return json({ error: msg }, 503, request, env);
  }
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    try {
      const url = new URL(request.url);
      const path = url.pathname;
      const fresh = url.searchParams.get("fresh") === "1";

      if (request.method === "GET" && path === "/api/health") {
        return await withEdgeCache(request, env, ctx, false, () => handleHealth(request, env));
      }
      if (request.method === "GET" && path === "/api/telemetry") {
        return await withEdgeCache(request, env, ctx, false, () => handleTelemetry(request, env));
      }
      if (request.method === "GET" && path === "/api/telemetry/history") {
        return await withEdgeCache(request, env, ctx, false, () =>
          handleTelemetryHistory(request, env),
        );
      }
      if (request.method === "GET" && path === "/api/supply") {
        return await withEdgeCache(request, env, ctx, false, () => handleSupply(request, env));
      }
      if (request.method === "GET" && path === "/api/supply/circulating") {
        return await withEdgeCache(request, env, ctx, false, () =>
          handleSupply(request, env, "circulating_supply"),
        );
      }
      if (request.method === "GET" && path === "/api/supply/total") {
        return await withEdgeCache(request, env, ctx, false, () =>
          handleSupply(request, env, "total_supply"),
        );
      }
      if (request.method === "GET" && path === "/api/supply/max") {
        return await withEdgeCache(request, env, ctx, false, () =>
          handleSupply(request, env, "max_supply"),
        );
      }
      if (request.method === "GET" && path.startsWith("/api/miner/")) {
        let addr: string;
        try {
          addr = decodeURIComponent(path.slice("/api/miner/".length));
        } catch {
          return json({ error: "Malformed address path" }, 400, request, env);
        }
        return await withEdgeCache(request, env, ctx, fresh, () =>
          handleMinerStatus(addr, request, env, fresh),
        );
      }

      return json({ error: "Not found" }, 404, request, env);
    } catch {
      return json({ error: "Internal server error" }, 500, request, env);
    }
  },

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(runIndexerTick(env));
  },
};

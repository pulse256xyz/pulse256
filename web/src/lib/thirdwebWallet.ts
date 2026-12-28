import {
  createThirdwebClient,
  defineChain,
  prepareTransaction,
  sendTransaction,
  type ThirdwebClient,
} from "thirdweb";
import { hasStoredPasskey, inAppWallet, preAuthenticate } from "thirdweb/wallets/in-app";
import type { Hex } from "viem";
import {
  buildThirdwebExportUrl,
  type EmbeddedAuthRequest,
  parseRpcQuantityBigInt,
  THIRDWEB_EMBEDDED_ORIGIN,
  type WalletProvider,
} from "./connectors";

type ThirdwebInAppWallet = ReturnType<typeof inAppWallet>;

let cachedClientId = "";
let cachedClient: ThirdwebClient | null = null;
let activeWallet: ThirdwebInAppWallet | null = null;

function getClient(clientId: string): ThirdwebClient {
  if (!cachedClient || cachedClientId !== clientId) {
    cachedClient = createThirdwebClient({ clientId });
    cachedClientId = clientId;
  }
  return cachedClient;
}

function getPrimaryRpcUrl(rpcUrl: string): string {
  return rpcUrl.split(",")[0]?.trim() || rpcUrl;
}

function getChain(chainId: number, rpcUrl: string) {
  return defineChain({ id: chainId, rpc: getPrimaryRpcUrl(rpcUrl) });
}

function createEmbeddedEip1193Provider(params: {
  wallet: ThirdwebInAppWallet;
  client: ThirdwebClient;
  chainId: number;
  rpcUrl: string;
}): WalletProvider {
  const { wallet, client, chainId, rpcUrl } = params;
  const primaryRpcUrl = getPrimaryRpcUrl(rpcUrl);
  const thirdwebChain = getChain(chainId, primaryRpcUrl);
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  const emit = (event: string, payload: unknown) => {
    const set = listeners.get(event);
    if (!set) return;
    for (const cb of set) cb(payload);
  };

  let cleaned = false;
  const cleanupSubscriptions = () => {
    if (cleaned) return;
    cleaned = true;
    unsubAccount();
    unsubChain();
    unsubDisconnect();
  };

  const unsubAccount = wallet.subscribe("accountChanged", (nextAccount) => {
    emit("accountsChanged", nextAccount?.address ? [nextAccount.address] : []);
  });
  const unsubChain = wallet.subscribe("chainChanged", (nextChain) => {
    if (nextChain?.id) emit("chainChanged", `0x${nextChain.id.toString(16)}`);
  });
  const unsubDisconnect = wallet.subscribe("disconnect", () => {
    if (activeWallet === wallet) activeWallet = null;
    cleanupSubscriptions();
    emit("disconnect", undefined);
  });

  return {
    on(event: string, cb: (...args: unknown[]) => void) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(cb);
    },
    removeListener(event: string, cb: (...args: unknown[]) => void) {
      listeners.get(event)?.delete(cb);
    },
    async disconnect() {
      cleanupSubscriptions();
      try {
        await wallet.disconnect();
      } finally {
        if (activeWallet === wallet) activeWallet = null;
        emit("disconnect", undefined);
      }
    },
    async request(args: { method: string; params?: unknown }) {
      const method = args.method;
      const reqParams = Array.isArray(args.params) ? args.params : [];

      switch (method) {
        case "eth_accounts":
        case "eth_requestAccounts": {
          const account = wallet.getAccount();
          return account ? [account.address] : [];
        }
        case "eth_chainId": {
          const id = wallet.getChain()?.id ?? chainId;
          return `0x${id.toString(16)}`;
        }
        case "wallet_switchEthereumChain":
        case "wallet_addEthereumChain": {
          const targetHex = (reqParams[0] as { chainId?: string } | undefined)?.chainId;
          const targetId = targetHex ? Number.parseInt(targetHex, 16) : chainId;
          const nextChain = targetId === chainId ? thirdwebChain : defineChain({ id: targetId });
          await wallet.switchChain(nextChain);
          emit("chainChanged", `0x${nextChain.id.toString(16)}`);
          return null;
        }
        case "eth_sendTransaction": {
          const account = wallet.getAccount();
          if (!account) throw new Error("Wallet is disconnected.");
          const raw = (reqParams[0] ?? {}) as {
            to?: string;
            data?: Hex;
            value?: unknown;
            gas?: unknown;
            gasPrice?: unknown;
            maxFeePerGas?: unknown;
            maxPriorityFeePerGas?: unknown;
            nonce?: unknown;
          };
          const value = parseRpcQuantityBigInt(raw.value);
          const gas = parseRpcQuantityBigInt(raw.gas);
          const gasPrice = parseRpcQuantityBigInt(raw.gasPrice);
          const maxFeePerGas = parseRpcQuantityBigInt(raw.maxFeePerGas);
          const maxPriorityFeePerGas = parseRpcQuantityBigInt(raw.maxPriorityFeePerGas);
          const nonceBig = parseRpcQuantityBigInt(raw.nonce);

          const tx = prepareTransaction({
            client,
            chain: thirdwebChain,
            to: raw.to as `0x${string}` | undefined,
            data: raw.data,
            ...(value !== undefined ? { value } : {}),
            ...(gas !== undefined ? { gas } : {}),
            ...(gasPrice !== undefined ? { gasPrice } : {}),
            ...(maxFeePerGas !== undefined ? { maxFeePerGas } : {}),
            ...(maxPriorityFeePerGas !== undefined ? { maxPriorityFeePerGas } : {}),
            ...(nonceBig !== undefined ? { nonce: Number(nonceBig) } : {}),
          });
          const result = await sendTransaction({ account, transaction: tx });
          return result.transactionHash;
        }
        case "personal_sign": {
          const account = wallet.getAccount();
          if (!account) throw new Error("Wallet is disconnected.");
          return account.signMessage({ message: { raw: reqParams[0] as Hex } });
        }
        case "eth_signTypedData_v4": {
          const account = wallet.getAccount();
          if (!account) throw new Error("Wallet is disconnected.");
          const typed = typeof reqParams[1] === "string" ? JSON.parse(reqParams[1]) : reqParams[1];
          return account.signTypedData(typed);
        }
        case "wallet_sendCalls":
        case "wallet_getCapabilities":
        case "wallet_getCallsStatus": {
          // Standard single EOA wallet — let callers fall back cleanly to silent sequential EOA writes
          throw { code: -32601, message: "EIP-5792 batching not supported on EOA wallet" };
        }
        default: {
          // Forward read-only JSON-RPC probes (e.g. eth_getCode, eth_blockNumber) directly to our configured RPC
          const res = await fetch(primaryRpcUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: reqParams }),
          });
          const json = (await res.json()) as {
            result?: unknown;
            error?: { code?: number; message?: string };
          };
          if (json.error) throw json.error;
          return json.result;
        }
      }
    },
  } as WalletProvider;
}

export async function hasThirdwebPasskey(clientId: string): Promise<boolean> {
  if (!clientId) return false;
  try {
    return await hasStoredPasskey(getClient(clientId));
  } catch {
    return false;
  }
}

export async function sendThirdwebEmailCode(clientId: string, email: string): Promise<void> {
  const client = getClient(clientId);
  await preAuthenticate({ client, strategy: "email", email: email.trim() });
}

export async function connectThirdwebEmbedded(params: {
  clientId: string;
  chainId: number;
  rpcUrl: string;
  auth: EmbeddedAuthRequest;
  openedWindow?: Window | null;
}): Promise<{ provider: WalletProvider; address: string; chainId: number }> {
  const client = getClient(params.clientId);
  const chain = getChain(params.chainId, params.rpcUrl);
  const wallet = inAppWallet();

  let account: { address: string };
  if (params.auth.strategy === "passkey") {
    const passkeyType =
      params.auth.type ?? ((await hasStoredPasskey(client)) ? "sign-in" : "sign-up");
    account = await wallet.connect({
      client,
      chain,
      strategy: "passkey",
      type: passkeyType,
    });
  } else if (params.auth.strategy === "email") {
    account = await wallet.connect({
      client,
      chain,
      strategy: "email",
      email: params.auth.email.trim(),
      verificationCode: params.auth.verificationCode.trim(),
    });
  } else {
    account = await wallet.connect({
      client,
      chain,
      strategy: params.auth.strategy,
      ...(params.openedWindow ? { openedWindow: params.openedWindow } : {}),
    });
  }

  activeWallet = wallet;
  const provider = createEmbeddedEip1193Provider({
    wallet,
    client,
    chainId: params.chainId,
    rpcUrl: params.rpcUrl,
  });
  return { provider, address: account.address, chainId: params.chainId };
}

export async function autoConnectThirdwebEmbedded(params: {
  clientId: string;
  chainId: number;
  rpcUrl: string;
}): Promise<{ provider: WalletProvider; address: string; chainId: number } | null> {
  const client = getClient(params.clientId);
  const chain = getChain(params.chainId, params.rpcUrl);
  const wallet = inAppWallet();
  try {
    const account = await wallet.autoConnect({ client, chain });
    if (!account?.address) return null;
    activeWallet = wallet;
    const provider = createEmbeddedEip1193Provider({
      wallet,
      client,
      chainId: params.chainId,
      rpcUrl: params.rpcUrl,
    });
    return { provider, address: account.address, chainId: params.chainId };
  } catch {
    return null;
  }
}

export function getThirdwebExportSession(clientId: string): {
  iframeUrl: string;
  origin: string;
  authToken: string;
} | null {
  const authToken = activeWallet?.getAuthToken() ?? null;
  if (!clientId || !authToken) return null;
  return {
    iframeUrl: buildThirdwebExportUrl(clientId),
    origin: THIRDWEB_EMBEDDED_ORIGIN,
    authToken,
  };
}

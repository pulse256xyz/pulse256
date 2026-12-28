# Pulse256 (`$PULSE`)

> **Post-AI / Post-Quantum Human-Pulsed Currency on Base (`8453`)**
> 21,000,000 hard cap · 0% pre-mine · Zero admin keys · 100% Genesis ETH permanently burned LP · Pure `Keccak-256` Hash-Lock

- **Live App & Economy Telemetry:** [https://pulse256.xyz](https://pulse256.xyz)

---

## Live Base Mainnet (`8453`) Contracts (All Verified on BaseScan)

| Contract | Address | Role |
|---|---|---|
| **`PulseToken` (`$PULSE`)** | [`0xEcB8241CCb75fCEE5AFd9115AD9750CD3BaDaBcd`](https://basescan.org/address/0xEcB8241CCb75fCEE5AFd9115AD9750CD3BaDaBcd#code) | Zero-tax ERC-20, Keccak-256 Miner Mode, daily PoW Pulse, 2-step Commit-Reveal Rescue, 1-tier referrals |
| **`ProtocolFeeConverter`** | [`0x4F8eEf1342a9D3DcdFD07a43A14d6386C067579E`](https://basescan.org/address/0x4F8eEf1342a9D3DcdFD07a43A14d6386C067579E#code) | Out-of-band, cooldown-paced, 30-min Uniswap V3 TWAP-guarded PULSE -> ETH protocol fee converter |
| **`GenesisLPBootstrapper`** | [`0x8D18700489995561A73B131FD429c5990c0dcd46`](https://basescan.org/address/0x8D18700489995561A73B131FD429c5990c0dcd46#code) | Pairs 100% of Genesis ETH + 100,000 PULSE into Uniswap V3 LP NFTs permanently burned to `0xdead` |
| **`Treasury` (Immutable)** | [`0x56464fE94cdDf113753068ED65887F4DF8976622`](https://basescan.org/address/0x56464fE94cdDf113753068ED65887F4DF8976622) | Permanently Trader Mode (cannot join Genesis or mine) |

- **Genesis Start:** `Mon Dec 28, 2026 15:00:00 UTC` (`1798470000`, `START_BLOCK 76393239`)
- **Supply Endpoints:** [`/api/supply`](https://pulse256.xyz/api/supply) (JSON) · [`/api/supply/circulating`](https://pulse256.xyz/api/supply/circulating) · [`/api/supply/total`](https://pulse256.xyz/api/supply/total) · [`/api/supply/max`](https://pulse256.xyz/api/supply/max)

---

## How It Works (For Users)

1. **Fair-Launch Genesis (`pulse256.xyz/#genesis`):** 1 deposit per wallet (`0.01-0.10 ETH`), `0%` Miner entry fee, and `0%` dev take. `100,000 PULSE` splits pro-rata to Genesis Miners and `100,000 PULSE` pairs with 100% of raised ETH into permanently burned Uniswap V3 LP (`0xdead`). Reaching `2.0 ETH` starts the final `24h` overflow clock; if `< 2.0 ETH` is raised by Day 7, `refundGenesis()` unlocks instant `100%` ETH refunds on-chain.
2. **Switch to Miner Mode (Keccak-256 Hash-Lock):** Standard Trader transfers carry **0% tax**. Switching into Miner Mode (`switchToMiner`) keeps `$PULSE` visible in your wallet while sealing outgoing transfers behind an off-chain 256-bit secret phrase (`H = keccak256(S)`). Even if your wallet's private key is stolen by phishing, AI, or quantum computing, an attacker cannot transfer or unlock your locked `$PULSE`.
3. **2-Second Daily Human Pulse:** Once per UTC day (`00:00-23:59 UTC`), Miners solve a ~2-second local `Keccak-256` proof in-browser (`pulse(nonce)`) directly on Base to mine the 365-day half-life emission curve (`20.8M` reserve -> `21M` cap) and build a streak up to `2.0x` Hash-Power. Missing a day only resets your streak to `1.0x` (zero slashing; vault stays locked).
4. **2-Step Commit-Reveal Quantum Rescue:** If your wallet key is ever compromised, commit a blinded hash from any clean wallet (`commitRescue`) and reveal secret `S` `2-1800` blocks later (`executeRescue`) to migrate 100% of your balance, unclaimed rewards, streak, and referral history in `O(1)` gas while staying locked in Miner Mode.
5. **1-Tier On-Chain Invite (`?ref=0xAddress`):** Share your link from the top-right wallet drawer. Each Genesis invitee adds `+2` starting streak days (up to `1.50x` on Day 1). Forever post-Genesis, invited wallets pay **4.5%** Miner entry instead of **5%**, and referrers earn **10%** of their switch fees from Protocol's slice (zero inflation).

> **Honest architectural boundary:** Submitting transactions on Base still uses Base's account layer (ECDSA / Passkey smart wallets) until native post-quantum accounts ship (`2027-2029` L1 roadmap). Miner Mode does not make standard liquid Trader wallets quantum-immune — it is an opt-in freeze-in-place vault plus a commit-reveal bridge into future PQ accounts.

---

## Why Hedge Alongside Bitcoin? (BTC vs. `$PULSE`)

Bitcoin uses `SHA-256` for ASIC mining and hashing unused addresses, but spending BTC still relies 100% on `secp256k1` elliptic curves. Pulse256 complements BTC and ETH across three concrete exposure gaps:

| Exposure | Bitcoin (`BTC`) Today | Pulse256 (`$PULSE`) in Miner Mode |
|---|---|---|
| **Long-Exposure Theft** | \~35% of BTC (`>7M BTC` across P2PK, reused addresses, and Taproot key-paths) already expose raw `secp256k1` public keys on-chain. | **0% elliptic-curve exposure.** Miner balances are sealed behind off-chain `Keccak-256(S)` — a stolen wallet key cannot unlock or move them. |
| **Mempool Front-Running** | Even an unused address reveals its raw public key in the \~10-minute mempool on spend. Google Quantum AI + KTH (`arXiv:2612.13694`, Dec 2026) estimate a theoretical 21-second distributed attack reaches **96.6%** on-spend risk. | **2-Step Commit-Reveal Rescue on Day 1:** Step 1 commits a blinded hash bound to your clean wallet; Step 2 reveals `S` `>= 2` blocks later so mempool watchers cannot hijack migration. |
| **Single-Hash & ASIC Monoculture** | Dependent on 2001 Merkle-Damgård `SHA-256` and industrial ASIC hardware. | Uses **`Keccak-256`** (SHA-3 sponge) with lightweight ~2s browser PoW and **zero ASIC dependency**. |

## PQC Landscape (Dec 2026)

| Approach | Primitive | Status | vs. `$PULSE` |
|---|---|---|---|
| **Pulse256 Miner Mode** | Pure `Keccak-256` (SHA-3 sponge; Grover leaves `2^128` security). | **Live on Base today.** | Hold-in-place vault + commit-reveal rescue bridge (`~$0.001` L2 gas, zero fork politics). |
| **Bitcoin Core SHRINCS + BIP-360 / Fireblocks PQB** | `SHA-256` hash-based SHRINCS (\~548B-5.8KB) + P2MR + P-521 tripwire; Fireblocks PQB stopgap (\~$3 GPU, 4,696B script). | **Jan 2027 BIP drafts**; PQB unaudited stopgap. | Confirms hash-based direction over lattices, but still relies on `SHA-256` and contentious L1 activation timelines. |
| **NIST Lattices (`ML-KEM` / `ML-DSA`, `Falcon-512`)** | Structured lattices (`Ring-LWE` / `Module-LWE` / `NTRU`). | Standardized / proposed. | Probed in Anthropic's Nov 2026 Lean-4 lattice papers; Anthropic + CIRG urge diversity beyond lattices alone. |
| **Ethereum `leanSPHINCS` / `leanXMSS`** | Pure hash-based signatures for Ethereum accounts & Lean Consensus. | **Research (`2027` account drafts -> `2028-2029` L1).** | Same hash-only direction; Pulse256 ships a hash-locked vault on Base today while L1 specs mature. |

### Primary Sources (1st-Hand Only)

- [Google Quantum AI & KTH (Dec 8, 2026) — Quantum attacks on ECC within cryptocurrency block times (`arXiv:2612.13694`)](https://arxiv.org/abs/2612.13694) *(theoretical estimate; fault-tolerant hardware does not exist today)*
- [Bitcoin Core Contributors (Dec 7, 2026) — Design for a Bitcoin cryptography upgrade (`Delving Bitcoin #3547`)](https://delvingbitcoin.org/t/design-for-a-bitcoin-cryptography-upgrade/3547)
- [Anthropic Formal Math (Nov 30, 2026) — Lean 4 Lattice Papers](https://github.com/anthropics/formal-math/tree/main/lattices)
- [Anthropic, Apple, Cloudflare, Google, OpenAI (Dec 2, 2026) — Joint Statement on Post-Quantum Cryptography](https://www.anthropic.com/news/joint-statement-post-quantum-cryptography)
- [NSA (Dec 2, 2026) — Immediate Transition to Post-Quantum Cryptography](https://www.nsa.gov/Press-Room/Press-Releases-Statements/Press-Release-View/Article/4662430/nsa-advises-immediate-transition-to-post-quantum-cryptography-to-protect-nation/)
- [CIRG Statement #1 — Assessment of Lattice Cryptography Findings](https://cirg.org/statements/1/)
- [Fireblocks Labs (Dec 1, 2026) — Post-Quantum Bitcoin (`fireblocks-labs/pqb`)](https://github.com/fireblocks-labs/pqb)
- [EthLabs `pqai27`](https://ethereum-magicians.org/t/an-ethlabs-view-on-post-quantum-and-post-ai-timelines-pqai27/30351) · [leanSPHINCS (`sig.golf-dev`)](https://github.com/leanEthereum/sig.golf-dev) · [leanXMSS EVM Verifier](https://github.com/ethereum/leanxmss-evm-verifier)
- [Bitcoin BIP-360 (P2MR Draft)](https://bip360.org) · [Scott Aaronson Blog](https://scottaaronson.blog)

---

## Anti-Bot Economics & Protocol Flywheel

Pulse256 enforces Sybil resistance through on-chain math rather than spoofable browser sensors or KYC servers:

- **95% Hash-Power Pool (`0%` Sybil gain):** Scales strictly linearly with `PULSE × Streak`. Splitting `100,000 PULSE` across `1,000` wallets earns the exact same share as one wallet.
- **5% Equal Human Bonus (negative short-term ROI):** Capped at `<= 0.5%` of `MIN_MINER_HOLD`/day (`<= 0.5 PULSE/wallet/day`), while round-trip entry (`5%` / `4.5%`) + exit (`8%` base) fees cost `~12.1%-12.6%` per wallet — taking `> 25` consecutive days of pulsing just to break even.
- **Self-referral math (strictly net-negative):** Wallet A referring Wallet B pays `4.5%` and rebates `0.45%` (`4.05%` net loss on entry; `7.2%` net on exit).
- **Switch Fee Split (every entry/exit):** **40%** permanently burned (`0xdead`) · **40%** streamed as Real Yield to next active epoch's Miners (anti-JIT) · **20%** Protocol (`10%` Treasury PULSE + `10%` `ProtocolFeeConverter`, or `10%` Referrer + `5%` Treasury + `5%` Converter when referred). Exit fee starts at **8%** and surges linearly up to **20%** if 24h exits exceed 3% of Miner supply.

```text
╔════════════════════════════════════════════════════════════════════════════════╗
║      PULSE256 ($PULSE) · KECCAK-256 HASH-LOCKED PROTOCOL · 21M CAP (BASE)      ║
╚════════════════════════════════════════════════════════════════════════════════╝

                ┌──────────────────────────────┐            ┌────────────────────┐
                │  TRADER MODE (Default)       │ Buy / Sell │ DEX / CEX POOLS    │
                │  • Freely transferable       │◄──────────►│ [100% Genesis ETH  │
                │  • 0 Hash-Power, 0 emissions │   0% Tax   │ auto-LP & burned]  │
                └────────────────────────▲─────┘            └────────────────────┘
                                     1-CLICK
                   [ SWITCH TO MINER ]  │  [ SWITCH TO TRADER ]
        • Requires >= MIN_MINER_HOLD    │  • Requires Secret S (Keccak)
        • Entry Fee: 5% (4.5% ref)      │  • Exit Fee: 8% base (up to 20%)
                                        ▼
           ┌────────────────────────────┴────────────────────────────────────────┐
           │                       SWITCH FEE ROUTER (AUTO-SPLIT)                │
           │   ┌────────────────┐   ┌────────────────────┐   ┌───────────────┐   │
           │   │  40% BURNED    │   │ 40% ACTIVE MINERS  │   │ 20% PROTOCOL  │   │
           │   │ (0xdead, perm) │   │ (Next-Epoch Drip)  │   │ (PULSE + ETH) │   │
           │   └────────▼───────┘   └──────────┬─────────┘   └───────────────┘   │
           └───────────────────────────────────┼─────────────────────────────────┘
                                               │ Real Yield (Anti-JIT)
                                               ▼
  ┌──────────────────────────────────────────────────────────────────────────────┐
  │                 MINER MODE  (AUTOMATIC KECCAK-256 HASH-LOCK)                 │
  │  • PULSE stays in your wallet, outgoing transfers sealed behind Keccak(S)    │
  │  • [AUTO-COMPOUND] mined rewards at 0% fee · Daily 2s on-chain PoW Pulse     │
  │  • 2-step Commit-Reveal Quantum Rescue migrates state in O(1) gas            │
  └──────────────────────────────────────────────────────────────────────────────┘
```

---

## Security & 13-Vector Threat Model

| # | Threat / Risk | Protocol Defense |
|---|---|---|
| **1** | **AI / Quantum ECDSA & Lattice Attacks** | Miner Mode seals balances behind pure **`Keccak-256`** (`H = keccak256(S)`), leaving 128-bit Grover security with zero algebraic/lattice structure. |
| **2** | **Mempool Front-Running & Dusting on Rescue** | 2-step `commitRescue` -> `executeRescue` (`2-1800` blocks later) binds `S` to `newAddr`; pre-existing Trader dust pays standard entry fee instead of reverting. |
| **3** | **Fee Bypass via Self-Rescue** | `executeRescue` strictly preserves `isMiner[newAddr] = true`, requires a fresh `newVaultHash`, and applies standard entry fee to any pre-existing Trader balance. |
| **4** | **Permanent Self-Lockout (Lost Secret `S`)** | PWA enforces backup copy/download + interactive verification check before `switchToMiner`, `joinGenesis`, or `executeRescue`. |
| **5** | **Genesis Sweep, Monopoly & LP Griefing** | 1 deposit/wallet (`0.01-0.10 ETH`), `2.0 ETH` target -> `24h` overflow, Day-7 automatic `100%` ETH refund if unmet; `GenesisLPBootstrapper` burns 100% LP to `0xdead` and defeats 4-tier WETH-wall griefing. |
| **6** | **Sybil & Self-Referral Farms** | `MIN_MINER_HOLD` floor (`max(100 PULSE, totalSupply / 100_000)`), 95% linear Hash-Power pool, capped 5% Human Bonus (`>25d` fee breakeven), strictly net-negative self-referrals. |
| **7** | **Entry-Fee Bypass & Mid-Epoch Pulse-and-Dump** | All 4 entry paths enforce unified `entryFeeBpsFor()` and defer added balance to next UTC day; `switchToTrader()` exits 100%, auto-claims closed past epochs before exit tax, and cancels open epoch weight. |
| **8** | **Mempool JIT Switch-Fee Sniping** | 40% switch-fee Real Yield accrues strictly into `currentEpochFeeAccrual` for strictly later active epochs. |
| **9** | **Dormant Miner Weight Drift** | Finalized `O(1)` per-epoch accounting: zero-active days emit `0` PULSE and carry fees forward cleanly. |
| **10** | **Panic Bank-Run Spirals** | Dynamic exit tax (`8% -> 20%`, 24h linear cooldown) permanently burns 40% and streams 40% to remaining active miners. |
| **11** | **Server Outage / Censorship** | 100% on-chain `pulse(nonce)` with zero admin keys or attestation servers — mining stays alive even if the site goes offline. |
| **12** | **MEV Sandwiching & Dev-Dump Optics** | Immutable Trader-only Treasury + cooldown-paced, `<= 0.25%` pool-depth-capped, 30-min Uniswap V3 TWAP-guarded `ProtocolFeeConverter`. |
| **13** | **DEX / CEX Tax Breakage & Reentrancy** | 0% Trader-to-Trader transfer tax + `ReentrancyGuardTransient` + Checks-Effects-Interactions throughout. |

---

## For Developers & Auditors

### Codebase Layout
- `contracts/` — Immutable Solidity `0.8.34` contracts (`PulseToken.sol`, `GenesisLPBootstrapper.sol`, `ProtocolFeeConverter.sol`), Foundry unit/fuzz/invariant suites, and real Base Mainnet Uniswap V3 fork tests (`BaseForkTest`).
- `worker/` — Read-only Cloudflare Worker + D1 telemetry/history indexer, multi-RPC fallback client (`BASE_RPC_PRIMARY_URL` + `BASE_RPC_URL`), edge-cached API, and CoinGecko/CMC `/api/supply*` feeds. Zero signing keys.
- `web/` — React 19 + Vite + Tailwind v4 PWA (`Home` / `Pulse` / `Economy`), client-side `Keccak-256` PoW solver, WebAuthn PRF optional local vault backup, and multi-wallet EIP-6963 / Thirdweb / WalletConnect onboarding.

### Quickstart

**Prerequisites:** [Bun](https://bun.sh) `>= 1.2` and [Foundry](https://book.getfoundry.sh) (`forge`, `anvil`, `cast`).

```bash
# 1. Clone & install
git clone --recurse-submodules https://github.com/pulse256xyz/pulse256.git
cd pulse256
bun install

# 2. Run full test suite (Solidity unit/fuzz/invariant + Worker D1 + Frontend crypto/math)
bun run test

# 3. Run real Base Mainnet Uniswap V3 fork tests (LP NFT burn, anti-griefing, 30m TWAP flush)
cd contracts && BASE_RPC_URL=https://base-rpc.publicnode.com forge test --match-contract BaseForkTest -vv && cd ..

# 4. Typecheck (tsgo), lint/format (Biome), and production build
bun run typecheck
bun run lint
bun run build
```

### Run Local Dev Stack
```bash
# Terminal 1 — Optional local Anvil chain + mock Uniswap V3 contracts
anvil --chain-id 31337
cd contracts && forge script script/DeployLocalAnvil.s.sol:DeployLocalAnvil \
  --rpc-url http://127.0.0.1:8545 --broadcast

# Terminal 2 — Read-only Cloudflare Worker + local D1 (http://127.0.0.1:8787)
bun --cwd worker db:migrate:local
bun run dev:worker

# Terminal 3 — Vite PWA frontend (http://localhost:5173)
bun run dev:web
```
Set optional `web/.env.local` overrides (`VITE_CHAIN_ID`, `VITE_RPC_URL`, `VITE_PULSE_TOKEN_ADDRESS`, `VITE_FEE_CONVERTER_ADDRESS`, `VITE_API_BASE`, `VITE_THIRDWEB_CLIENT_ID`) when pointing `dev:web` at local Anvil or Base Sepolia.

## License

[MIT](./LICENSE)

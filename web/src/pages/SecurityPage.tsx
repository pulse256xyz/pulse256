import { memo, useState } from "react";
import { TuiButton } from "../components/TuiAction";
import { TuiCollapse } from "../components/TuiCollapse";
import { ArrowUpRightIcon, HashIcon, LockIcon, ShieldIcon } from "../components/TuiIcons";

const BTC_COMPARISON = [
  {
    vector: "LONG-EXPOSURE THEFT",
    Icon: LockIcon,
    btcTag: "~35% BTC EXPOSED",
    btcNote: ">7M BTC already expose raw secp256k1 public keys on-chain (P2PK, reused, Taproot).",
    pulseTag: "0% ECDSA EXPOSURE",
    pulseNote:
      "Miner PULSE stays sealed behind off-chain Keccak-256(S) — stolen wallet keys cannot move it.",
  },
  {
    vector: "MEMPOOL FRONT-RUNNING",
    Icon: ShieldIcon,
    btcTag: "21S ATTACK · 96.6%",
    btcNote:
      "Even fresh BTC addresses leak keys in the ~10m mempool; Google+KTH (Dec 2026) estimate a 21s distributed attack hits 96.6% on-spend risk.",
    pulseTag: "2-BLOCK COMMIT-REVEAL",
    pulseNote:
      "Step 1 blinds Secret S to your new wallet; Step 2 migrates 100% intact with zero mempool hijack.",
  },
  {
    vector: "HASH & MINING LAYER",
    Icon: HashIcon,
    btcTag: "SHA-256 + ASICS",
    btcNote: "100% reliant on 2001 Merkle-Damgård SHA-256 and industrial ASIC monoculture.",
    pulseTag: "KECCAK-256 + HUMAN",
    pulseNote:
      "Distinct SHA-3 sponge family with ~2s browser PoW check-ins and zero ASIC dependency.",
  },
] as const;

const PQC_LANDSCAPE = [
  {
    name: "PULSE256 ($PULSE)",
    meter: "██████████",
    status: "LIVE ON BASE",
    highlight: true,
    spec: "Pure Keccak-256 · ~$0.001 L2 gas · public mempool · hold-in-place bunker (no forks, no address-hopping).",
  },
  {
    name: "BTC SHRINCS / BIP-360",
    meter: "████░░░░░░",
    status: "2027 DRAFTS",
    highlight: false,
    spec: "Core devs' Dec 2026 design picks SHA-256 hash-based SHRINCS (Jan 2027 drafts); Fireblocks PQB stopgap costs ~$3 GPU & 4.7KB.",
  },
  {
    name: "LATTICE PQC (ML-DSA)",
    meter: "██████░░░░",
    status: "LATTICE FAMILY",
    highlight: false,
    spec: "Structured lattices (incl. Solana Falcon-512) — the exact math family Anthropic probed in Nov 2026.",
  },
  {
    name: "ETH leanSPHINCS / XMSS",
    meter: "███░░░░░░░",
    status: "2027-2029 R&D",
    highlight: false,
    spec: "Pure hash-based Ethereum roadmap (pqai27 accounts \uea9c Dec 2028/2029 L1 Lean Consensus). Same hash-only thesis, shipped today.",
  },
] as const;

const CORE_THREATS = [
  [
    "01",
    "AI / Quantum ECDSA & Lattice Breaks",
    "Pure Keccak-256 hash lock (zero algebraic/lattice structure; Grover leaves 128-bit security).",
  ],
  [
    "02",
    "Mempool Hijack & 1-Wei Dusting",
    "Dust-proof 2-step Commit-Reveal Rescue (2-1,800 blocks, pre-simulated before broadcast).",
  ],
  [
    "03",
    "Fee Bypass via Self-Rescue",
    "Rescue requires a non-Miner destination, keeps Miner Mode active, and charges 5% on pre-existing balance.",
  ],
  [
    "04",
    "Self-Lockout (Lost Secret S)",
    "Enforced Passkey PRF encrypted backup + interactive 3-token verification quiz before sealing.",
  ],
] as const;

const EXTRA_THREATS = [
  [
    "05",
    "Genesis Bot Sweep & Pool Griefing",
    "0.01-0.1 ETH capped ticket (1/wallet), 2 ETH target \uea9c 24h overflow or Day-7 100% refund, 4-tier grief-proof burned LP.",
  ],
  [
    "06",
    "Zero-Balance & Sybil Bot Farms",
    "Min hold >= 100 PULSE; 95% pool is strictly linear (0% Sybil gain); 5% bonus capped <= 0.5 PULSE/day (>26d ROI).",
  ],
  [
    "07",
    "Mid-Epoch Pulse-and-Dump",
    "Incoming Miner transfers deduct 5% and defer weight to next UTC day; exiting cancels today's open weight.",
  ],
  [
    "08",
    "JIT / Flash-Loan Fee Sniping",
    "40% Real Fee Yield collected in Epoch E rolls forward strictly to later active epochs.",
  ],
  [
    "09",
    "Dormant Weight Drift",
    "O(1) per-epoch accounting with Zero-Active Guard: zero-active days mint 0 PULSE.",
  ],
  [
    "10",
    "Panic Bank-Run Spirals",
    "Exit fee surges linearly from 8% \uea9c 20% when rolling 24h exits exceed 3% of Miner supply (40% burned, 40% to Miners).",
  ],
  [
    "11",
    "Server Outage / Censorship",
    "100% on-chain pulse(nonce) with zero admin keys or attestation servers — works directly on Base forever.",
  ],
  [
    "12",
    "MEV Sandwich & Dev-Dump Optics",
    "Treasury locked to Trader Mode; 10% converts via capped (<=0.25% depth) 30-min TWAP ProtocolFeeConverter.",
  ],
  [
    "13",
    "DEX / CEX Tax Breakage",
    "Trader-to-Trader transfers carry strictly 0% tax, protected by ReentrancyGuardTransient.",
  ],
] as const;

const SOURCES = [
  {
    tag: "GOOGLE+KTH",
    label: "arXiv:2612.13694 (Dec 8, 2026) — 21s Distributed ECDSA Mempool Attacks",
    href: "https://arxiv.org/abs/2612.13694",
  },
  {
    tag: "BTC CORE",
    label: "Delving Bitcoin (Dec 7, 2026) — SHRINCS Hash-Based Upgrade Design",
    href: "https://delvingbitcoin.org/t/design-for-a-bitcoin-cryptography-upgrade/3547",
  },
  {
    tag: "ANTHROPIC",
    label: "Formal Math (Nov 30, 2026) — Lean-4 Lattice Quantum Attacks",
    href: "https://github.com/anthropics/formal-math/tree/main/lattices",
  },
  {
    tag: "JOINT PQC",
    label: "Anthropic, Apple, Cloudflare, Google, OpenAI (Dec 2, 2026)",
    href: "https://www.anthropic.com/news/joint-statement-post-quantum-cryptography",
  },
  {
    tag: "NSA",
    label: "Immediate Transition to Post-Quantum Cryptography (Dec 2, 2026)",
    href: "https://www.nsa.gov/Press-Room/Press-Releases-Statements/Press-Release-View/Article/4662430/nsa-advises-immediate-transition-to-post-quantum-cryptography-to-protect-nation/",
  },
  {
    tag: "CIRG",
    label: "Initial Assessment of Anthropic's Lattice Findings",
    href: "https://cirg.org/statements/1/",
  },
  {
    tag: "ETHEREUM",
    label: "EthLabs pqai27 & Lean Consensus Hash-Based PQ Roadmap (2027-2029)",
    href: "https://ethereum-magicians.org/t/an-ethlabs-view-on-post-quantum-and-post-ai-timelines-pqai27/30351",
  },
  {
    tag: "FIREBLOCKS",
    label: "Post-Quantum Bitcoin (PQB) — Open-Source Benchmark Repo",
    href: "https://github.com/fireblocks-labs/pqb",
  },
  {
    tag: "BITCOIN",
    label: "BIP-360 — Pay-to-Merkle-Root (P2MR) Draft Specification",
    href: "https://bip360.org/",
  },
  {
    tag: "AARONSON",
    label: "Shtetl-Optimized — Quantum & Cryptographic Foundations",
    href: "https://scottaaronson.blog",
  },
] as const;

const FAQS = [
  {
    q: "How does Miner Mode protect PULSE if AI or quantum breaks wallet keys?",
    a: "Standard wallets rely on elliptic curves (secp256k1 / P-256) that Shor's algorithm or a math breakthrough can solve. Miner Mode seals your PULSE behind an off-chain Keccak-256 preimage S (H = keccak256(S)) with zero algebraic or lattice structure. Even if your wallet key is stolen tomorrow, nobody can transfer or exit your Miner PULSE without S.",
  },
  {
    q: "If my wallet IS hacked, how do I recover without panicked address-hopping?",
    a: "Your PULSE stays frozen in place at your current address. Whenever you're ready, connect any non-Miner wallet (classical or future PQ account) and run 2-step Quantum Rescue: commit a blinded hash in Step 1, then reveal S 2-1,800 blocks later in Step 2. 100% of your PULSE, unclaimed rewards, and Streak migrate in O(1) gas — dust-proof and front-run-proof.",
  },
  {
    q: "What is the 2-second Human Pulse? What if I miss a day?",
    a: "Once per UTC day (00:00-23:59 UTC), tap [ PULSE ] to run a ~2s local Keccak-256 PoW right in your browser and submit pulse(nonce) directly on Base — zero servers, zero biometrics, zero admin keys. Missing a day never slashes you: your node simply pauses (DORMANT, earning 0 that day) and Streak resets to 1.0x while your PULSE stays 100% Hash-Locked.",
  },
  {
    q: "Does the 2.0x Streak Bonus print coins past 21,000,000?",
    a: "No. The 21,000,000 cap is immutable. Each consecutive UTC day raises your share weight by +0.05x (1.00x \uea9c 2.00x on Day 21), shifting more of the same fixed daily emission budget to consistent miners.",
  },
  {
    q: "Why are there Switch Fees, and do DEX trades pay tax?",
    a: "Trader-to-Trader transfers and DEX trades pay strictly 0% tax. Only mode switching pays a commitment fee in $PULSE: 5% entering Miner Mode (4.5% via a 1-tier ?ref= invite), and 8% base exiting (surging up to 20% during bank-runs > 3% daily exits). Every fee splits automatically: 40% burned forever, 40% streamed as Real Fee Yield to active Miners, 20% Protocol (half — 10% — paid to an active 1-tier referrer, zero inflation).",
  },
  {
    q: "How does Pulse256 stop bot farms and self-referral loops without KYC?",
    a: "Pure on-chain math: 95% of emissions scale linearly with PULSE × Streak (splitting 100k PULSE across 1,000 wallets yields 0% extra share). The 5% Equal Human Bonus is hard-capped at <= 0.5 PULSE/wallet/day (> 26d ROI vs ~12.6 PULSE round-trip fees). Referrals are strictly 1-tier and unexploitable: self-referring still burns 4.05% net on entry (4.5% fee minus 0.45% rebate) and 7.2% net on exit.",
  },
] as const;

export const SecurityPage = memo(function SecurityPage() {
  const [showAllThreats, setShowAllThreats] = useState(false);
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  return (
    <div className="space-y-14 sm:space-y-16">
      {/* 1. Bitcoin vs $PULSE Miner Mode */}
      <section className="space-y-5">
        <div className="space-y-1">
          <h2 className="text-lg font-extrabold tracking-tight text-[var(--fg)] sm:text-2xl">
            BITCOIN VS. <span className="text-[var(--accent)]">$PULSE MINER MODE</span>
          </h2>
          <p className="text-xs text-[var(--fg-muted)]">
            Complementary cryptographic hedge — zero secp256k1 spend path, zero SHA-256 monoculture.
          </p>
        </div>

        <div className="divide-y divide-[var(--line)] border-y border-[var(--line)]">
          {BTC_COMPARISON.map(({ vector, Icon, btcTag, btcNote, pulseTag, pulseNote }) => (
            <div key={vector} className="grid gap-4 py-5 sm:grid-cols-12 sm:items-start sm:gap-6">
              <div className="flex min-h-6 items-center gap-2.5 sm:col-span-3">
                <Icon className="h-[18px] w-[18px] text-[var(--accent)]" />
                <span className="text-xs font-extrabold tracking-wider text-[var(--fg)]">
                  {vector}
                </span>
              </div>

              <div className="space-y-1.5 sm:col-span-4">
                <div className="flex min-h-6 items-center">
                  <span className="inline-block border border-[var(--line-strong)] px-2 py-0.5 text-[10px] font-bold tracking-wider text-[var(--fg-muted)]">
                    BTC · {btcTag}
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-[var(--fg-muted)]">{btcNote}</p>
              </div>

              <div className="space-y-1.5 sm:col-span-5">
                <div className="flex min-h-6 items-center">
                  <span className="inline-block border border-[var(--accent)]/50 bg-[var(--accent-dim)] px-2 py-0.5 text-[10px] font-bold tracking-wider text-[var(--accent)]">
                    $PULSE · {pulseTag}
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-[var(--fg)]">{pulseNote}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 2. PQC Landscape — strict 3-column alignment across all 4 rows */}
      <section className="space-y-5">
        <div className="space-y-1">
          <h2 className="text-lg font-extrabold tracking-tight text-[var(--fg)] sm:text-2xl">
            PQC LANDSCAPE · <span className="text-[var(--accent)]">LIVE TODAY VS 2027-2029</span>
          </h2>
          <p className="text-xs text-[var(--fg-muted)]">
            Hold-in-place hash bunker on Base today — no panicked address-hopping, no lattice bets.
          </p>
        </div>

        <div className="divide-y divide-[var(--line)] border-y border-[var(--line)]">
          {PQC_LANDSCAPE.map((row) => (
            <div
              key={row.name}
              className={`grid gap-2.5 px-3 py-4 sm:grid-cols-[minmax(0,14.5rem)_14.5rem_1fr] sm:items-baseline sm:gap-5 sm:px-4 ${
                row.highlight ? "bg-[var(--accent-dim)]/40" : ""
              }`}
            >
              <div
                className={`text-xs font-extrabold tracking-wide ${
                  row.highlight ? "text-[var(--accent)]" : "text-[var(--fg)]"
                }`}
              >
                {row.name}
              </div>

              <div className="flex items-center gap-2.5 text-[11px]">
                <span
                  aria-hidden="true"
                  className={`shrink-0 tracking-tight ${
                    row.highlight ? "text-[var(--accent)]" : "text-[var(--fg-muted)]"
                  }`}
                >
                  {row.meter}
                </span>
                <span
                  className={`shrink-0 font-bold ${
                    row.highlight ? "text-[var(--accent)]" : "text-[var(--fg-muted)]"
                  }`}
                >
                  {row.status}
                </span>
              </div>

              <p className="text-xs leading-relaxed text-[var(--fg-muted)]">{row.spec}</p>
            </div>
          ))}
        </div>
      </section>

      {/* 3. Hardened Threat Model (13 Attack Vectors — smooth collapse for vectors 05-13) */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-extrabold tracking-tight text-[var(--fg)] sm:text-2xl">
            HARDENED THREAT MODEL · <span className="text-[var(--accent)]">13 VECTORS</span>
          </h2>
          <span className="text-[11px] text-[var(--fg-muted)]">
            {showAllThreats ? "SHOWING 13 / 13" : "CORE 4 / 13"}
          </span>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          {CORE_THREATS.map(([num, title, defense]) => (
            <div
              key={num}
              className="flex gap-3 border border-[var(--line)] bg-[var(--surface)] p-4"
            >
              <span className="shrink-0 text-xs font-extrabold text-[var(--accent)]">{num}</span>
              <div className="min-w-0 space-y-1">
                <div className="text-xs font-bold text-[var(--fg)]">{title}</div>
                <p className="text-[11px] leading-relaxed text-[var(--fg-muted)]">{defense}</p>
              </div>
            </div>
          ))}
        </div>

        <TuiCollapse open={showAllThreats}>
          <div className="grid gap-3 pt-1 sm:grid-cols-2">
            {EXTRA_THREATS.map(([num, title, defense]) => (
              <div
                key={num}
                className="flex gap-3 border border-[var(--line)] bg-[var(--surface)] p-4"
              >
                <span className="shrink-0 text-xs font-extrabold text-[var(--accent)]">{num}</span>
                <div className="min-w-0 space-y-1">
                  <div className="text-xs font-bold text-[var(--fg)]">{title}</div>
                  <p className="text-[11px] leading-relaxed text-[var(--fg-muted)]">{defense}</p>
                </div>
              </div>
            ))}
          </div>
        </TuiCollapse>

        <TuiButton
          variant="subtle"
          onClick={() => setShowAllThreats((v) => !v)}
          className="-ml-2 px-2 text-xs"
        >
          {showAllThreats ? "COLLAPSE TO CORE 4" : "EXPAND ALL 13 VECTORS (+9)"}
        </TuiButton>
      </section>

      {/* 4. Primary 1st-Hand Cryptographic Sources */}
      <section className="space-y-4 border-t border-[var(--line)] pt-10">
        <h2 className="text-lg font-extrabold tracking-tight text-[var(--fg)] sm:text-2xl">
          PRIMARY <span className="text-[var(--accent)]">SOURCES</span>
        </h2>
        <ul className="grid gap-2.5 sm:grid-cols-2">
          {SOURCES.map((src) => (
            <li key={src.href}>
              <a
                href={src.href}
                target="_blank"
                rel="noreferrer"
                className="group flex items-start justify-between gap-2.5 border border-[var(--line)] px-3.5 py-3 text-xs transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-dim)]"
              >
                <span className="flex min-w-0 items-baseline gap-2.5">
                  <span className="shrink-0 font-bold text-[var(--accent)]">[{src.tag}]</span>
                  <span className="min-w-0 leading-snug text-[var(--fg-muted)] group-hover:text-[var(--fg)]">
                    {src.label}
                  </span>
                </span>
                <ArrowUpRightIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--fg-muted)] transition-colors group-hover:text-[var(--accent)]" />
              </a>
            </li>
          ))}
        </ul>
      </section>

      {/* 5. Concise FAQ Accordion with smooth grid collapse transition */}
      <section className="space-y-4 border-t border-[var(--line)] pt-10">
        <h2 className="text-lg font-extrabold tracking-tight text-[var(--fg)] sm:text-2xl">
          FREQUENTLY ASKED <span className="text-[var(--accent)]">QUESTIONS</span>
        </h2>
        <div className="divide-y divide-[var(--line)] border-y border-[var(--line)]">
          {FAQS.map((item, idx) => {
            const expanded = openFaq === idx;
            return (
              <div key={item.q}>
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setOpenFaq(expanded ? null : idx)}
                  className="group flex w-full cursor-pointer items-baseline justify-between gap-4 py-4 text-left text-xs font-bold leading-relaxed text-[var(--fg)] transition-colors hover:text-[var(--accent)] sm:text-sm"
                >
                  <span>{item.q}</span>
                  <span aria-hidden="true" className="shrink-0 font-bold text-[var(--accent)]">
                    {expanded ? "[-]" : "[+]"}
                  </span>
                </button>
                <TuiCollapse open={expanded}>
                  <p className="max-w-3xl pb-5 pr-4 text-xs leading-relaxed text-[var(--fg-muted)]">
                    {item.a}
                  </p>
                </TuiCollapse>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
});

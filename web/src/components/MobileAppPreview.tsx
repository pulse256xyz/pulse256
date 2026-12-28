import { GREEN_ESCAPE_PULSE_LINES } from "./TerminalBoot";
import {
  DataIcon,
  FingerprintIcon,
  HomeIcon,
  InfoIcon,
  MinerIcon,
  PulseIcon,
  SwapIcon,
} from "./TuiIcons";

const PREVIEW_STREAK_DAYS = Array.from({ length: 21 }, (_, i) => i + 1);

/**
 * Desktop-only tall monochrome iPhone Pro PWA preview mirroring real /pulse Miner UI 1:1
 * (exact copy, dividers, icons, mode-rule row, compact borderless Fingerprint PulsePad,
 * Unclaimed breakdown with InfoIcon, and seamless text-highlighted bottom bar).
 */
export function MobileAppPreview() {
  return (
    <div aria-hidden="true" className="relative hidden shrink-0 select-none md:block">
      {/* Monochrome iPhone Pro chassis (256x536 outer -> true tall 19.5:9 aspect ratio) */}
      <div className="relative w-[256px] rounded-[40px] border border-[var(--line-strong)] bg-[#020403] p-2 shadow-[0_20px_56px_rgba(0,0,0,0.82)]">
        {/* Hardware side button accents */}
        <span className="absolute top-24 -left-[3px] h-7 w-[2px] rounded-l bg-[var(--line-strong)]" />
        <span className="absolute top-36 -left-[3px] h-11 w-[2px] rounded-l bg-[var(--line-strong)]" />
        <span className="absolute top-50 -left-[3px] h-11 w-[2px] rounded-l bg-[var(--line-strong)]" />
        <span className="absolute top-36 -right-[3px] h-16 w-[2px] rounded-r bg-[var(--line-strong)]" />

        {/* Inner full-height iOS PWA viewport (~240x520) */}
        <div className="relative flex h-[520px] flex-col overflow-hidden rounded-[32px] border border-[var(--line)] bg-[var(--bg)] text-left font-mono">
          {/* iOS status bar + Dynamic Island */}
          <div className="flex shrink-0 items-center justify-between px-5 pt-3 pb-2 text-[9px] font-bold tracking-wider text-[var(--fg-muted)] tabular-nums">
            <span>9:41</span>
            <span className="h-4 w-16 rounded-full bg-black ring-1 ring-[var(--line)]" />
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-2 w-3 border border-[var(--fg-muted)]/70 p-[1px]">
                <span className="block h-full w-4/5 bg-[var(--fg)]" />
              </span>
            </span>
          </div>

          {/* Authentic green 4-shade PULSE header bar (matches Layout.tsx .tui-brand-ascii) */}
          <div className="flex shrink-0 items-center justify-between border-b border-[var(--line)] px-3 py-2">
            <div className="tui-brand-ascii inline-flex shrink-0 items-center">
              <pre className='m-0 text-[2.6px] leading-none font-normal whitespace-pre [font-feature-settings:"calt"_0,"liga"_0]'>
                {GREEN_ESCAPE_PULSE_LINES.map((row) => (
                  <span key={row.id} className="block">
                    {row.segments.map((seg) =>
                      seg.tone ? (
                        <span key={seg.id} className={`tui-tone-${seg.tone}`}>
                          {seg.text}
                        </span>
                      ) : (
                        seg.text
                      ),
                    )}
                  </span>
                ))}
              </pre>
            </div>
            <span className="inline-flex items-center gap-1 text-[8px] font-bold text-[var(--fg)] tabular-nums">
              <span className="text-[var(--fg-muted)]">[</span>
              <span className="h-1 w-1 bg-[var(--accent)]" />
              <span>0x7a4...91c</span>
              <span className="text-[var(--fg-muted)]">]</span>
            </span>
          </div>

          {/* Exact 1:1 /pulse Miner workspace (mirrors PulseAppPage.tsx) */}
          <div className="flex flex-1 flex-col justify-between px-3 py-2.5">
            {/* Exact UTC Date + Reset row (PulseAppPage.tsx:749-756) */}
            <div className="flex items-center justify-between text-[8px] tracking-wider tabular-nums">
              <strong className="text-[var(--accent)]">UTC DEC 18, 2026</strong>
              <span className="text-[var(--fg-muted)]">RESET 14:18:55</span>
            </div>

            {/* Exact Mode Switcher (PulseAppPage.tsx:793-838) */}
            <div className="grid grid-cols-2 divide-x divide-[var(--line-strong)] border border-[var(--line-strong)] bg-[var(--surface)] text-center text-[8px] font-bold tracking-wider">
              <div className="flex items-center justify-center gap-1 py-1.5 text-[var(--fg-muted)]">
                <span>[</span>
                <SwapIcon className="h-3 w-3 text-[10px]" />
                <span>TRADER</span>
                <span>]</span>
              </div>
              <div className="flex items-center justify-center gap-1 border-b-2 border-b-[var(--accent)] bg-[var(--accent-dim)] py-1.5 text-[var(--accent)]">
                <span>[</span>
                <MinerIcon className="h-3 w-3 text-[9px]" />
                <span>MINER</span>
                <span className="inline-block h-1.5 w-1.5 shrink-0 bg-[var(--accent)]" />
                <span>]</span>
              </div>
            </div>

            {/* Exact Mode Rule + Switch Action row (PulseAppPage.tsx:841-861) */}
            <div className="flex flex-wrap items-center justify-between gap-1 border-b border-[var(--line)] pb-2 text-[7px] text-[var(--fg-muted)]">
              <span>Mines daily · locked from trading.</span>
              <span className="border border-[var(--line-strong)] px-1.5 py-0.5 text-[7px] font-bold tracking-wider text-[var(--fg)]">
                [ SWITCH TO TRADER ]
              </span>
            </div>

            {/* Exact 2x2 Miner HUD (PulseAppPage.tsx:965-1024 — bottom border only) */}
            <div className="grid grid-cols-2 gap-1.5 border-b border-[var(--line)] pb-2 tabular-nums">
              <div>
                <div className="text-[7px] text-[var(--fg-muted)]">STATUS</div>
                <div className="text-[9px] font-extrabold text-[var(--accent)]">NOT PULSED</div>
              </div>
              <div className="text-right">
                <div className="text-[7px] text-[var(--fg-muted)]">STREAK</div>
                <div className="text-[9px] font-extrabold text-[var(--fg)]">1.50x (11/21)</div>
              </div>
              <div>
                <div className="text-[7px] text-[var(--fg-muted)]">MINER BALANCE</div>
                <div className="text-[9px] font-extrabold text-[var(--fg)]">8.27K PULSE</div>
              </div>
              <div className="text-right">
                <div className="text-[7px] text-[var(--fg-muted)]">HASH-POWER</div>
                <div className="text-[9px] font-extrabold text-[var(--fg)]">12.4K PULSE</div>
              </div>
            </div>

            {/* Exact 21-day Streak bar (PulseAppPage.tsx:1027-1042) */}
            <div className="space-y-1">
              <div className="flex justify-between text-[7px] text-[var(--fg-muted)]">
                <span>DAY 1 · 1.00x</span>
                <span>DAY 21 · 2.00x</span>
              </div>
              <div className="grid grid-cols-21 gap-[2px]">
                {PREVIEW_STREAK_DAYS.map((day) => (
                  <span
                    key={day}
                    className={`h-1 ${day <= 11 ? "bg-[var(--accent)]" : "bg-[var(--line)]"}`}
                  />
                ))}
              </div>
            </div>

            {/* Exact Compact Borderless Fingerprint PulsePad (matches PulsePad.tsx 1:1) */}
            <div className="flex flex-col items-center gap-1 border border-[var(--accent)] bg-[var(--accent-dim)] px-3 py-2 text-center">
              <FingerprintIcon className="h-7 w-7 text-[var(--accent)]" />
              <div className="flex flex-col items-center gap-0.5">
                <div className="text-[9px] leading-none font-extrabold tracking-[0.1em] text-[var(--accent)]">
                  [ PULSE TO MINE ]
                </div>
                <div className="text-[7px] leading-tight text-[var(--fg-muted)]">
                  1 tap/UTC day · ~2s Keccak-256
                </div>
              </div>
            </div>

            {/* Exact Unclaimed Rewards + 0% Compound card (PulseAppPage.tsx:1064-1145) */}
            <div className="space-y-1.5 border border-[var(--line)] bg-[var(--surface)] p-2">
              <div className="flex items-center justify-between text-[8px] font-extrabold tabular-nums">
                <span className="inline-flex items-center gap-1 text-[var(--fg)]">
                  <span>UNCLAIMED</span>
                  <InfoIcon className="h-2.5 w-2.5 text-[var(--fg-muted)]" />
                </span>
                <span className="text-[var(--accent)]">382 PULSE</span>
              </div>
              <div className="flex justify-between text-[7px] text-[var(--fg-muted)] tabular-nums">
                <span>EMIT 340 PULSE</span>
                <span>FEE 42 PULSE</span>
                <span>2D</span>
              </div>
              <div className="border border-[var(--accent)] bg-[var(--accent-dim)] py-1 text-center text-[7px] font-bold tracking-wider text-[var(--accent)]">
                [ CLAIM &amp; COMPOUND · 0% FEE ]
              </div>
            </div>
          </div>

          {/* Seamless native bottom tab bar — highlights icon + text only */}
          <div className="shrink-0 border-t border-[var(--line)] bg-[var(--bg)] pt-2 pb-2">
            <div className="grid grid-cols-3 text-center text-[8px] font-bold tracking-[0.14em]">
              <div className="flex flex-col items-center gap-1 text-[var(--fg-muted)]">
                <HomeIcon className="h-3.5 w-3.5" />
                <span>HOME</span>
              </div>
              <div className="flex flex-col items-center gap-1 text-[var(--accent)]">
                <PulseIcon className="h-3.5 w-3.5" />
                <span>PULSE</span>
              </div>
              <div className="flex flex-col items-center gap-1 text-[var(--fg-muted)]">
                <DataIcon className="h-3.5 w-3.5" />
                <span>ECONOMY</span>
              </div>
            </div>
            <div className="mx-auto mt-2 h-1 w-20 rounded-full bg-[var(--fg-muted)]/45" />
          </div>
        </div>
      </div>
    </div>
  );
}

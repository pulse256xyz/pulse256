import { memo, useEffect, useRef } from "react";
import { formatGenesisFillPct, type GenesisUiPhase } from "../lib/format";

// Cypherpunk micro-block + hash glyph ramp matching the rest of the site
const WAVE_GLYPHS = " ·▫▪:+░▒■01";
const SCATTER_GLYPHS = "▓▒░■□▪01256fa";
const ECG_ATLAS_CHARS = Array.from(new Set(`${WAVE_GLYPHS}${SCATTER_GLYPHS}`.split("")));
const ECG_CHAR_TO_IDX = new Map<string, number>(ECG_ATLAS_CHARS.map((ch, idx) => [ch, idx]));
const WAVE_ATLAS_IDS = new Uint8Array(
  WAVE_GLYPHS.split("").map((ch) => ECG_CHAR_TO_IDX.get(ch) ?? 0),
);
const SCATTER_ATLAS_IDS = new Uint8Array(
  SCATTER_GLYPHS.split("").map((ch) => ECG_CHAR_TO_IDX.get(ch) ?? 0),
);
const ECG_PALETTE_STEPS = 16;
const ECG_MIN_FRAME_MS = 1000 / 30;

interface EcgGlyphAtlas {
  canvas: HTMLCanvasElement;
  slotW: number;
  slotH: number;
  drawW: number;
  drawH: number;
}

interface PhaseWaveSpec {
  badge: string;
  badgeColor: string;
  speed: number;
  amplitude: number;
  cycles: number;
  baseRgb: [number, number, number];
  peakRgb: [number, number, number];
  glowAlpha: number;
  pulseBurst: boolean;
}

const PHASE_SPECS: Record<GenesisUiPhase, PhaseWaveSpec> = {
  pre: {
    badge: "STANDBY",
    badgeColor: "text-[var(--fg-muted)]",
    speed: 1.05,
    amplitude: 0.44,
    cycles: 4.5,
    baseRgb: [64, 152, 98],
    peakRgb: [152, 232, 180],
    glowAlpha: 0.14,
    pulseBurst: false,
  },
  open_seeking_target: {
    badge: "● LIVE RAISE",
    badgeColor: "text-[var(--accent)]",
    speed: 2.35,
    amplitude: 0.78,
    cycles: 5.2,
    baseRgb: [46, 255, 106],
    peakRgb: [208, 255, 224],
    glowAlpha: 0.25,
    pulseBurst: true,
  },
  open_overflow: {
    badge: "● 100% · 24H OVERFLOW",
    badgeColor: "text-[var(--accent)]",
    speed: 3.05,
    amplitude: 0.9,
    cycles: 6.0,
    baseRgb: [46, 255, 106],
    peakRgb: [226, 255, 238],
    glowAlpha: 0.34,
    pulseBurst: true,
  },
  awaiting_finalize: {
    badge: "● FINALIZE",
    badgeColor: "text-[var(--accent)]",
    speed: 2.8,
    amplitude: 0.74,
    cycles: 5.8,
    baseRgb: [46, 255, 106],
    peakRgb: [204, 255, 220],
    glowAlpha: 0.24,
    pulseBurst: true,
  },
  finalized: {
    badge: "■ SETTLED",
    badgeColor: "text-[var(--accent)]/85",
    speed: 1.45,
    amplitude: 0.56,
    cycles: 5.0,
    baseRgb: [36, 214, 122],
    peakRgb: [168, 248, 204],
    glowAlpha: 0.18,
    pulseBurst: false,
  },
  failed: {
    badge: "× REFUND OPEN",
    badgeColor: "text-[var(--danger)]",
    speed: 0.85,
    amplitude: 0.28,
    cycles: 3.5,
    baseRgb: [255, 90, 90],
    peakRgb: [255, 184, 184],
    glowAlpha: 0.14,
    pulseBurst: false,
  },
};

function buildEcgGlyphAtlas(spec: PhaseWaveSpec, dpr: number): EcgGlyphAtlas {
  const fontPx = 9;
  const drawW = Math.ceil(fontPx * 1.15);
  const drawH = Math.ceil(fontPx * 1.35);
  const slotW = Math.ceil(drawW * dpr);
  const slotH = Math.ceil(drawH * dpr);

  const canvas = document.createElement("canvas");
  canvas.width = ECG_ATLAS_CHARS.length * slotW;
  canvas.height = ECG_PALETTE_STEPS * slotH;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    const [br, bg, bb] = spec.baseRgb;
    const [pr, pg, pb] = spec.peakRgb;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = `${fontPx}px "JetBrains Mono", ui-monospace, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (let p = 0; p < ECG_PALETTE_STEPS; p += 1) {
      const intensity = 0.14 + (p / (ECG_PALETTE_STEPS - 1)) * 0.86;
      const hot = Math.max(0, (intensity - 0.5) / 0.5);
      const cr = Math.round(br + (pr - br) * hot);
      const cg = Math.round(bg + (pg - bg) * hot);
      const cb = Math.round(bb + (pb - bb) * hot);
      const alpha = Math.min(0.98, intensity * (0.78 + hot * 0.25));
      ctx.fillStyle = `rgba(${cr},${cg},${cb},${alpha.toFixed(3)})`;
      const cy = p * drawH + drawH * 0.5;
      for (let c = 0; c < ECG_ATLAS_CHARS.length; c += 1) {
        const ch = ECG_ATLAS_CHARS[c];
        if (!ch || ch === " ") continue;
        ctx.fillText(ch, c * drawW + drawW * 0.5, cy);
      }
    }
  }

  return { canvas, slotW, slotH, drawW, drawH };
}

export function formatGenesisEcgBadge(phase: GenesisUiPhase, fillBps = 0): string {
  const pct = formatGenesisFillPct(fillBps);
  if (phase === "pre") return "STANDBY";
  if (phase === "open_seeking_target") return `● ${pct}% TARGET`;
  if (phase === "open_overflow") {
    return fillBps > 10_000 ? `● ${pct}% OVERSUBSCRIBED` : "● 100% · 24H OVERFLOW";
  }
  if (phase === "awaiting_finalize") {
    return fillBps > 0 ? `● FINALIZE · ${pct}%` : "● FINALIZE";
  }
  if (phase === "finalized") {
    return fillBps >= 10_000 ? `■ SETTLED · ${pct}%` : "■ SETTLED";
  }
  return "× REFUND OPEN";
}

/**
 * Interactive luminous ASCII/block oscilloscope waveform with an embedded live Genesis fill bar.
 * - Pre-bakes a tiny sprite atlas + static fill background so every frame uses fast GPU blits
 *   (0 fillText / 0 gradient allocations per frame) capped at 30fps for low battery/CPU draw.
 */
export const GenesisEcgBanner = memo(function GenesisEcgBanner({
  phase,
  fillBps = 0,
}: {
  phase: GenesisUiPhase;
  fillBps?: number;
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const spec = PHASE_SPECS[phase];
  const badgeText = formatGenesisEcgBadge(phase, fillBps);
  const fillRatio = Math.max(0, Math.min(1, fillBps / 10_000));
  const isOverflow = fillBps >= 10_000 && phase !== "pre" && phase !== "failed";

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!wrap || !canvas || !ctx) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const bgCanvas = document.createElement("canvas");
    const bgCtx = bgCanvas.getContext("2d");

    let width = 0;
    let height = 0;
    let dpr = 1;
    let atlas: EcgGlyphAtlas | null = null;
    let raf = 0;
    let visible = true;
    let t = 0;
    let lastNow = performance.now();
    let lastDrawNow = 0;

    let cachedRect: DOMRect | null = null;
    let rectDirty = true;

    // Smooth interactive cursor disturbance over the ECG canvas
    let ptrX = -9999;
    let ptrY = -9999;
    let ptrEnergy = 0;
    let ptrTargetEnergy = 0;
    let ptrDir = 0;
    let lastPtrMove = 0;

    const [br, bg, bb] = spec.baseRgb;
    const [pr, pg, pb] = spec.peakRgb;
    const ribbonOuterStroke = `rgba(${br},${bg},${bb},${spec.glowAlpha})`;
    const ribbonInnerStroke = `rgba(${pr},${pg},${pb},${(spec.glowAlpha * 0.55).toFixed(3)})`;

    const bakeBackground = () => {
      if (!bgCtx || width <= 0 || height <= 0) return;
      bgCanvas.width = canvas.width;
      bgCanvas.height = canvas.height;
      bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      bgCtx.clearRect(0, 0, width, height);

      const showFill = phase !== "pre" && fillRatio > 0;
      const fillX = width * fillRatio;

      if (showFill) {
        const fillGrad = bgCtx.createLinearGradient(0, 0, Math.max(1, fillX), 0);
        fillGrad.addColorStop(0, `rgba(${br},${bg},${bb},${isOverflow ? 0.08 : 0.045})`);
        fillGrad.addColorStop(0.75, `rgba(${br},${bg},${bb},${isOverflow ? 0.13 : 0.11})`);
        fillGrad.addColorStop(1, `rgba(${br},${bg},${bb},${isOverflow ? 0.17 : 0.2})`);
        bgCtx.fillStyle = fillGrad;
        bgCtx.fillRect(0, 0, fillX, height);

        bgCtx.fillStyle = `rgba(${br},${bg},${bb},${isOverflow ? 0.72 : 0.6})`;
        bgCtx.fillRect(0, height - 2, fillX, 2);

        if (fillRatio > 0.005 && fillRatio < 0.999) {
          bgCtx.fillStyle = `rgba(${pr},${pg},${pb},0.75)`;
          bgCtx.fillRect(Math.floor(fillX), 0, 1, height);
          const edgeGlow = bgCtx.createLinearGradient(Math.max(0, fillX - 24), 0, fillX, 0);
          edgeGlow.addColorStop(0, `rgba(${br},${bg},${bb},0)`);
          edgeGlow.addColorStop(1, `rgba(${br},${bg},${bb},0.22)`);
          bgCtx.fillStyle = edgeGlow;
          bgCtx.fillRect(Math.max(0, fillX - 24), 0, Math.min(24, fillX), height);
        }
      }

      bgCtx.font = '9px "JetBrains Mono", ui-monospace, monospace';
      bgCtx.textAlign = "left";
      bgCtx.textBaseline = "top";
      bgCtx.fillStyle = `rgba(${br},${bg},${bb},0.28)`;
      bgCtx.fillText("░▒▪ ECG::256", 10, 8);
    };

    const resize = () => {
      width = wrap.clientWidth;
      height = wrap.clientHeight;
      rectDirty = true;
      if (width <= 0 || height <= 0) return;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      atlas = buildEcgGlyphAtlas(spec, dpr);
      bakeBackground();
      lastDrawNow = 0;
    };

    const markRectDirty = () => {
      rectDirty = true;
    };

    const onPointerMove = (e: PointerEvent) => {
      if (reducedMotion || !visible || document.hidden) return;
      const now = performance.now();
      if (now - lastPtrMove < 16) return;
      if (rectDirty || !cachedRect) {
        cachedRect = wrap.getBoundingClientRect();
        rectDirty = false;
      }
      const rect = cachedRect;
      const pad = 28;
      if (
        e.clientX < rect.left - pad ||
        e.clientX > rect.right + pad ||
        e.clientY < rect.top - pad ||
        e.clientY > rect.bottom + pad
      ) {
        ptrTargetEnergy = 0;
        return;
      }
      const nx = e.clientX - rect.left;
      const ny = e.clientY - rect.top;
      ptrDir = Math.max(-1, Math.min(1, (nx - ptrX) * 0.08));
      ptrX = nx;
      ptrY = ny;
      ptrTargetEnergy = 1;
      lastPtrMove = now;
    };

    const onPointerLeave = () => {
      ptrTargetEnergy = 0;
    };

    const sampleWave = (nx: number, time: number) => {
      const edgeTaper = Math.sin(nx * Math.PI) ** 0.36;
      const mod = 0.72 + 0.28 * Math.sin(nx * Math.PI * 2.2 - time * 0.75);
      const burstCenter = ((time * 0.28) % 1.4) - 0.2;
      const burst = spec.pulseBurst ? 1 + 0.34 * Math.exp(-(((nx - burstCenter) / 0.11) ** 2)) : 1;
      const angle = nx * Math.PI * 2 * spec.cycles - time * spec.speed;
      const primary = Math.sin(angle);
      const harmonic = 0.14 * Math.sin(angle * 2 + 0.6);
      const val = Math.max(-1, Math.min(1, (primary + harmonic) * mod * burst * edgeTaper));
      const crest = Math.abs(primary) ** 2.4;
      return { val, crest };
    };

    const draw = (now: number) => {
      if (!visible || document.hidden) return;

      // Throttle to 30fps (halves 60Hz work and quarters 120Hz ProMotion battery draw)
      if (!reducedMotion && lastDrawNow > 0 && now - lastDrawNow < ECG_MIN_FRAME_MS) {
        raf = requestAnimationFrame(draw);
        return;
      }

      const dt = Math.min(0.06, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;
      lastDrawNow = now;
      if (!reducedMotion) t += dt;

      if (now - lastPtrMove > 350) ptrTargetEnergy = 0;
      ptrEnergy += (ptrTargetEnergy - ptrEnergy) * 0.22;
      ptrDir *= 0.86;

      if (width > 0 && height > 0 && atlas) {
        // 0. Blit pre-baked fill wash + progress rail + corner stamp in 1 GPU copy
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(bgCanvas, 0, 0);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        const cellX = 7;
        const cellY = 8;
        const midY = height * 0.5;
        const maxAmp = height * 0.4 * spec.amplitude;
        const interactR = 88;
        const fillX = width * fillRatio;

        // 1. Soft luminous ribbon glow behind the ASCII dots (deflects smoothly near cursor)
        ctx.beginPath();
        const stepPx = 6;
        for (let x = 0; x <= width; x += stepPx) {
          const { val } = sampleWave(x / width, t);
          let y = midY - val * maxAmp;
          if (ptrEnergy > 0.02) {
            const dx = x - ptrX;
            const infl = Math.exp(-((dx * dx) / (2 * 44 * 44))) * ptrEnergy;
            const push = (y >= ptrY ? 1 : -1) * infl * 14 * Math.cos(dx * 0.12 - t * 9);
            y += push;
          }
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = ribbonOuterStroke;
        ctx.lineWidth = 6;
        ctx.lineCap = "round";
        ctx.stroke();

        ctx.strokeStyle = ribbonInnerStroke;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // 2. Blit crisp micro-block & ASCII sprites along the wave spine (1:1 device-pixel blits, 0 fillText!)
        const { canvas: atlasImg, slotW, slotH } = atlas;
        const halfSlotW = slotW * 0.5;
        const halfSlotH = slotH * 0.5;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        const tick = Math.floor(t * 11);
        const cols = Math.floor(width / cellX);
        const rows = Math.floor(height / cellY);
        const sigma = 7.4;
        const waveLen = WAVE_ATLAS_IDS.length;
        const scatterLen = SCATTER_ATLAS_IDS.length;
        const isSeeking = phase === "open_seeking_target";

        for (let c = 1; c < cols; c += 1) {
          const x = c * cellX + cellX * 0.5;
          const nx = x / width;
          const { val, crest } = sampleWave(nx, t);
          let wy = midY - val * maxAmp;

          let localHit = 0;
          if (ptrEnergy > 0.02) {
            const dx = x - ptrX;
            if (Math.abs(dx) < interactR) {
              localHit = (1 - Math.abs(dx) / interactR) ** 1.4 * ptrEnergy;
              wy += (wy >= ptrY ? 1 : -1) * localHit * 13 * Math.cos(dx * 0.14 - t * 10);
            }
          }

          const spreadPx = 16 + localHit * 14;
          const rMin = Math.max(0, Math.floor((wy - spreadPx) / cellY));
          const rMax = Math.min(rows - 1, Math.ceil((wy + spreadPx) / cellY));
          const effSigma = sigma + localHit * 3.5;
          const invTwoSigmaSq = 1 / (2 * effSigma * effSigma);
          const dimAhead = isSeeking && x > fillX ? 0.56 : 1;

          for (let r = rMin; r <= rMax; r += 1) {
            let y = r * cellY + cellY * 0.5;
            let drawX = x;
            const dy = y - wy;
            const falloff = Math.exp(-(dy * dy) * invTwoSigmaSq);
            const intensity = Math.min(1, falloff * (0.68 + 0.32 * crest + localHit * 0.55));
            if (intensity < 0.14) continue;

            if (localHit > 0.12) {
              const jSeed = Math.sin(c * 19.3 + r * 41.7 + tick * 0.5);
              const kSeed = Math.cos(c * 11.1 - r * 29.4 + tick * 0.4);
              drawX += (jSeed * 11 + ptrDir * 9) * localHit;
              y += kSeed * 12 * localHit;
            }

            const effIntensity = intensity * dimAhead;
            const palIdx = Math.min(
              ECG_PALETTE_STEPS - 1,
              Math.max(0, Math.floor(((effIntensity - 0.14) / 0.86) * (ECG_PALETTE_STEPS - 1))),
            );
            const glyphId =
              localHit > 0.26
                ? (SCATTER_ATLAS_IDS[(c * 3 + r * 5 + tick) % scatterLen] ?? 1)
                : (WAVE_ATLAS_IDS[
                    Math.min(
                      waveLen - 1,
                      Math.max(
                        1,
                        Math.floor(
                          intensity * (waveLen - 2) + ((c * 3 + r * 5 + tick) % 3 === 0 ? 1 : 0),
                        ),
                      ),
                    )
                  ] ?? 1);

            ctx.drawImage(
              atlasImg,
              glyphId * slotW,
              palIdx * slotH,
              slotW,
              slotH,
              Math.round(drawX * dpr - halfSlotW),
              Math.round(y * dpr - halfSlotH),
              slotW,
              slotH,
            );
          }
        }
      }

      if (!reducedMotion && visible && !document.hidden) {
        raf = requestAnimationFrame(draw);
      }
    };

    const startLoop = () => {
      if (reducedMotion || !visible || document.hidden) return;
      cancelAnimationFrame(raf);
      lastNow = performance.now();
      lastDrawNow = 0;
      raf = requestAnimationFrame(draw);
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        cancelAnimationFrame(raf);
      } else {
        startLoop();
      }
    };

    resize();
    let cancelled = false;
    document.fonts?.ready.then(() => {
      if (!cancelled) {
        resize();
        if (reducedMotion) draw(performance.now());
      }
    });

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(wrap);

    const io =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(
            (entries) => {
              const nowVis = entries[0]?.isIntersecting ?? true;
              if (nowVis === visible) return;
              visible = nowVis;
              if (visible) {
                startLoop();
              } else {
                cancelAnimationFrame(raf);
              }
            },
            { threshold: 0.01 },
          )
        : null;
    io?.observe(wrap);

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("scroll", markRectDirty, { passive: true, capture: true });
    wrap.addEventListener("pointerleave", onPointerLeave, { passive: true });
    document.addEventListener("visibilitychange", onVisibilityChange);

    if (reducedMotion) {
      draw(performance.now());
    } else {
      startLoop();
    }

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("scroll", markRectDirty, true);
      wrap.removeEventListener("pointerleave", onPointerLeave);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      ro?.disconnect();
      io?.disconnect();
    };
  }, [spec, phase, fillRatio, isOverflow]);

  return (
    <div
      ref={wrapRef}
      className="relative h-[72px] w-full overflow-hidden border-b border-[var(--line)] bg-[#030604] sm:h-[86px]"
      aria-hidden="true"
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
      <span
        className={`pointer-events-none absolute right-3 top-2 bg-[#030604]/80 px-1.5 py-0.5 text-[10px] font-extrabold tracking-[0.14em] ${spec.badgeColor}`}
      >
        {badgeText}
      </span>
    </div>
  );
});

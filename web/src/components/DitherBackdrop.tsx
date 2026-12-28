import { memo, useEffect, useRef } from "react";

const BLOCK_GLYPHS = "·▫▪░▒▓■□+×";
const SHIMMER_GLYPHS = "░▒▓■▪▫+01f";

// 8 resting-alpha rows (0..7) + 16 energized wake-palette rows (8..23) in one tiny sprite sheet
const BASE_ALPHA_STEPS = 8;
const WAKE_STEPS = 16;
const TOTAL_PALETTE_ROWS = BASE_ALPHA_STEPS + WAKE_STEPS;

const FULL_PALETTE: string[] = [
  ...Array.from({ length: BASE_ALPHA_STEPS }, (_, i) => {
    const a = (0.03 + (i / (BASE_ALPHA_STEPS - 1)) * 0.17).toFixed(3);
    return `rgba(46,255,106,${a})`;
  }),
  ...Array.from({ length: WAKE_STEPS }, (_, i) => {
    const t = i / (WAKE_STEPS - 1);
    const r = Math.round(28 + t * 110);
    const g = Math.round(145 + t * 110);
    const b = Math.round(70 + t * 105);
    const a = (0.08 + t * 0.38).toFixed(3);
    return `rgba(${r},${g},${b},${a})`;
  }),
];

interface DecorCell {
  hx: number;
  hy: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  ch: string;
  baseAlpha: number;
  basePalRow: number;
  glyphId: number;
  energy: number;
  active: boolean;
}

interface BackdropAtlas {
  canvas: HTMLCanvasElement;
  slotW: number;
  slotH: number;
  drawW: number;
  drawH: number;
  shimmerIds: Uint16Array;
}

function hash2d(x: number, y: number): number {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function routeSeedFromKey(routeKey: string): number {
  let h = 2166136261;
  for (let i = 0; i < routeKey.length; i += 1) {
    h ^= routeKey.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h % 97) + 1;
}

function buildBackdropAtlas(cells: DecorCell[], fontPx: number, dpr: number): BackdropAtlas {
  const charSet = new Set<string>(SHIMMER_GLYPHS.split(""));
  for (let i = 0; i < cells.length; i += 1) {
    const c = cells[i];
    if (c) charSet.add(c.ch);
  }
  const chars = Array.from(charSet);
  const charToId = new Map<string, number>(chars.map((ch, idx) => [ch, idx]));
  for (let i = 0; i < cells.length; i += 1) {
    const c = cells[i];
    if (c) c.glyphId = charToId.get(c.ch) ?? 0;
  }
  const shimmerIds = new Uint16Array(SHIMMER_GLYPHS.split("").map((ch) => charToId.get(ch) ?? 0));

  const drawW = Math.ceil(fontPx * 1.15);
  const drawH = Math.ceil(fontPx * 1.35);
  const slotW = Math.ceil(drawW * dpr);
  const slotH = Math.ceil(drawH * dpr);

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, chars.length) * slotW;
  canvas.height = TOTAL_PALETTE_ROWS * slotH;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = `${fontPx}px "JetBrains Mono", ui-monospace, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (let p = 0; p < TOTAL_PALETTE_ROWS; p += 1) {
      ctx.fillStyle = FULL_PALETTE[p] ?? "rgba(46,255,106,0.12)";
      const cy = p * drawH + drawH * 0.5;
      for (let c = 0; c < chars.length; c += 1) {
        const ch = chars[c];
        if (!ch || ch === " ") continue;
        ctx.fillText(ch, c * drawW + drawW * 0.5, cy);
      }
    }
  }

  return { canvas, slotW, slotH, drawW, drawH, shimmerIds };
}

/**
 * Generates an organic, site-wide cypherpunk ASCII & cryptographic-diagram backdrop across all pages:
 * - Architectural `+ + +` crosshatch clusters (top-left, lower-right)
 * - Cryptographic curves plotted in faint ASCII dots:
 *   • Top-right: 365-day Half-Life Exponential Decay curve `E(t) = 2^(-t/365)` (echoing ref-bg-ascii.JPG)
 *   • Lower-left: Elliptic curve `y² = x³ + 7` (secp256k1 contour) + 5×5 Keccak-f[1600] sponge state lattice
 * - Scattered route-aware Keccak-256 / SHA3 / Pulse256 code fragments (`rotl64`, `theta()`, `sponge.absorb`)
 * - Sparse horizontal micro-block dither bands (`░▒▓▪▫■□`) softened across the center reading column.
 */
function buildSiteTexture(w: number, h: number, routeKey: string): DecorCell[] {
  const mobile = w < 640;
  const seed = routeSeedFromKey(routeKey);
  const cells: DecorCell[] = [];
  const used = new Set<string>();

  const add = (x: number, y: number, ch: string, baseAlpha: number) => {
    if (x < 6 || x > w - 6 || y < 58 || y > h - (mobile ? 68 : 14)) return;
    const key = `${Math.round(x / 6)},${Math.round(y / 8)}`;
    if (used.has(key)) return;
    used.add(key);
    const normA = Math.max(0, Math.min(1, (baseAlpha - 0.03) / 0.17));
    const basePalRow = Math.min(
      BASE_ALPHA_STEPS - 1,
      Math.max(0, Math.round(normA * (BASE_ALPHA_STEPS - 1))),
    );
    cells.push({
      hx: x,
      hy: y,
      x,
      y,
      vx: 0,
      vy: 0,
      ch,
      baseAlpha,
      basePalRow,
      glyphId: 0,
      energy: 0,
      active: false,
    });
  };

  const addText = (x: number, y: number, text: string, alpha: number) => {
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (!ch || ch === " ") continue;
      add(x + i * 6.5, y, ch, alpha);
    }
  };

  // 1. Top-left '+' crosshatch matrix (classic ref-bg-ascii corner texture)
  const tlCols = mobile ? 7 : 13;
  const tlRows = mobile ? 4 : 5;
  for (let r = 0; r < tlRows; r += 1) {
    for (let c = 0; c < tlCols; c += 1) {
      const fade = (1 - c / tlCols) * (1 - r / tlRows);
      if (fade < 0.08) continue;
      if (hash2d(c + seed, r + 11) > 0.78 && r > 1) continue;
      add(16 + c * 15, 70 + r * 16, "+", 0.055 + fade * 0.13);
    }
  }

  // 2. Bottom-right '+' & '▫' crosshatch matrix
  const brCols = mobile ? 5 : 10;
  const brRows = mobile ? 3 : 4;
  for (let r = 0; r < brRows; r += 1) {
    for (let c = 0; c < brCols; c += 1) {
      const fade = ((c + 1) / brCols) * ((r + 1) / brRows);
      if (fade < 0.12) continue;
      const ch = (r + c) % 3 === 0 ? "▫" : "+";
      add(
        w - 16 - (brCols - 1 - c) * 15,
        h - (mobile ? 80 : 28) - (brRows - 1 - r) * 16,
        ch,
        0.045 + fade * 0.11,
      );
    }
  }

  // 3. Cryptographic Curves (desktop & subtle mobile):
  if (!mobile) {
    const curveW = Math.min(230, w * 0.17);
    const curveH = Math.min(130, h * 0.16);
    const ox = w - curveW - 22;
    const oy = 74 + (seed % 3) * 10;
    for (let k = 0; k <= 10; k += 1) {
      add(ox + (k / 10) * curveW, oy + curveH, k % 5 === 0 ? "┼" : "·", 0.065);
      add(ox, oy + (k / 10) * curveH, k % 5 === 0 ? "┼" : "·", 0.065);
    }
    const steps = 36;
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const val = Math.exp(-3.1 * t);
      const px = ox + t * curveW;
      const py = oy + (1 - val) * curveH;
      const ch = i % 9 === 0 ? "+" : i % 3 === 0 ? "·" : ".";
      add(px, py, ch, 0.095 + val * 0.06);
    }
    addText(ox + curveW * 0.24, oy + 12, "E(t)=2^(-t/365)", 0.085);

    const ecW = Math.min(180, w * 0.13);
    const ecH = Math.min(130, h * 0.16);
    const ex0 = 18;
    const eyMid = h * (routeKey === "/pulse" ? 0.56 : 0.68);
    for (let k = 0; k <= 12; k += 1) {
      add(ex0 + (k / 12) * ecW, eyMid, k === 4 ? "┼" : "·", 0.055);
    }
    for (let i = 0; i <= 28; i += 1) {
      const xVal = -1.9 + (i / 28) * 3.8;
      const rhs = xVal * xVal * xVal + 7;
      if (rhs < 0) continue;
      const yVal = Math.sqrt(rhs);
      const px = ex0 + ((xVal + 1.92) / 3.9) * ecW;
      const dy = (yVal / 3.8) * (ecH * 0.48);
      const ch = i % 7 === 0 ? "▫" : "·";
      const alpha = 0.08 + (1 - i / 36) * 0.045;
      add(px, eyMid - dy, ch, alpha);
      add(px, eyMid + dy, ch, alpha);
    }
    addText(ex0 + 6, eyMid - ecH * 0.52, "y^2=x^3+7 // secp256k1", 0.078);

    const kx = w - 88;
    const ky = h * (routeKey === "/economy" || routeKey === "/telemetry" ? 0.46 : 0.54);
    for (let r = 0; r < 5; r += 1) {
      for (let c = 0; c < 5; c += 1) {
        const bit = hash2d(c + seed * 3, r + seed * 7);
        const ch = bit > 0.68 ? "▪" : bit > 0.34 ? "▫" : "·";
        add(kx + c * 11, ky + r * 11, ch, 0.065 + bit * 0.075);
      }
    }
    addText(kx - 14, ky - 13, "keccak_f[1600]", 0.075);
  }

  // 4. Organic fine horizontal block-dither bands across the full viewport
  const stepX = mobile ? 10 : 11;
  const stepY = 16;
  const cols = Math.floor(w / stepX);
  const rows = Math.floor(h / stepY);

  for (let r = 4; r < rows - (mobile ? 4 : 1); r += 1) {
    const rowWave = Math.sin(r * 0.63 + seed * 0.2) * Math.cos(r * 0.27);
    if (rowWave < 0.2) continue;

    const py = r * stepY + 12;
    for (let c = 1; c < cols - 1; c += 1) {
      const px = c * stepX + 6;
      const nx = px / w;

      const edgeBias = Math.abs(nx - 0.5) * 2;
      const cluster = Math.sin(c * 0.24 + r * 0.91 + seed) * 0.5 + 0.5;
      const n = hash2d(c * 7 + seed, r * 13 + 3);

      const threshold = mobile ? 0.87 - edgeBias * 0.12 : 0.89 - edgeBias * 0.24;
      if (n * 0.65 + cluster * 0.35 < threshold) continue;

      const glyphIdx = Math.min(
        BLOCK_GLYPHS.length - 1,
        Math.floor(hash2d(c + 31, r + 17 + seed) * BLOCK_GLYPHS.length),
      );
      const ch = BLOCK_GLYPHS[glyphIdx] ?? "░";
      const alpha = (0.038 + edgeBias * 0.072) * (0.65 + n * 0.5);
      add(px, py, ch, mobile ? alpha * 0.8 : alpha);
    }
  }

  // 5. Route-aware scattered Keccak-256 / SHA3 / Pulse256 code fragments
  const routeSnippets: Record<
    string,
    Array<{ rx: number; ry: number; text: string; alpha: number }>
  > = {
    "/pulse": [
      { rx: 0.016, ry: 0.24, text: "while (h >= target) nonce++;", alpha: 0.095 },
      { rx: 0.022, ry: 0.41, text: "A[x,y] ^= D[x]; // theta()", alpha: 0.09 },
      { rx: 0.018, ry: 0.84, text: "if (epoch > last) pulse();", alpha: 0.088 },
      { rx: 0.81, ry: 0.34, text: "rotl64(lane, r[x,y]);", alpha: 0.095 },
      { rx: 0.82, ry: 0.72, text: "streak = min(30, s + 1);", alpha: 0.088 },
      { rx: 0.84, ry: 0.86, text: "0x256 // 2^128 PQ", alpha: 0.085 },
    ],
    "/economy": [
      { rx: 0.016, ry: 0.26, text: "burn(fee * 6000 / 10000);", alpha: 0.095 },
      { rx: 0.02, ry: 0.46, text: "chi(A) = A ^ (~A1 & A2);", alpha: 0.09 },
      { rx: 0.02, ry: 0.84, text: "supply <= 21_000_000e18;", alpha: 0.088 },
      { rx: 0.82, ry: 0.32, text: "sponge.squeeze(256);", alpha: 0.095 },
      { rx: 0.81, ry: 0.68, text: "lpNft -> 0xdead // 100%", alpha: 0.088 },
      { rx: 0.84, ry: 0.85, text: "case 0x06: // SHA3", alpha: 0.085 },
    ],
  };

  const homeSnippets: Array<{ rx: number; ry: number; text: string; alpha: number }> = [
    { rx: 0.015, ry: 0.26, text: "if (keccak256(S) == vault) {", alpha: 0.098 },
    { rx: 0.024, ry: 0.31, text: "  rotl64(A[x,y], rho[x,y]);", alpha: 0.085 },
    { rx: 0.018, ry: 0.49, text: "case 0x06: // SHA3-256 pad", alpha: 0.092 },
    { rx: 0.016, ry: 0.85, text: "commit(old, new, S); // +2", alpha: 0.09 },
    { rx: 0.83, ry: 0.37, text: "sponge.absorb(lane);", alpha: 0.092 },
    { rx: 0.82, ry: 0.74, text: "else { revert Locked(); }", alpha: 0.088 },
    { rx: 0.86, ry: 0.86, text: "0% TAX · BASE 8453", alpha: 0.082 },
    { rx: 0.37, ry: 0.93, text: "▪ ▫ ░ ▒ 21,000,000 ▒ ░ ▫ ▪", alpha: 0.065 },
  ];

  const mobileSnippets: Array<{ rx: number; ry: number; text: string; alpha: number }> = [
    { rx: 0.04, ry: 0.32, text: "H=keccak256(S)", alpha: 0.075 },
    { rx: 0.56, ry: 0.56, text: "rotl64(A[x,y])", alpha: 0.07 },
    { rx: 0.04, ry: 0.79, text: "E(t)=2^(-t/365)", alpha: 0.075 },
  ];

  const stamps = mobile ? mobileSnippets : (routeSnippets[routeKey] ?? homeSnippets);
  for (const stamp of stamps) {
    addText(Math.round(w * stamp.rx), Math.round(h * stamp.ry), stamp.text, stamp.alpha);
  }

  return cells;
}

/**
 * Natural site-wide cypherpunk ASCII & cryptographic diagram backdrop:
 * - Pre-bakes resting texture onto a static canvas + tiny glyph sprite atlas (0 fillText per frame).
 * - Moving the cursor scatters nearby glyphs and redraws ONLY the tiny dirty bounding box (~20-50
 *   cells instead of full viewport), settling back to 0% idle CPU.
 */
export const DitherBackdrop = memo(function DitherBackdrop({
  routeKey = "/",
}: {
  routeKey?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const staticCanvas = document.createElement("canvas");
    const staticCtx = staticCanvas.getContext("2d");

    let width = 0;
    let height = 0;
    let dpr = 1;
    let cells: DecorCell[] = [];
    let atlas: BackdropAtlas | null = null;
    let raf = 0;
    let running = false;
    let ptrX = -9999;
    let ptrY = -9999;
    let ptrVx = 0;
    let ptrVy = 0;
    let ptrActive = false;
    let lastPtr = 0;

    // Previous frame's dirty box in CSS pixels for 1-blit static restoration
    let hasPrevDirty = false;
    let prevBx = 0;
    let prevBy = 0;
    let prevBw = 0;
    let prevBh = 0;

    const bakeStaticBacking = () => {
      if (!staticCtx || !atlas || width <= 0 || height <= 0) return;
      staticCanvas.width = canvas.width;
      staticCanvas.height = canvas.height;
      staticCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      staticCtx.clearRect(0, 0, width, height);

      const { canvas: atlasImg, slotW, slotH } = atlas;
      const halfSlotW = slotW * 0.5;
      const halfSlotH = slotH * 0.5;
      staticCtx.setTransform(1, 0, 0, 1, 0, 0);
      staticCtx.clearRect(0, 0, staticCanvas.width, staticCanvas.height);

      for (let i = 0; i < cells.length; i += 1) {
        const g = cells[i];
        if (!g) continue;
        staticCtx.drawImage(
          atlasImg,
          g.glyphId * slotW,
          g.basePalRow * slotH,
          slotW,
          slotH,
          Math.round(g.hx * dpr - halfSlotW),
          Math.round(g.hy * dpr - halfSlotH),
          slotW,
          slotH,
        );
      }
    };

    const blitFullStatic = () => {
      if (canvas.width <= 0 || canvas.height <= 0) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(staticCanvas, 0, 0);
      hasPrevDirty = false;
    };

    const restoreBoxFromStatic = (xCss: number, yCss: number, wCss: number, hCss: number) => {
      if (wCss <= 0 || hCss <= 0 || staticCanvas.width <= 0 || staticCanvas.height <= 0) return;
      const sx = Math.max(0, Math.floor(xCss * dpr));
      const sy = Math.max(0, Math.floor(yCss * dpr));
      const ex = Math.min(canvas.width, Math.ceil((xCss + wCss) * dpr));
      const ey = Math.min(canvas.height, Math.ceil((yCss + hCss) * dpr));
      const sw = ex - sx;
      const sh = ey - sy;
      if (sw <= 0 || sh <= 0) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(sx, sy, sw, sh);
      ctx.drawImage(staticCanvas, sx, sy, sw, sh, sx, sy, sw, sh);
    };

    const drawFrame = (now: number) => {
      if (width <= 0 || height <= 0 || !atlas || document.hidden) {
        running = false;
        return;
      }

      if (ptrActive && now - lastPtr > 140) {
        ptrVx *= 0.8;
        ptrVy *= 0.8;
        if (now - lastPtr > 360) ptrActive = false;
      }

      const impactR = 92;
      const impactRSq = impactR * impactR;
      const tick = Math.floor(now / 60);
      let anyActive = false;

      let minX = width;
      let minY = height;
      let maxX = 0;
      let maxY = 0;

      for (let i = 0; i < cells.length; i += 1) {
        const g = cells[i];
        if (!g) continue;

        if (ptrActive && !reducedMotion) {
          const dx = g.x - ptrX;
          const dy = g.y - ptrY;
          const dSq = dx * dx + dy * dy;
          if (dSq < impactRSq && dSq > 0.01) {
            const dist = Math.sqrt(dSq);
            const force = (1 - dist / impactR) ** 1.4;
            const inv = 1 / dist;
            g.vx += dx * inv * force * 5.2 + ptrVx * force * 0.16;
            g.vy += dy * inv * force * 5.2 + ptrVy * force * 0.16;
            g.energy = Math.min(1, g.energy + force * 0.8);
            g.active = true;
          }
        }

        if (g.active) {
          if (
            g.energy > 0.008 ||
            Math.abs(g.vx) > 0.02 ||
            Math.abs(g.vy) > 0.02 ||
            Math.abs(g.hx - g.x) > 0.1 ||
            Math.abs(g.hy - g.y) > 0.1
          ) {
            g.vx = (g.vx + (g.hx - g.x) * 0.085) * 0.82;
            g.vy = (g.vy + (g.hy - g.y) * 0.085) * 0.82;
            g.x += g.vx;
            g.y += g.vy;
            g.energy *= 0.91;
            anyActive = true;

            if (g.hx < minX) minX = g.hx;
            if (g.hy < minY) minY = g.hy;
            if (g.hx > maxX) maxX = g.hx;
            if (g.hy > maxY) maxY = g.hy;
            if (g.x < minX) minX = g.x;
            if (g.y < minY) minY = g.y;
            if (g.x > maxX) maxX = g.x;
            if (g.y > maxY) maxY = g.y;
          } else {
            g.x = g.hx;
            g.y = g.hy;
            g.vx = 0;
            g.vy = 0;
            g.energy = 0;
            g.active = false;
          }
        }
      }

      // Restore previous frame's tiny dirty box in 1 GPU crop blit
      if (hasPrevDirty) {
        restoreBoxFromStatic(prevBx, prevBy, prevBw, prevBh);
      }

      if (anyActive && maxX >= minX && maxY >= minY) {
        const { canvas: atlasImg, slotW, slotH, drawW, drawH, shimmerIds } = atlas;
        const halfW = drawW * 0.5;
        const halfH = drawH * 0.5;
        const halfSlotW = slotW * 0.5;
        const halfSlotH = slotH * 0.5;
        const pad = Math.ceil(Math.max(drawW, drawH)) + 2;

        const bx = Math.max(0, Math.floor(minX - pad));
        const by = Math.max(0, Math.floor(minY - pad));
        const bx2 = Math.min(width, Math.ceil(maxX + pad));
        const by2 = Math.min(height, Math.ceil(maxY + pad));
        const bw = bx2 - bx;
        const bh = by2 - by;

        if (bw > 0 && bh > 0) {
          const clipDevX = Math.floor(bx * dpr);
          const clipDevY = Math.floor(by * dpr);
          const clipDevW = Math.ceil(bx2 * dpr) - clipDevX;
          const clipDevH = Math.ceil(by2 * dpr) - clipDevY;

          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.beginPath();
          ctx.rect(clipDevX, clipDevY, clipDevW, clipDevH);
          ctx.clip();
          ctx.clearRect(clipDevX, clipDevY, clipDevW, clipDevH);

          const cMinX = bx - halfW;
          const cMaxX = bx2 + halfW;
          const cMinY = by - halfH;
          const cMaxY = by2 + halfH;
          const shimmerLen = shimmerIds.length;

          for (let i = 0; i < cells.length; i += 1) {
            const g = cells[i];
            if (!g) continue;
            if (g.x < cMinX || g.x > cMaxX || g.y < cMinY || g.y > cMaxY) continue;

            let palRow = g.basePalRow;
            let glyphId = g.glyphId;
            if (g.energy > 0.02) {
              const pIdx = Math.min(WAKE_STEPS - 1, Math.floor(g.energy * (WAKE_STEPS - 1)));
              palRow = BASE_ALPHA_STEPS + pIdx;
              if (g.energy > 0.3 && shimmerLen > 0) {
                glyphId = shimmerIds[(i + tick) % shimmerLen] ?? g.glyphId;
              }
            }

            ctx.drawImage(
              atlasImg,
              glyphId * slotW,
              palRow * slotH,
              slotW,
              slotH,
              Math.round(g.x * dpr - halfSlotW),
              Math.round(g.y * dpr - halfSlotH),
              slotW,
              slotH,
            );
          }

          ctx.restore();
          hasPrevDirty = true;
          prevBx = bx;
          prevBy = by;
          prevBw = bw;
          prevBh = bh;
        } else {
          hasPrevDirty = false;
        }
      } else {
        hasPrevDirty = false;
      }

      if ((anyActive || ptrActive) && !document.hidden) {
        raf = requestAnimationFrame(drawFrame);
      } else {
        running = false;
      }
    };

    const wake = () => {
      if (running || reducedMotion || document.hidden) return;
      running = true;
      raf = requestAnimationFrame(drawFrame);
    };

    const rebuild = () => {
      width = document.documentElement.clientWidth;
      height = document.documentElement.clientHeight;
      if (width <= 0 || height <= 0) return;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      cells = buildSiteTexture(width, height, routeKey);
      atlas = buildBackdropAtlas(cells, width < 640 ? 9 : 10, dpr);
      bakeStaticBacking();
      blitFullStatic();
    };

    const onPointerMove = (e: PointerEvent) => {
      if (reducedMotion || document.hidden) return;
      const now = performance.now();
      if (now - lastPtr < 16) return;
      if (ptrActive) {
        ptrVx = Math.max(-40, Math.min(40, (e.clientX - ptrX) * 0.6));
        ptrVy = Math.max(-40, Math.min(40, (e.clientY - ptrY) * 0.6));
      } else {
        ptrVx = 0;
        ptrVy = 0;
      }
      ptrX = e.clientX;
      ptrY = e.clientY;
      ptrActive = true;
      lastPtr = now;
      wake();
    };

    const onVisibilityChange = () => {
      if (document.hidden && running) {
        cancelAnimationFrame(raf);
        running = false;
      }
    };

    let cancelled = false;
    document.fonts?.ready.then(() => {
      if (!cancelled) rebuild();
    });

    rebuild();
    window.addEventListener("resize", rebuild, { passive: true });
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", rebuild);
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [routeKey]);

  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 select-none">
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
});

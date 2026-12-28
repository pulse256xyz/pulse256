import { memo, useEffect, useRef } from "react";

// Pure monospace ASCII + cypherpunk micro-block ramps reproducing ref-bg-ascii.JPG faithfully
const FACE_RAMP = " ·.:-=+*01#%@";
const BAR_RAMP = " ·.:-~=▫▪░▒";
const SCAN_CHARS = "░▒▓01256fa#=+";
const ATLAS_CHARS = Array.from(
  new Set(`${FACE_RAMP}${BAR_RAMP}${SCAN_CHARS}keccak256rotl4(A,r)xH(S)/>_`.split("")),
);
const CHAR_TO_ATLAS = new Map<string, number>(ATLAS_CHARS.map((ch, idx) => [ch, idx]));

// 28x5 bold negative-space cutout bitmap spelling "PULSE" (# = pure empty void, . = glowing ASCII)
// 2-column ASCII pillars between letters keep P / U / L / S / E razor-sharp while moving!
const PULSE_MASK_ROWS = [
  "####..#..#..#.....####..####",
  "#..#..#..#..#.....#.....#...",
  "####..#..#..#.....####..###.",
  "#.....#..#..#........#..#...",
  "#.....####..####..####..####",
] as const;
const PULSE_MASK_W = 28;
const PULSE_MASK_H = 5;

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

// 16-level phosphor green palette (misty horizontal scan-bars -> emerald midtones -> bright mint highlights)
const PALETTE_STEPS = 16;
const LUM_PALETTE = Array.from({ length: PALETTE_STEPS }, (_, i) => {
  const t = i / (PALETTE_STEPS - 1);
  const r = Math.round(14 + (t > 0.62 ? ((t - 0.62) / 0.38) * 195 : t * 32));
  const g = Math.round(108 + t * 147);
  const b = Math.round(46 + (t > 0.62 ? ((t - 0.62) / 0.38) * 172 : t * 58));
  const a = (0.18 + t * 0.78).toFixed(3);
  return `rgba(${r},${g},${b},${a})`;
});

interface GlyphAtlas {
  canvas: HTMLCanvasElement;
  slotW: number;
  slotH: number;
  drawW: number;
  drawH: number;
}

interface ScanField {
  count: number;
  cols: number;
  rows: number;
  stencilMinX: number;
  homeX: Float32Array;
  homeY: Float32Array;
  lum: Float32Array;
  baseCharIdx: Uint8Array;
  rowStart: Uint32Array;
  rowEnd: Uint32Array;
}

function hash1(n: number): number {
  let h = Math.imul(n | 0, 374761393) + 668265263;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function hash2d(x: number, y: number): number {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Returns true if relative grid offset (dc, dr) lies inside the empty negative-space PULSE letters. */
function isInsidePulseCutout(dc: number, dr: number): boolean {
  const mx = dc + Math.floor(PULSE_MASK_W / 2);
  const my = dr + Math.floor(PULSE_MASK_H / 2);
  if (mx < 0 || mx >= PULSE_MASK_W || my < 0 || my >= PULSE_MASK_H) return false;
  return PULSE_MASK_ROWS[my]?.[mx] === "#";
}

/**
 * Pre-bakes every (glyph, color-step) onto a single tiny offscreen sprite sheet once.
 * Every visible pixel on screen is a real monospace ASCII/block glyph—zero raster image drawn—
 * while avoiding thousands of slow CoreText fillText calls per frame in Safari.
 */
function buildGlyphAtlas(fontPx: number, dpr: number): GlyphAtlas {
  const drawW = Math.ceil(fontPx * 1.12);
  const drawH = Math.ceil(fontPx * 1.32);
  const slotW = Math.ceil(drawW * dpr);
  const slotH = Math.ceil(drawH * dpr);

  const canvas = document.createElement("canvas");
  canvas.width = ATLAS_CHARS.length * slotW;
  canvas.height = PALETTE_STEPS * slotH;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = `${fontPx}px "JetBrains Mono", ui-monospace, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (let p = 0; p < PALETTE_STEPS; p += 1) {
      ctx.fillStyle = LUM_PALETTE[p] ?? "#2eff6a";
      const cy = p * drawH + drawH * 0.5;
      for (let c = 0; c < ATLAS_CHARS.length; c += 1) {
        const ch = ATLAS_CHARS[c];
        if (!ch || ch === " ") continue;
        ctx.fillText(ch, c * drawW + drawW * 0.5, cy);
      }
    }
  }

  return { canvas, slotW, slotH, drawW, drawH };
}

function buildAsciiFieldFromRefMask(
  img: HTMLImageElement,
  width: number,
  height: number,
  cellX: number,
  cellY: number,
  mobile: boolean,
): ScanField {
  const cols = Math.max(28, Math.floor(width / cellX));
  const rows = Math.max(22, Math.floor(height / cellY));

  const sampleCanvas = document.createElement("canvas");
  sampleCanvas.width = cols;
  sampleCanvas.height = rows;
  const sctx = sampleCanvas.getContext("2d", { willReadFrequently: true });

  const contentHalf = Math.min(width * 0.5, 576);
  const contentLeftPx = width * 0.5 - contentHalf + (mobile ? 12 : 32);
  const contentRightPx = width * 0.5 + contentHalf - (mobile ? 12 : 32);
  const stencilMinX = mobile
    ? width * 0.25
    : contentLeftPx + (contentRightPx - contentLeftPx) * 0.42;

  if (!sctx) {
    return {
      count: 0,
      cols,
      rows,
      stencilMinX,
      homeX: new Float32Array(0),
      homeY: new Float32Array(0),
      lum: new Float32Array(0),
      baseCharIdx: new Uint8Array(0),
      rowStart: new Uint32Array(rows),
      rowEnd: new Uint32Array(rows),
    };
  }

  const contentLeftCol = contentLeftPx / cellX;
  const contentRightCol = contentRightPx / cellX;

  const drawH = rows * (mobile ? 0.92 : 0.96);
  const aspect = (img.naturalWidth / Math.max(1, img.naturalHeight)) * (cellY / cellX);
  const drawW = drawH * aspect;

  const targetRightCol = mobile
    ? cols + drawW * 0.16
    : Math.max(cols + 2, contentRightCol + drawW * 0.28);
  const offX = targetRightCol - drawW;
  const offY = (rows - drawH) * 0.32;

  sctx.fillStyle = "#000000";
  sctx.fillRect(0, 0, cols, rows);
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(img, offX, offY, drawW, drawH);

  const pixels = sctx.getImageData(0, 0, cols, rows).data;

  const faceMinCol = offX + drawW * 0.34;
  const faceMaxCol = offX + drawW * 0.72;
  const fadeStartCol = contentLeftCol + (contentRightCol - contentLeftCol) * 0.16;
  const fadeEndCol = contentLeftCol + (contentRightCol - contentLeftCol) * 0.62;
  const fadeSpan = Math.max(1, fadeEndCol - fadeStartCol);

  const codeTags: Array<{ r: number; c: number; text: string }> = mobile
    ? []
    : [
        {
          r: Math.floor(rows * 0.13),
          c: Math.min(cols - 14, Math.floor(offX + drawW * 0.78)),
          text: "keccak256(S)",
        },
        {
          r: Math.floor(rows * 0.34),
          c: Math.min(cols - 13, Math.floor(offX + drawW * 0.82)),
          text: "rotl64(A,r)",
        },
      ];
  const codeMap = new Map<number, string>();
  for (const tag of codeTags) {
    if (tag.r < 2 || tag.r >= rows - 2) continue;
    for (let i = 0; i < tag.text.length; i += 1) {
      const cc = tag.c + i;
      if (cc >= 0 && cc < cols) codeMap.set(tag.r * cols + cc, tag.text[i] ?? ":");
    }
  }

  const activeIndices: number[] = [];
  const activeLums: number[] = [];
  const activeCharIds: number[] = [];
  const rowStart = new Uint32Array(rows);
  const rowEnd = new Uint32Array(rows);

  for (let r = 0; r < rows; r += 1) {
    rowStart[r] = activeIndices.length;
    const vNorm = r / Math.max(1, rows - 1);
    // Bake top 8% & bottom 14% edge fades directly into luminance (avoids per-frame CSS mask composite)
    const vFade =
      Math.min(1, Math.max(0, vNorm / 0.08)) * Math.min(1, Math.max(0, (1 - vNorm) / 0.14));
    if (vFade <= 0.02) {
      rowEnd[r] = activeIndices.length;
      continue;
    }

    for (let c = 0; c < cols; c += 1) {
      // Bake left 0-12% fade directly into luminance
      const hNorm = c / Math.max(1, cols - 1);
      const hFade = mobile ? 1 : Math.min(1, Math.max(0, hNorm / 0.12));
      if (hFade <= 0.02) continue;

      const flat = r * cols + c;
      const pIdx = flat * 4;
      const rawLum = (pixels[pIdx] ?? 0) / 255;

      const codeChar = codeMap.get(flat);
      if (codeChar && rawLum < 0.22) {
        activeIndices.push(flat);
        activeLums.push(0.28 * vFade * hFade);
        activeCharIds.push(CHAR_TO_ATLAS.get(codeChar) ?? 1);
        continue;
      }

      if (rawLum < 0.035) continue;

      let atten = 1;
      if (!mobile && c < fadeEndCol) {
        const u = Math.max(0, (c - fadeStartCol) / fadeSpan);
        atten = 0.24 + 0.76 * (u * u * (3 - 2 * u));
      }

      const bayer = ((BAYER4[(r & 3) * 4 + (c & 3)] ?? 0) / 16 - 0.5) * 0.055;
      const inFaceZone = c >= faceMinCol && c <= faceMaxCol && rawLum >= 0.16;

      if (inFaceZone) {
        const norm = Math.min(1, Math.max(0, (rawLum - 0.04) / 0.88));
        const curved =
          norm < 0.45
            ? 0.45 * (norm / 0.45) ** 0.92
            : 0.45 + 0.55 * (1 - ((1 - norm) / 0.55) ** 1.15);
        const lumVal = Math.min(0.96, (curved + bayer) * atten * vFade * hFade);
        if (lumVal < 0.055) continue;

        const idx = Math.min(
          FACE_RAMP.length - 1,
          Math.max(1, Math.round(lumVal * (FACE_RAMP.length - 1))),
        );
        const ch = FACE_RAMP[idx] ?? ":";
        activeIndices.push(flat);
        activeLums.push(lumVal);
        activeCharIds.push(CHAR_TO_ATLAS.get(ch) ?? 1);
      } else {
        const rightBoost = c > faceMaxCol ? 1.12 : 0.94;
        const lumVal = Math.min(
          0.8,
          (rawLum ** 0.78 * rightBoost + bayer * 0.7) * atten * vFade * hFade,
        );
        if (lumVal < 0.05) continue;

        const cellHash = hash2d(c, r);
        const jitter = cellHash > 0.76 ? 1 : cellHash < 0.24 ? -1 : 0;
        const baseIdx = Math.round((lumVal / 0.8) * (BAR_RAMP.length - 1));
        const idx = Math.min(BAR_RAMP.length - 1, Math.max(1, baseIdx + jitter));
        const ch = BAR_RAMP[idx] ?? "·";
        activeIndices.push(flat);
        activeLums.push(lumVal);
        activeCharIds.push(CHAR_TO_ATLAS.get(ch) ?? 1);
      }
    }
    rowEnd[r] = activeIndices.length;
  }

  const count = activeIndices.length;
  const homeX = new Float32Array(count);
  const homeY = new Float32Array(count);
  const lum = new Float32Array(count);
  const baseCharIdx = new Uint8Array(count);

  for (let i = 0; i < count; i += 1) {
    const flat = activeIndices[i] ?? 0;
    const r = Math.floor(flat / cols);
    const c = flat % cols;
    homeX[i] = c * cellX + cellX * 0.5;
    homeY[i] = r * cellY + cellY * 0.5;
    lum[i] = activeLums[i] ?? 0;
    baseCharIdx[i] = activeCharIds[i] ?? 1;
  }

  return { count, cols, rows, stencilMinX, homeX, homeY, lum, baseCharIdx, rowStart, rowEnd };
}

/**
 * 100% pure monospace ASCII / micro-block reproduction of ref-bg-ascii.JPG (female silhouette +
 * surrounding horizontal scanline bars) with tight CRT horizontal scanline shear and a moving
 * negative-space "PULSE" void carved right inside the shifting ASCII block around the cursor.
 * - Pre-bakes resting portrait onto an offscreen canvas; animated frames redraw ONLY the dirty
 *   horizontal row band (~10-15% of glyphs) and restore previous bands in 1 GPU blit (0% idle CPU).
 */
export const HeroAsciiFigure = memo(function HeroAsciiFigure() {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!wrap || !canvas || !ctx) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const scanAtlasIds = new Uint8Array(
      SCAN_CHARS.split("").map((ch) => CHAR_TO_ATLAS.get(ch) ?? 1),
    );

    const staticCanvas = document.createElement("canvas");
    const staticCtx = staticCanvas.getContext("2d");

    // Pre-allocated stencil occupancy buffer (zero per-frame typed-array allocation)
    const frameHalfW = Math.floor(PULSE_MASK_W / 2) + 3;
    const frameHalfH = Math.floor(PULSE_MASK_H / 2) + 2;
    const frameW = frameHalfW * 2 + 1;
    const frameH = frameHalfH * 2 + 1;
    const innerHalfW = Math.floor(PULSE_MASK_W / 2);
    const innerHalfH = Math.floor(PULSE_MASK_H / 2);
    const frameDrawn = new Uint8Array(frameW * frameH);

    let width = 0;
    let height = 0;
    let dpr = 1;
    let isMobile = false;
    let cellX = 6.0;
    let cellY = 7.0;
    let field: ScanField | null = null;
    let atlas: GlyphAtlas | null = null;
    let loadedImg: HTMLImageElement | null = null;
    let raf = 0;
    let running = false;
    let visible = true;
    let lastFrameNow = performance.now();

    let rowShift = new Float32Array(0);
    let rowVel = new Float32Array(0);
    let rowEnergy = new Float32Array(0);

    // Dirty vertical strip from previous frame (CSS pixels) for 1-blit static restoration
    let hasPrevDirty = false;
    let prevClipY = 0;
    let prevClipH = 0;

    // Cached bounding rect updated lazily on scroll/resize (0 layout thrash during pointermove)
    let cachedRect: DOMRect | null = null;
    let rectDirty = true;

    let pointerX = -9999;
    let pointerY = -9999;
    let pointerVx = 0;
    let pointerInHero = false;
    let lastPtrMove = 0;
    let stencilAlpha = 0;

    const bakeStaticBacking = () => {
      if (!staticCtx || !field || !atlas || width <= 0 || height <= 0) return;
      staticCanvas.width = canvas.width;
      staticCanvas.height = canvas.height;
      staticCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      staticCtx.clearRect(0, 0, width, height);

      const { count, homeX, homeY, lum, baseCharIdx } = field;
      const { canvas: atlasImg, slotW, slotH } = atlas;
      const halfSlotW = slotW * 0.5;
      const halfSlotH = slotH * 0.5;

      staticCtx.setTransform(1, 0, 0, 1, 0, 0);
      staticCtx.clearRect(0, 0, staticCanvas.width, staticCanvas.height);

      for (let i = 0; i < count; i += 1) {
        const totalLum = Math.max(0.04, Math.min(1, lum[i] ?? 0));
        const palIdx = Math.min(
          PALETTE_STEPS - 1,
          Math.max(0, Math.floor(totalLum * (PALETTE_STEPS - 1))),
        );
        const glyphId = baseCharIdx[i] ?? 1;
        staticCtx.drawImage(
          atlasImg,
          glyphId * slotW,
          palIdx * slotH,
          slotW,
          slotH,
          Math.round((homeX[i] ?? 0) * dpr - halfSlotW),
          Math.round((homeY[i] ?? 0) * dpr - halfSlotH),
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

    const restoreBandFromStatic = (yCss: number, hCss: number) => {
      if (hCss <= 0 || staticCanvas.width <= 0 || staticCanvas.height <= 0) return;
      const sy = Math.max(0, Math.floor(yCss * dpr));
      const ey = Math.min(canvas.height, Math.ceil((yCss + hCss) * dpr));
      const sh = ey - sy;
      if (sh <= 0) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, sy, canvas.width, sh);
      ctx.drawImage(staticCanvas, 0, sy, canvas.width, sh, 0, sy, canvas.width, sh);
    };

    const drawFrame = (now: number) => {
      if (!visible || document.hidden || !field || !atlas || width <= 0 || height <= 0) {
        running = false;
        return;
      }

      const dt = Math.min(0.04, Math.max(0.004, (now - lastFrameNow) / 1000));
      lastFrameNow = now;

      const sinceMove = now - lastPtrMove;
      // Only inject horizontal shear momentum while the cursor is genuinely moving (kills post-stop bounce!)
      const isActivelyMoving = pointerInHero && sinceMove < 55 && Math.abs(pointerVx) > 0.25;
      if (sinceMove > 50) {
        pointerVx *= 0.5;
        if (Math.abs(pointerVx) < 0.1) pointerVx = 0;
      }

      // Negative-space PULSE cutout stays crisp while moving & briefly after stopping over the character
      const overCharacter = pointerInHero && pointerX >= field.stencilMinX;
      const targetStencil = overCharacter && sinceMove < 480 ? 1 : 0;
      if (targetStencil > stencilAlpha) {
        stencilAlpha = Math.min(1, stencilAlpha + dt * 11.5);
      } else if (stencilAlpha > 0) {
        stencilAlpha = Math.max(0, stencilAlpha - dt * 4.4);
      }

      const { cols, rows, homeX, homeY, lum, baseCharIdx, rowStart, rowEnd } = field;
      const { canvas: atlasImg, slotW, slotH, drawH } = atlas;
      const halfH = drawH * 0.5;
      const halfSlotW = slotW * 0.5;
      const halfSlotH = slotH * 0.5;

      const bandH = isMobile ? 28 : 40;
      const wingBandH = isMobile ? 15 : 22;
      const impactR = isMobile ? 56 : 86;
      const impactDenom = 1 / (impactR * 2.0);
      const wingDenom = 1 / Math.max(260, width * 0.45);
      const glitchTick = Math.floor(now / 52);
      const scanLen = scanAtlasIds.length;
      let anyActive = false;
      let activeRMin = rows;
      let activeRMax = -1;

      if (rowShift.length !== rows) {
        rowShift = new Float32Array(rows);
        rowVel = new Float32Array(rows);
        rowEnergy = new Float32Array(rows);
      }

      const moveDir = pointerVx >= 0 ? 1 : -1;

      for (let r = 0; r < rows; r += 1) {
        const ry = r * cellY + cellY * 0.5;
        let sh = rowShift[r] ?? 0;
        let rv = rowVel[r] ?? 0;
        let re = rowEnergy[r] ?? 0;

        if (isActivelyMoving && !reducedMotion) {
          const dy = Math.abs(ry - pointerY);
          if (dy < bandH) {
            const f = (1 - dy / bandH) ** 1.35;
            const rowDir = (r & 1) === 0 ? moveDir : -moveDir * 0.6;
            const rowJitter = 0.65 + hash1(r * 31 + 7) * 0.7;
            rv += rowDir * f * rowJitter * (190 + Math.abs(pointerVx) * 14) * dt;
            re = Math.min(1, re + f * 0.9);
          }
        }

        if (re > 0.01 || Math.abs(sh) > 0.1 || Math.abs(rv) > 0.5) {
          // Fast exact critically-damped return (w=21 -> settles cleanly in ~140ms with ZERO ringing)
          const w = 21.0 + (r % 4) * 1.6;
          const e = Math.exp(-w * dt);
          const nextSh = (sh + (rv + w * sh) * dt) * e;
          const nextRv = (rv - w * (rv + w * sh) * dt) * e;
          sh = Math.max(-56, Math.min(56, nextSh));
          rv = nextRv;
          re = Math.max(0, re - dt * 4.2);
          anyActive = true;
          if (r < activeRMin) activeRMin = r;
          if (r > activeRMax) activeRMax = r;
        } else {
          sh = 0;
          rv = 0;
          re = 0;
        }
        rowShift[r] = sh;
        rowVel[r] = rv;
        rowEnergy[r] = re;
      }

      const showStencil = !reducedMotion && stencilAlpha > 0.03;
      const centerCol = Math.round(pointerX / cellX);
      const centerRow = Math.round(pointerY / cellY);

      if (showStencil) {
        activeRMin = Math.min(activeRMin, Math.max(0, centerRow - frameHalfH));
        activeRMax = Math.max(activeRMax, Math.min(rows - 1, centerRow + frameHalfH));
        frameDrawn.fill(0);
      }

      // Restore previous dirty vertical strip from static backing in 1 single GPU blit
      if (hasPrevDirty) {
        restoreBandFromStatic(prevClipY, prevClipH);
      }

      // Redraw only the active full-width horizontal row band (preserves subtle left/right scanline extension)
      if (activeRMin <= activeRMax) {
        const padPx = Math.ceil(halfH) + 2;
        const curClipY = Math.max(0, Math.floor(activeRMin * cellY - padPx));
        const curClipBottom = Math.min(height, Math.ceil((activeRMax + 1) * cellY + padPx));
        const curClipH = curClipBottom - curClipY;

        if (curClipH > 0) {
          const clipDevY = Math.floor(curClipY * dpr);
          const clipDevH = Math.ceil(curClipBottom * dpr) - clipDevY;

          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.beginPath();
          ctx.rect(0, clipDevY, canvas.width, clipDevH);
          ctx.clip();
          ctx.clearRect(0, clipDevY, canvas.width, clipDevH);

          // Include 1 neighbor row above/below inside the clip so 2px glyph overhangs never seam
          const drawRMin = Math.max(0, activeRMin - 1);
          const drawRMax = Math.min(rows - 1, activeRMax + 1);

          // 1. Redraw full width of active rows with 1:1 device-pixel blits (thinner soft horizontal shift extends left/right)
          for (let r = drawRMin; r <= drawRMax; r += 1) {
            const start = rowStart[r] ?? 0;
            const end = rowEnd[r] ?? 0;
            const sh = rowShift[r] ?? 0;
            const re = rowEnergy[r] ?? 0;
            const hasRowMotion = Math.abs(sh) > 0.05 || re > 0.02;
            const ry = r * cellY + cellY * 0.5;
            const wingDy = Math.abs(ry - pointerY);
            const wingV = wingDy < wingBandH ? (1 - wingDy / wingBandH) ** 1.1 : 0;
            const dr = r - centerRow;
            const rowInStencil = showStencil && Math.abs(dr) <= frameHalfH;

            for (let i = start; i < end; i += 1) {
              const hx = homeX[i] ?? 0;
              const hy = homeY[i] ?? 0;
              let dx = 0;
              let en = 0;

              if (hasRowMotion) {
                const rawDx = hx - pointerX;
                const distNorm = rawDx * impactDenom;
                const centerMask = Math.exp(-(distNorm * distNorm));
                let shiftMask = centerMask;
                let enMask = centerMask;
                if (wingV > 0.01) {
                  const wingNorm = rawDx * wingDenom;
                  const wingHoriz = 0.48 + 0.52 * Math.exp(-(wingNorm * wingNorm));
                  const wingShift = wingV * 0.48 * wingHoriz;
                  const wingEn = wingV * 0.36 * wingHoriz;
                  if (wingShift > shiftMask) shiftMask = wingShift;
                  if (wingEn > enMask) enMask = wingEn;
                }
                dx = sh * shiftMask;
                en = re * enMask;
              }

              if (rowInStencil) {
                const baseCol = Math.round(hx / cellX);
                const dcBase = baseCol - centerCol;
                if (Math.abs(dcBase) <= innerHalfW + 1 && Math.abs(dr) <= innerHalfH) {
                  dx *= 1 - stencilAlpha * 0.92;
                }
                const drawnCol = Math.round((hx + dx) / cellX);
                const dc = drawnCol - centerCol;
                if (Math.abs(dc) <= frameHalfW) {
                  if (isInsidePulseCutout(dc, dr)) {
                    if (stencilAlpha > 0.2) continue;
                  } else {
                    const fIdx = (dr + frameHalfH) * frameW + (dc + frameHalfW);
                    frameDrawn[fIdx] = 1;
                    const inCore = Math.abs(dc) <= innerHalfW + 1 && Math.abs(dr) <= innerHalfH + 1;
                    const edgeFade = inCore
                      ? 0.92
                      : (1 - Math.abs(dc) / (frameHalfW + 1.5)) *
                        (1 - Math.abs(dr) / (frameHalfH + 1.2));
                    en = Math.max(en, stencilAlpha * Math.min(1, edgeFade * 1.45) * 0.85);
                  }
                }
              }

              const totalLum = Math.max(0.04, Math.min(1, (lum[i] ?? 0) + en * 0.55));
              const palIdx = Math.min(
                PALETTE_STEPS - 1,
                Math.max(0, Math.floor(totalLum * (PALETTE_STEPS - 1))),
              );
              const scramble = en > 0.3 || (en > 0.14 && ((i + glitchTick) & 1) === 0);
              const glyphId = scramble
                ? (scanAtlasIds[(i + glitchTick) % scanLen] ?? 1)
                : (baseCharIdx[i] ?? 1);

              ctx.drawImage(
                atlasImg,
                glyphId * slotW,
                palIdx * slotH,
                slotW,
                slotH,
                Math.round((hx + dx) * dpr - halfSlotW),
                Math.round(hy * dpr - halfSlotH),
                slotW,
                slotH,
              );
            }
          }

          // 2. Fill empty background cells strictly inside the tight shifting halo framing PULSE
          if (showStencil) {
            for (let dr = -frameHalfH; dr <= frameHalfH; dr += 1) {
              const r = centerRow + dr;
              if (r < 1 || r >= rows - 1) continue;
              const vNorm = r / Math.max(1, rows - 1);
              const vFade =
                Math.min(1, Math.max(0, vNorm / 0.08)) *
                Math.min(1, Math.max(0, (1 - vNorm) / 0.14));
              if (vFade <= 0.04) continue;
              const sh = rowShift[r] ?? 0;
              const yNorm = Math.abs(dr) / (frameHalfH + 0.6);

              for (let dc = -frameHalfW; dc <= frameHalfW; dc += 1) {
                const c = centerCol + dc;
                if (c < 1 || c >= cols - 1) continue;
                if (isInsidePulseCutout(dc, dr)) continue;

                const fIdx = (dr + frameHalfH) * frameW + (dc + frameHalfW);
                if (frameDrawn[fIdx] === 1) continue;

                const inCore = Math.abs(dc) <= innerHalfW + 1 && Math.abs(dr) <= innerHalfH + 1;
                const xNorm = Math.abs(dc) / (frameHalfW + 0.8);
                const radial = xNorm * xNorm * 0.72 + yNorm * yNorm * 0.92;
                const n = hash2d(c, r);
                if (!inCore && radial > 0.76 + n * 0.34) continue;

                const hFade = isMobile ? 1 : Math.min(1, Math.max(0, c / (cols * 0.12)));
                const haloStrength =
                  (inCore ? 0.88 : Math.max(0, 1 - radial * 0.8)) * stencilAlpha * vFade * hFade;
                if (haloStrength < 0.08) continue;

                const hx = c * cellX + cellX * 0.5;
                const hy = r * cellY + cellY * 0.5;
                const dx = inCore
                  ? sh * (1 - stencilAlpha * 0.92) * 0.35
                  : sh * Math.max(0.25, 1 - xNorm * 0.5);
                if (isInsidePulseCutout(Math.round((hx + dx) / cellX) - centerCol, dr)) continue;

                const palIdx = Math.min(
                  PALETTE_STEPS - 1,
                  Math.max(1, Math.floor((0.32 + haloStrength * 0.62) * (PALETTE_STEPS - 1))),
                );
                const glyphId = scanAtlasIds[(c * 7 + r * 13 + glitchTick) % scanLen] ?? 1;

                ctx.drawImage(
                  atlasImg,
                  glyphId * slotW,
                  palIdx * slotH,
                  slotW,
                  slotH,
                  Math.round((hx + dx) * dpr - halfSlotW),
                  Math.round(hy * dpr - halfSlotH),
                  slotW,
                  slotH,
                );
              }
            }
          }

          ctx.restore();
          hasPrevDirty = true;
          prevClipY = curClipY;
          prevClipH = curClipH;
        } else {
          hasPrevDirty = false;
        }
      } else {
        hasPrevDirty = false;
      }

      if ((anyActive || stencilAlpha > 0.005 || targetStencil > 0) && !reducedMotion && visible) {
        raf = requestAnimationFrame(drawFrame);
      } else {
        running = false;
      }
    };

    const wake = () => {
      if (running || reducedMotion || !visible || document.hidden) return;
      running = true;
      lastFrameNow = performance.now();
      raf = requestAnimationFrame(drawFrame);
    };

    const rebuild = () => {
      width = wrap.clientWidth;
      height = wrap.clientHeight;
      rectDirty = true;
      if (width <= 0 || height <= 0) return;
      isMobile = window.innerWidth < 640;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      cellX = isMobile ? 5.2 : 6.0;
      cellY = isMobile ? 6.2 : 7.0;
      const fontPx = isMobile ? 6.6 : 7.6;

      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;

      atlas = buildGlyphAtlas(fontPx, dpr);
      if (loadedImg) {
        field = buildAsciiFieldFromRefMask(loadedImg, width, height, cellX, cellY, isMobile);
        bakeStaticBacking();
        blitFullStatic();
      }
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
      const pad = 48;
      if (
        e.clientX < rect.left - pad ||
        e.clientX > rect.right + pad ||
        e.clientY < rect.top - pad ||
        e.clientY > rect.bottom + pad
      ) {
        pointerInHero = false;
        pointerVx = 0;
        return;
      }
      const nextX = e.clientX - rect.left;
      const nextY = e.clientY - rect.top;
      pointerVx = pointerInHero ? Math.max(-42, Math.min(42, (nextX - pointerX) * 0.65)) : 0;
      pointerX = nextX;
      pointerY = nextY;
      pointerInHero = true;
      lastPtrMove = now;
      wake();
    };

    const onVisibilityChange = () => {
      if (document.hidden && running) {
        cancelAnimationFrame(raf);
        running = false;
      }
    };

    const img = new Image();
    img.src = "/hero-human-mask.png";
    img.onload = () => {
      loadedImg = img;
      rebuild();
    };

    let cancelled = false;
    document.fonts?.ready.then(() => {
      if (!cancelled) rebuild();
    });

    rebuild();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(rebuild) : null;
    ro?.observe(wrap);

    const io =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(
            (entries) => {
              const nowVis = entries[0]?.isIntersecting ?? true;
              if (nowVis === visible) return;
              visible = nowVis;
              if (!visible) {
                cancelAnimationFrame(raf);
                running = false;
              }
            },
            { threshold: 0.01 },
          )
        : null;
    io?.observe(wrap);

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("scroll", markRectDirty, { passive: true, capture: true });
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("scroll", markRectDirty, true);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      ro?.disconnect();
      io?.disconnect();
    };
  }, []);

  return (
    <div
      ref={wrapRef}
      aria-hidden="true"
      className="pointer-events-none absolute -top-10 left-1/2 z-0 h-[440px] w-screen -translate-x-1/2 opacity-45 sm:-top-16 sm:h-[600px] sm:opacity-100"
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
});

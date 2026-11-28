export const ANATOMICAL_LANDMARKS = {
  eyeLevelPct: 46,
  noseLevelPct: 64,
  mouthLevelPct: 80,
  neckLevelPct: 96,
};

export function clampHeadRatio(ratio, fallback = 1.35) {
  if (typeof ratio !== "number" || Number.isNaN(ratio) || ratio <= 0) {
    return fallback;
  }
  const rounded = Math.round(ratio * 100) / 100;
  return Math.max(1.25, Math.min(1.45, rounded));
}

export function computeDynamicGuideDimensions({
  calibratedProfile = null,
  faceBox = null,
  defaultWidth = 145,
  minWidth = 115,
  maxWidth = 210,
} = {}) {
  const headRatio = clampHeadRatio(
    calibratedProfile?.headRatio ||
      (faceBox && faceBox.w > 0 ? faceBox.h / faceBox.w : 1.35),
  );

  const baseWidth = faceBox?.w
    ? faceBox.w * 1.15
    : calibratedProfile?.headWidthPx
      ? calibratedProfile.headWidthPx * 1.15
      : defaultWidth;

  const guideWidth = Math.round(
    Math.min(maxWidth, Math.max(minWidth, baseWidth)),
  );
  const guideHeight = Math.round(guideWidth * headRatio);

  return { guideWidth, guideHeight, headRatio };
}

/**
 * Pure YCbCr chrominance scan isolating head, facial box, neck, and trapezius shoulders.
 * Runs cleanly over raw RGBA buffers (320x240 typical) without DOM dependencies.
 */
export function analyzeSkinMorphology(pixels, width, height, options = {}) {
  if (!pixels || width <= 0 || height <= 0) {
    return { detected: false };
  }

  const startX = Math.floor(width * (options.startXPct ?? 0.1));
  const endX = Math.floor(width * (options.endXPct ?? 0.9));
  const startY = Math.floor(height * (options.startYPct ?? 0.06));
  const endY = Math.floor(height * (options.endYPct ?? 0.94));
  const minSkinSamples = options.minSkinSamples ?? 140;

  const rowStats = {};
  let totalSkin = 0;

  for (let y = startY; y < endY; y += 4) {
    rowStats[y] = { count: 0, minX: width, maxX: 0 };
    for (let x = startX; x < endX; x += 4) {
      const idx = (y * width + x) * 4;
      const r = pixels[idx];
      const g = pixels[idx + 1];
      const b = pixels[idx + 2];

      const yVal = 0.299 * r + 0.587 * g + 0.114 * b;
      const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;

      if (
        cr >= 130 &&
        cr <= 175 &&
        cb >= 75 &&
        cb <= 130 &&
        yVal >= 25 &&
        yVal <= 245
      ) {
        totalSkin++;
        rowStats[y].count++;
        if (x < rowStats[y].minX) rowStats[y].minX = x;
        if (x > rowStats[y].maxX) rowStats[y].maxX = x;
      }
    }
  }

  if (totalSkin < minSkinSamples) {
    return { detected: false };
  }

  let headTopY = -1;
  for (let y = startY; y < endY; y += 4) {
    if (rowStats[y].count >= 3) {
      headTopY = y;
      break;
    }
  }

  if (headTopY < 0) {
    return { detected: false };
  }

  let maxFaceW = 0;
  let faceMinX = width;
  let faceMaxX = 0;
  let chinY = Math.min(endY, headTopY + 120);

  for (let y = headTopY; y < endY; y += 4) {
    if (rowStats[y].count >= 3) {
      const w = rowStats[y].maxX - rowStats[y].minX;
      if (maxFaceW > 55 && w > maxFaceW * 1.35) {
        chinY = y;
        break;
      }
      if (w > maxFaceW) {
        maxFaceW = w;
      }
      if (rowStats[y].minX < faceMinX) faceMinX = rowStats[y].minX;
      if (rowStats[y].maxX > faceMaxX) faceMaxX = rowStats[y].maxX;
      chinY = y;
    }
  }

  const faceW = Math.max(55, Math.min(180, maxFaceW || faceMaxX - faceMinX));
  const rawFaceH = Math.max(60, chinY - headTopY);
  const headRatio = clampHeadRatio(rawFaceH / faceW);
  const faceH = Math.round(faceW * headRatio);

  const cx = (faceMinX + faceMaxX) / 2;
  const cy = headTopY + faceH * 0.5;

  const faceX = Math.max(0, Math.round(cx - faceW / 2));
  const faceBox = {
    x: faceX,
    y: Math.max(0, headTopY),
    w: Math.max(1, Math.min(width - faceX, faceW)),
    h: Math.max(1, Math.min(height - headTopY, faceH)),
  };

  const neckW = Math.round(faceW * 0.62);
  const neckH = Math.round(faceH * 0.35);
  const neckX = Math.max(0, Math.round(cx - neckW / 2));
  const neckY = Math.min(height - 20, faceBox.y + faceBox.h);
  const neckBox = {
    x: neckX,
    y: neckY,
    w: Math.max(1, Math.min(width - neckX, neckW)),
    h: Math.max(1, Math.min(height - neckY, Math.max(25, neckH))),
  };

  let minShoulderX = Math.max(0, Math.round(cx - faceW * 1.35));
  let maxShoulderX = Math.min(width, Math.round(cx + faceW * 1.35));

  for (let y = chinY; y < endY; y += 4) {
    if (rowStats[y]?.count >= 3) {
      if (rowStats[y].minX < minShoulderX) minShoulderX = rowStats[y].minX;
      if (rowStats[y].maxX > maxShoulderX) maxShoulderX = rowStats[y].maxX;
    }
  }

  const shoulderSpan = Math.max(
    Math.round(faceW * 2.2),
    maxShoulderX - minShoulderX,
  );
  const shoulders = {
    span: Math.min(width, shoulderSpan),
    leftX: Math.max(0, Math.round(cx - shoulderSpan * 0.5)),
    rightX: Math.min(width, Math.round(cx + shoulderSpan * 0.5)),
    y: Math.round(neckBox.y + neckBox.h * 0.4),
    bottomY: height,
  };

  return {
    detected: true,
    cx,
    cy,
    faceW,
    faceH,
    headRatio,
    shoulderSpan: Math.round(shoulderSpan),
    faceBox,
    neckBox,
    shoulders,
  };
}

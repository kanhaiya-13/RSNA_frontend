'use client';

import { useRef, useEffect, useCallback } from 'react';

export interface MRICanvasProps {
  sliceIndex: number;
  sliceCount: number;
  plane: 'sagittal' | 'coronal' | 'axial';
  windowWidth: number;
  windowCenter: number;
  zoom: number;
  pan: { x: number; y: number };
  inverted: boolean;
  activeTool?: 'wl' | 'pan' | 'zoom' | 'crosshair';
  cursorPos?: { x: number; y: number } | null;
  patientIdMasked?: string;
  studyDate?: string;
  width?: number;
  height?: number;
}

// Generate realistic anatomical MRI slice intensity buffer (0 - 255)
function generateRawSliceData(
  w: number,
  h: number,
  sliceIndex: number,
  sliceCount: number,
  plane: string,
  seed: number
): Uint8Array {
  const raw = new Uint8Array(w * h);

  function seededRandom(s: number) {
    const x = Math.sin(s) * 10000;
    return x - Math.floor(x);
  }

  const cx = w / 2;
  const cy = h / 2;
  const rx = plane === 'axial' ? w * 0.38 : plane === 'coronal' ? w * 0.33 : w * 0.30;
  const ry = plane === 'axial' ? h * 0.38 : plane === 'coronal' ? h * 0.44 : h * 0.42;

  // Normalized slice z depth (-1.0 to 1.0)
  const zNorm = ((sliceIndex / Math.max(1, sliceCount - 1)) - 0.5) * 2;
  const zFactor = Math.cos(zNorm * (Math.PI / 2.2));

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const dx = (x - cx) / (rx * (0.8 + 0.25 * zFactor));
      const dy = (y - cy) / (ry * (0.8 + 0.25 * zFactor));
      const dist = Math.sqrt(dx * dx + dy * dy);

      // Subcutaneous fat outer boundary
      const outerDist = Math.sqrt(
        ((x - cx) / (rx * 1.35)) ** 2 + ((y - cy) / (ry * 1.35)) ** 2
      );

      let intensity = 0;

      if (outerDist <= 1.0 && dist > 1.0) {
        // Bright subcutaneous fat layer
        const fatNoise = seededRandom(seed + x * 0.02 + y * 0.015) * 35;
        intensity = 205 + fatNoise;
      } else if (dist <= 1.0) {
        // Femoral / tibial condyle structures
        const condyleOffsetY = plane === 'coronal' ? h * 0.08 : h * 0.1;
        const condyleOffsetX = plane === 'sagittal' ? w * 0.04 : w * 0.14;

        // Distal femur (top bone)
        const femurDist = Math.sqrt(
          ((x - (cx - condyleOffsetX)) / (rx * 0.42)) ** 2 +
          ((y - (cy - condyleOffsetY)) / (ry * 0.35)) ** 2
        );
        const femurDistR = Math.sqrt(
          ((x - (cx + condyleOffsetX)) / (rx * 0.42)) ** 2 +
          ((y - (cy - condyleOffsetY)) / (ry * 0.35)) ** 2
        );

        // Proximal tibia (bottom bone)
        const tibiaDist = Math.sqrt(
          ((x - cx) / (rx * 0.72)) ** 2 +
          ((y - (cy + condyleOffsetY + 15)) / (ry * 0.38)) ** 2
        );

        // Joint space / cartilage / meniscus / cruciate ligaments
        const isJointSpace = Math.abs(y - cy) < (plane === 'axial' ? h * 0.08 : h * 0.05);

        if (isJointSpace) {
          // Meniscus (wedge shaped, low signal on T1/T2, sharp contrast)
          const meniscusPos = Math.abs(x - cx) / (rx * 0.85);
          if (meniscusPos > 0.45 && meniscusPos < 0.88) {
            intensity = 25 + seededRandom(seed + x * 0.5 + y * 0.4) * 20; // Dark meniscus fibrocartilage
          } else {
            // Synovial fluid / articular cartilage
            intensity = 160 + seededRandom(seed + x * 0.1 + y * 0.1) * 45;
          }
        } else if (femurDist <= 1.0 || femurDistR <= 1.0 || tibiaDist <= 1.0) {
          // Cortical bone edge vs trabecular marrow
          const minBoneEdge = Math.min(femurDist, femurDistR, tibiaDist);
          if (minBoneEdge > 0.88) {
            intensity = 20 + seededRandom(seed + x + y) * 15; // Dark cortical bone outline
          } else {
            // Fatty marrow inside bone
            const trabeculae = seededRandom(seed + x * 0.8 + y * 0.6) * 35;
            intensity = 110 + trabeculae + seededRandom(seed + y * 0.05) * 40;
          }
        } else {
          // Soft tissue / muscle / tendons
          const muscle = 60 + seededRandom(seed + x * 0.2 + y * 0.25) * 30;
          intensity = muscle;
        }
      } else {
        // Background air & minimal coil noise
        intensity = seededRandom(seed + x * 0.3 + y * 0.3) * 12;
      }

      // Mild radial coil sensitivity shading
      const vignette = Math.max(0.2, 1 - 0.25 * Math.max(0, outerDist - 0.9));
      raw[idx] = Math.min(255, Math.max(0, Math.round(intensity * vignette)));
    }
  }

  return raw;
}

export default function MRICanvas({
  sliceIndex,
  sliceCount,
  plane,
  windowWidth,
  windowCenter,
  zoom,
  pan,
  inverted,
  activeTool = 'wl',
  cursorPos = null,
  patientIdMasked = 'PT-KNEE-4407',
  studyDate = '2026-10-13',
  width = 512,
  height = 512,
}: MRICanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rawCacheRef = useRef<Uint8Array | null>(null);
  const lastKeyRef = useRef<string>('');

  const currentKey = `${plane}-${sliceIndex}-${sliceCount}-${width}-${height}`;

  // Generate or retrieve raw intensity buffer
  if (lastKeyRef.current !== currentKey || !rawCacheRef.current) {
    const seed = sliceIndex * 157 + plane.charCodeAt(0) * 37 + sliceCount * 13;
    rawCacheRef.current = generateRawSliceData(width, height, sliceIndex, sliceCount, plane, seed);
    lastKeyRef.current = currentKey;
  }

  const render = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !rawCacheRef.current) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const raw = rawCacheRef.current;

    // 1. Create transformed pixel buffer applying DICOM Window/Level
    const offscreen = document.createElement('canvas');
    offscreen.width = width;
    offscreen.height = height;
    const offCtx = offscreen.getContext('2d');
    if (!offCtx) return;

    const imgData = offCtx.createImageData(width, height);
    const d = imgData.data;

    // Standard DICOM Window/Level formula
    const winWidth = Math.max(1, windowWidth);
    const lower = windowCenter - winWidth / 2;
    const slope = 255 / winWidth;

    for (let i = 0; i < raw.length; i++) {
      const val = raw[i];
      let displayVal = Math.round((val - lower) * slope);
      if (displayVal < 0) displayVal = 0;
      if (displayVal > 255) displayVal = 255;

      if (inverted) {
        displayVal = 255 - displayVal;
      }

      const p = i * 4;
      d[p] = displayVal;
      d[p + 1] = displayVal;
      d[p + 2] = displayVal;
      d[p + 3] = 255;
    }

    offCtx.putImageData(imgData, 0, 0);

    // 2. Clear main viewport canvas
    ctx.save();
    ctx.fillStyle = '#020406';
    ctx.fillRect(0, 0, width, height);

    // 3. Apply Zoom and Pan transform
    ctx.imageSmoothingEnabled = zoom > 1.2;
    ctx.imageSmoothingQuality = 'high';

    ctx.translate(width / 2 + pan.x, height / 2 + pan.y);
    ctx.scale(zoom, zoom);
    ctx.translate(-width / 2, -height / 2);

    ctx.drawImage(offscreen, 0, 0);
    ctx.restore();

    // 4. Draw Clinical DICOM PACS Corner Overlays (HUD)
    ctx.save();
    ctx.font = '11px "JetBrains Mono", Menlo, Consolas, monospace';
    ctx.textBaseline = 'top';

    // Top-Left: Patient & Acquisition tags
    ctx.fillStyle = 'rgba(78, 222, 168, 0.95)'; // Medical cyan-green
    ctx.fillText(`${patientIdMasked}`, 12, 12);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.fillText(`MR KNEE · 3.0T`, 12, 26);
    ctx.fillText(`Date: ${studyDate}`, 12, 40);

    // Top-Right: Series Plane & Slice indices
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255, 204, 0, 0.95)'; // Amber tag
    ctx.fillText(plane.toUpperCase(), width - 12, 12);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
    ctx.fillText(`Slice ${sliceIndex + 1} / ${sliceCount}`, width - 12, 26);
    ctx.fillText(`Thk: 3.0mm  FOV: 224mm`, width - 12, 40);

    // Bottom-Left: Viewport Geometry (Zoom & Pan)
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.fillText(`Zoom: ${Math.round(zoom * 100)}%`, 12, height - 26);
    ctx.fillText(`Pan: (${Math.round(pan.x)}, ${Math.round(pan.y)})`, 12, height - 12);

    // Bottom-Right: Window / Level & Polarity
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    const invTag = inverted ? ' [INV]' : '';
    ctx.fillText(`W: ${Math.round(windowWidth)}  L: ${Math.round(windowCenter)}${invTag}`, width - 12, height - 12);
    ctx.fillText(`Res: ${width}×${height}`, width - 12, height - 26);

    // 5. Draw Crosshair / Cursor Inspector if active
    if (activeTool === 'crosshair' && cursorPos) {
      const { x: mouseX, y: mouseY } = cursorPos;
      ctx.strokeStyle = 'rgba(78, 222, 168, 0.55)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);

      // Horizontal crosshair line
      ctx.beginPath();
      ctx.moveTo(0, mouseY);
      ctx.lineTo(width, mouseY);
      ctx.stroke();

      // Vertical crosshair line
      ctx.beginPath();
      ctx.moveTo(mouseX, 0);
      ctx.lineTo(mouseX, height);
      ctx.stroke();
      ctx.setLineDash([]);

      // Pixel coordinate / intensity tooltip
      const imgX = Math.round((mouseX - (width / 2 + pan.x)) / zoom + width / 2);
      const imgY = Math.round((mouseY - (height / 2 + pan.y)) / zoom + height / 2);
      let pixelVal = 'N/A';
      if (imgX >= 0 && imgX < width && imgY >= 0 && imgY < height) {
        pixelVal = raw[imgY * width + imgX]?.toString() ?? 'N/A';
      }

      ctx.fillStyle = 'rgba(0, 0, 0, 0.8)';
      ctx.fillRect(mouseX + 10, mouseY + 10, 110, 36);
      ctx.strokeStyle = 'rgba(78, 222, 168, 0.8)';
      ctx.strokeRect(mouseX + 10, mouseY + 10, 110, 36);

      ctx.fillStyle = '#4edea8';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(`X:${imgX} Y:${imgY}`, mouseX + 16, mouseY + 14);
      ctx.fillText(`Val: ${pixelVal} HU`, mouseX + 16, mouseY + 26);
    }

    ctx.restore();
  }, [
    width,
    height,
    windowWidth,
    windowCenter,
    zoom,
    pan,
    inverted,
    activeTool,
    cursorPos,
    patientIdMasked,
    studyDate,
    plane,
    sliceIndex,
    sliceCount,
  ]);

  useEffect(() => {
    render();
  }, [render]);

  return (
    <canvas
      ref={canvasRef}
      width={width}
      height={height}
      style={{
        display: 'block',
        width: '100%',
        height: '100%',
        objectFit: 'contain',
        backgroundColor: '#020406',
      }}
    />
  );
}

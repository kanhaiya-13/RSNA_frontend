'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { Types } from '@cornerstonejs/core';

export interface CornerstoneCanvasProps {
  dicomImageIds: string[];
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
  seriesDescription?: string;
}

let csInitPromise: Promise<typeof import('@cornerstonejs/core')> | null = null;

async function ensureCornerstoneInitialized() {
  if (!csInitPromise) {
    csInitPromise = (async () => {
      const cornerstone = await import('@cornerstonejs/core');
      const dicomImageLoader = (await import('@cornerstonejs/dicom-image-loader')).default;
      await cornerstone.init();
      dicomImageLoader.init();
      return cornerstone;
    })();
  }
  return csInitPromise;
}

function cross(a: Types.Point3, b: Types.Point3): Types.Point3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalize(v: Types.Point3): Types.Point3 {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

export default function CornerstoneCanvas({
  dicomImageIds,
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
  patientIdMasked = 'PT-KNEE',
  studyDate = '',
  seriesDescription = '',
}: CornerstoneCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const renderingEngineRef = useRef<Types.IRenderingEngine | null>(null);
  const viewportIdRef = useRef<string>(`cs-vp-${useId().replace(/[^a-zA-Z0-9]/g, '')}`);
  const engineIdRef = useRef<string>(`cs-eng-${useId().replace(/[^a-zA-Z0-9]/g, '')}`);
  const initialCameraRef = useRef<Types.ICamera | null>(null);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Initialize RenderingEngine & load stack when dicomImageIds change
  useEffect(() => {
    let cancelled = false;

    async function setup() {
      const el = containerRef.current;
      if (!el || dicomImageIds.length === 0) return;

      try {
        setLoadError(null);
        const cornerstone = await ensureCornerstoneInitialized();
        if (cancelled) return;

        let engine = renderingEngineRef.current;
        if (!engine) {
          engine = new cornerstone.RenderingEngine(engineIdRef.current);
          renderingEngineRef.current = engine;
        }

        engine.enableElement({
          viewportId: viewportIdRef.current,
          type: cornerstone.Enums.ViewportType.STACK,
          element: el,
          defaultOptions: {
            background: [0.008, 0.016, 0.024],
          },
        });

        const viewport = engine.getViewport(viewportIdRef.current) as Types.IStackViewport;
        const clamped = Math.max(0, Math.min(dicomImageIds.length - 1, sliceIndex));
        await viewport.setStack(dicomImageIds, clamped);
        if (cancelled) return;

        viewport.resetCamera();
        const cam = viewport.getCamera();
        initialCameraRef.current = {
          ...cam,
          position: cam.position ? ([...cam.position] as Types.Point3) : undefined,
          focalPoint: cam.focalPoint ? ([...cam.focalPoint] as Types.Point3) : undefined,
          viewUp: cam.viewUp ? ([...cam.viewUp] as Types.Point3) : undefined,
          viewPlaneNormal: cam.viewPlaneNormal
            ? ([...cam.viewPlaneNormal] as Types.Point3)
            : undefined,
        };

        viewport.setProperties({
          voiRange: {
            lower: windowCenter - windowWidth / 2,
            upper: windowCenter + windowWidth / 2,
          },
          invert: inverted,
        });
        viewport.render();
        setReady(true);
      } catch (err: any) {
        if (!cancelled) {
          setLoadError(err?.message || 'Failed to initialize Cornerstone3D viewport.');
        }
      }
    }

    setup();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dicomImageIds]);

  // Cleanup RenderingEngine on unmount
  useEffect(() => {
    return () => {
      try {
        renderingEngineRef.current?.destroy();
      } catch {
        // ignore cleanup error
      }
      renderingEngineRef.current = null;
    };
  }, []);

  // Sync slice index
  useEffect(() => {
    if (!ready || !renderingEngineRef.current || dicomImageIds.length === 0) return;
    const viewport = renderingEngineRef.current.getViewport(
      viewportIdRef.current
    ) as Types.IStackViewport | undefined;
    if (!viewport) return;
    const clamped = Math.max(0, Math.min(dicomImageIds.length - 1, sliceIndex));
    if (viewport.getCurrentImageIdIndex() !== clamped) {
      viewport.setImageIdIndex(clamped).then(() => viewport.render()).catch(() => {});
    }
  }, [ready, sliceIndex, dicomImageIds.length]);

  // Sync Window/Level & Invert
  useEffect(() => {
    if (!ready || !renderingEngineRef.current) return;
    const viewport = renderingEngineRef.current.getViewport(
      viewportIdRef.current
    ) as Types.IStackViewport | undefined;
    if (!viewport) return;
    viewport.setProperties({
      voiRange: {
        lower: windowCenter - windowWidth / 2,
        upper: windowCenter + windowWidth / 2,
      },
      invert: inverted,
    });
    viewport.render();
  }, [ready, windowWidth, windowCenter, inverted]);

  // Sync Zoom & Pan
  useEffect(() => {
    if (!ready || !renderingEngineRef.current || !initialCameraRef.current || !containerRef.current) {
      return;
    }
    const viewport = renderingEngineRef.current.getViewport(
      viewportIdRef.current
    ) as Types.IStackViewport | undefined;
    if (!viewport) return;

    const base = initialCameraRef.current;
    if (!base.parallelScale || !base.focalPoint || !base.position || !base.viewUp || !base.viewPlaneNormal) {
      return;
    }

    const newParallelScale = base.parallelScale / Math.max(0.1, zoom);
    const elHeight = Math.max(1, containerRef.current.clientHeight);
    const worldPerPixel = (2 * newParallelScale) / elHeight;

    const viewUp = normalize(base.viewUp);
    const viewRight = normalize(cross(viewUp, base.viewPlaneNormal));

    const dxWorld = -pan.x * worldPerPixel;
    const dyWorld = pan.y * worldPerPixel;

    const nextFocal: Types.Point3 = [
      base.focalPoint[0] + dxWorld * viewRight[0] + dyWorld * viewUp[0],
      base.focalPoint[1] + dxWorld * viewRight[1] + dyWorld * viewUp[1],
      base.focalPoint[2] + dxWorld * viewRight[2] + dyWorld * viewUp[2],
    ];
    const nextPos: Types.Point3 = [
      base.position[0] + dxWorld * viewRight[0] + dyWorld * viewUp[0],
      base.position[1] + dxWorld * viewRight[1] + dyWorld * viewUp[1],
      base.position[2] + dxWorld * viewRight[2] + dyWorld * viewUp[2],
    ];

    viewport.setCamera({
      ...base,
      parallelScale: newParallelScale,
      focalPoint: nextFocal,
      position: nextPos,
    });
    viewport.render();
  }, [ready, zoom, pan]);

  if (loadError) {
    return (
      <div className="empty-state">
        <div className="empty-state-icon">⚠️</div>
        <div className="empty-state-title">DICOM viewer error</div>
        <div style={{ fontSize: 12, opacity: 0.75 }}>{loadError}</div>
      </div>
    );
  }

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%', minHeight: 460 }}>
      <div
        ref={containerRef}
        style={{ width: '100%', height: '100%', minHeight: 460, background: '#020406' }}
      />

      {/* PACS HUD Overlay */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          fontFamily: '"JetBrains Mono", Menlo, Consolas, monospace',
          fontSize: 11,
          lineHeight: 1.35,
          padding: 12,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
          <div>
            <div style={{ color: 'rgba(78, 222, 168, 0.95)' }}>{patientIdMasked}</div>
            <div style={{ color: 'rgba(255, 255, 255, 0.65)' }}>
              {seriesDescription || 'MR KNEE · DICOM'}
            </div>
            {studyDate && <div style={{ color: 'rgba(255, 255, 255, 0.65)' }}>Date: {studyDate}</div>}
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ color: 'rgba(255, 204, 0, 0.95)' }}>{plane.toUpperCase()}</div>
            <div style={{ color: 'rgba(255, 255, 255, 0.75)' }}>
              Slice {sliceIndex + 1} / {sliceCount}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
          <div style={{ color: 'rgba(255, 255, 255, 0.65)' }}>
            <div>Zoom: {Math.round(zoom * 100)}%</div>
            <div>
              Pan: ({Math.round(pan.x)}, {Math.round(pan.y)})
            </div>
          </div>
          <div style={{ textAlign: 'right', color: 'rgba(255, 255, 255, 0.85)' }}>
            W: {Math.round(windowWidth)} &nbsp;L: {Math.round(windowCenter)}
            {inverted ? ' [INV]' : ''}
          </div>
        </div>

        {activeTool === 'crosshair' && cursorPos && (
          <>
            <div
              style={{
                position: 'absolute',
                left: 0,
                right: 0,
                top: cursorPos.y,
                borderTop: '1px dashed rgba(78, 222, 168, 0.55)',
              }}
            />
            <div
              style={{
                position: 'absolute',
                top: 0,
                bottom: 0,
                left: cursorPos.x,
                borderLeft: '1px dashed rgba(78, 222, 168, 0.55)',
              }}
            />
          </>
        )}
      </div>
    </div>
  );
}

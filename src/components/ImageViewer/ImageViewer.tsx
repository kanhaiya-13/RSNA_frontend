'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import dynamic from 'next/dynamic';
import { Series } from '@/data/mockData';
import { useAppState } from '@/context/AppStateContext';
import MRICanvas from './MRICanvas';
import styles from './ImageViewer.module.css';

const CornerstoneCanvas = dynamic(() => import('./CornerstoneCanvas'), { ssr: false });

interface ImageViewerProps {
  caseId: string;
  series: Series[];
  aiSignalShown: boolean;
  patientIdMasked?: string;
  studyDate?: string;
  isUploaded?: boolean;
  hasSpatialHeatmap?: boolean;
}

type ViewerTool = 'wl' | 'pan' | 'zoom' | 'crosshair';

interface PresetWL {
  name: string;
  w: number;
  l: number;
}

const WL_PRESETS: PresetWL[] = [
  { name: 'Default Knee', w: 350, l: 150 },
  { name: 'Bone Detail', w: 1000, l: 350 },
  { name: 'Soft Tissue', w: 450, l: 180 },
  { name: 'Fluid / Effusion', w: 200, l: 80 },
  { name: 'High Contrast', w: 160, l: 120 },
];

export default function ImageViewer({
  caseId,
  series,
  aiSignalShown,
  patientIdMasked = 'PT-KNEE-4407',
  studyDate = '2026-10-13',
  isUploaded = false,
  hasSpatialHeatmap = false,
}: ImageViewerProps) {
  const { getCaseLocalState, setActiveSeries, setCurrentSlice, setAiSignal } = useAppState();
  const local = getCaseLocalState(caseId);
  const containerRef = useRef<HTMLDivElement>(null);

  // Active Series & Slice Count
  const activeSeries = series.find(s => s.seriesId === local.activeSeriesId) ?? series[0];
  const sliceCount = activeSeries?.sliceCount ?? 24;

  // DICOM Viewer State
  const [activeTool, setActiveTool] = useState<ViewerTool>('wl');
  const [windowWidth, setWindowWidth] = useState<number>(350);
  const [windowCenter, setWindowCenter] = useState<number>(150);
  const [zoom, setZoom] = useState<number>(1.0);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [inverted, setInverted] = useState<boolean>(false);
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number } | null>(null);

  // Cine playback loop
  const [isPlayingCine, setIsPlayingCine] = useState<boolean>(false);
  const cineIntervalRef = useRef<NodeJS.Timeout | null>(null);

  // Mouse interaction refs
  const isDraggingRef = useRef<boolean>(false);
  const dragStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragToolRef = useRef<ViewerTool>('wl');

  // Handle Cine Play/Pause
  const toggleCine = useCallback(() => {
    setIsPlayingCine(prev => !prev);
  }, []);

  useEffect(() => {
    if (isPlayingCine) {
      cineIntervalRef.current = setInterval(() => {
        setCurrentSlice(caseId, (local.currentSliceIndex + 1) % sliceCount);
      }, 120); // ~8.3 fps cine playback
    } else if (cineIntervalRef.current) {
      clearInterval(cineIntervalRef.current);
      cineIntervalRef.current = null;
    }
    return () => {
      if (cineIntervalRef.current) clearInterval(cineIntervalRef.current);
    };
  }, [isPlayingCine, caseId, local.currentSliceIndex, sliceCount, setCurrentSlice]);

  // Handle Mouse Wheel (Slice scrub or Ctrl+Zoom)
  const handleWheel = useCallback((e: React.WheelEvent) => {
    e.preventDefault();
    if (e.ctrlKey) {
      // Zoom
      const factor = e.deltaY > 0 ? 0.9 : 1.1;
      setZoom(z => Math.max(0.4, Math.min(6.0, z * factor)));
    } else {
      // Scrub slices
      const delta = e.deltaY > 0 ? 1 : -1;
      const next = Math.max(0, Math.min(sliceCount - 1, local.currentSliceIndex + delta));
      setCurrentSlice(caseId, next);
    }
  }, [caseId, local.currentSliceIndex, sliceCount, setCurrentSlice]);

  // Mouse drag handlers
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button === 2) {
      // Right-click shortcut: Window/Level
      e.preventDefault();
      dragToolRef.current = 'wl';
    } else if (e.button === 1) {
      // Middle-click shortcut: Pan
      e.preventDefault();
      dragToolRef.current = 'pan';
    } else {
      dragToolRef.current = activeTool;
    }

    isDraggingRef.current = true;
    dragStartRef.current = { x: e.clientX, y: e.clientY };
  }, [activeTool]);

  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (rect) {
      setCursorPos({
        x: Math.round(e.clientX - rect.left),
        y: Math.round(e.clientY - rect.top),
      });
    }

    if (!isDraggingRef.current) return;

    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    dragStartRef.current = { x: e.clientX, y: e.clientY };

    const tool = dragToolRef.current;

    if (tool === 'wl') {
      // Horizontal drag = Window Width, Vertical drag = Window Center
      setWindowWidth(w => Math.max(10, Math.min(2500, w + dx * 2)));
      setWindowCenter(c => Math.max(-200, Math.min(1000, c - dy * 2)));
    } else if (tool === 'pan') {
      setPan(p => ({ x: p.x + dx, y: p.y + dy }));
    } else if (tool === 'zoom') {
      const zoomDelta = -dy * 0.01;
      setZoom(z => Math.max(0.4, Math.min(6.0, z + zoomDelta)));
    }
  }, []);

  const handleMouseUp = useCallback(() => {
    isDraggingRef.current = false;
  }, []);

  const handleMouseLeave = useCallback(() => {
    isDraggingRef.current = false;
    setCursorPos(null);
  }, []);

  // Reset viewport & tools
  const handleReset = useCallback(() => {
    setWindowWidth(350);
    setWindowCenter(150);
    setZoom(1.0);
    setPan({ x: 0, y: 0 });
    setInverted(false);
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      // Avoid if user is typing in an input
      if (['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement)?.tagName)) return;

      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        setCurrentSlice(caseId, Math.min(sliceCount - 1, local.currentSliceIndex + 1));
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        setCurrentSlice(caseId, Math.max(0, local.currentSliceIndex - 1));
      } else if (e.key.toLowerCase() === 'w') {
        setActiveTool('wl');
      } else if (e.key.toLowerCase() === 'p') {
        setActiveTool('pan');
      } else if (e.key.toLowerCase() === 'z') {
        setActiveTool('zoom');
      } else if (e.key.toLowerCase() === 'c') {
        setActiveTool('crosshair');
      } else if (e.key.toLowerCase() === 'i') {
        setInverted(inv => !inv);
      } else if (e.key.toLowerCase() === 'r') {
        handleReset();
      } else if (e.code === 'Space') {
        e.preventDefault();
        toggleCine();
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [caseId, local.currentSliceIndex, sliceCount, setCurrentSlice, handleReset, toggleCine]);

  const planes: Array<'sagittal' | 'coronal' | 'axial'> = ['sagittal', 'coronal', 'axial'];

  return (
    <div className={styles.viewer}>
      {/* Top Main Toolbar */}
      <div className={styles.toolbar}>
        {/* Series Switcher Tabs */}
        <div className={styles.seriesTabs}>
          {isUploaded
            ? series.map((s, idx) => {
                const label = s.seriesDescription || `${s.plane.charAt(0).toUpperCase() + s.plane.slice(1)} #${idx + 1}`;
                return (
                  <button
                    key={s.seriesId}
                    id={`series-tab-${s.seriesId}`}
                    className={`${styles.seriesTab} ${activeSeries?.seriesId === s.seriesId ? styles.seriesTabActive : ''}`}
                    onClick={() => setActiveSeries(caseId, s.seriesId)}
                    title={`${label} (${s.sliceCount} slices)`}
                  >
                    <span className={styles.planeLabel}>{label} ({s.sliceCount})</span>
                  </button>
                );
              })
            : planes.map(plane => {
                const s = series.find(ser => ser.plane === plane);
                const missing = !s;
                return (
                  <button
                    key={plane}
                    id={`series-tab-${plane}`}
                    className={`${styles.seriesTab} ${activeSeries?.plane === plane ? styles.seriesTabActive : ''} ${missing ? styles.seriesTabDisabled : ''}`}
                    disabled={missing}
                    onClick={() => s && setActiveSeries(caseId, s.seriesId)}
                    title={missing ? `${plane} series not available` : `${plane.toUpperCase()} Series`}
                  >
                    <span className={styles.planeLabel}>{plane.charAt(0).toUpperCase() + plane.slice(1)}</span>
                    {missing && <span className={styles.missingTag}>N/A</span>}
                  </button>
                );
              })}
        </div>

        {/* AI Findings Toggle — hidden for uploaded cases when no spatial heatmap exists */}
        {(!isUploaded || hasSpatialHeatmap) && (
          <button
            id="ai-signal-toggle"
            className={styles.aiToggleBtn}
            onClick={() => setAiSignal(caseId, !aiSignalShown)}
          >
            <div className={`toggle-track ${aiSignalShown ? 'on' : ''}`}>
              <div className="toggle-thumb" />
            </div>
            <span className={styles.aiToggleLabel}>
              AI Heatmap: <strong>{aiSignalShown ? 'Shown' : 'Hidden'}</strong>
            </span>
          </button>
        )}
      </div>

      {/* Secondary Medical PACS Tool Bar */}
      <div className={styles.pacsToolBar}>
        <div className={styles.toolButtonGroup}>
          {/* Tool Selectors */}
          <button
            className={`${styles.toolBtn} ${activeTool === 'wl' ? styles.toolBtnActive : ''}`}
            onClick={() => setActiveTool('wl')}
            title="Window/Level (Click & Drag contrast/brightness) [W]"
          >
            <span className={styles.toolIcon}>◐</span> W/L
          </button>

          <button
            className={`${styles.toolBtn} ${activeTool === 'pan' ? styles.toolBtnActive : ''}`}
            onClick={() => setActiveTool('pan')}
            title="Pan (Drag viewport) [P]"
          >
            <span className={styles.toolIcon}>✥</span> Pan
          </button>

          <button
            className={`${styles.toolBtn} ${activeTool === 'zoom' ? styles.toolBtnActive : ''}`}
            onClick={() => setActiveTool('zoom')}
            title="Zoom (Drag up/down to scale) [Z]"
          >
            <span className={styles.toolIcon}>🔍</span> Zoom
          </button>

          <button
            className={`${styles.toolBtn} ${activeTool === 'crosshair' ? styles.toolBtnActive : ''}`}
            onClick={() => setActiveTool('crosshair')}
            title="Pixel Inspector & Crosshairs [C]"
          >
            <span className={styles.toolIcon}>✛</span> Inspector
          </button>
        </div>

        {/* Preset Selector */}
        <div className={styles.presetGroup}>
          <select
            className={styles.presetSelect}
            aria-label="Window/Level Presets"
            onChange={e => {
              const preset = WL_PRESETS.find(p => p.name === e.target.value);
              if (preset) {
                setWindowWidth(preset.w);
                setWindowCenter(preset.l);
              }
            }}
            value={WL_PRESETS.find(p => p.w === windowWidth && p.l === windowCenter)?.name || 'custom'}
          >
            <option value="custom" disabled>W/L Presets...</option>
            {WL_PRESETS.map(p => (
              <option key={p.name} value={p.name}>
                {p.name} ({p.w}/{p.l})
              </option>
            ))}
          </select>

          <button
            className={`${styles.toolBtn} ${inverted ? styles.toolBtnActive : ''}`}
            onClick={() => setInverted(inv => !inv)}
            title="Invert Grayscale Polarity [I]"
          >
            INV
          </button>

          <button
            className={styles.toolBtn}
            onClick={handleReset}
            title="Reset Viewport & Contrast [R]"
          >
            Reset
          </button>
        </div>

        {/* Cine Loop Button */}
        <div className={styles.cineControls}>
          <button
            className={`${styles.cineBtn} ${isPlayingCine ? styles.cineBtnActive : ''}`}
            onClick={toggleCine}
            title="Cine Loop Auto-Scrub [Space]"
          >
            {isPlayingCine ? '⏸ Pause' : '▶ Cine'}
          </button>
        </div>
      </div>

      {/* Main Interactive Canvas Area */}
      <div
        ref={containerRef}
        className={`${styles.canvasWrap} ${styles[`tool_${activeTool}`]}`}
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseLeave}
        onContextMenu={e => e.preventDefault()}
      >
        {activeSeries ? (
          activeSeries.dicomImageIds?.length ? (
            <CornerstoneCanvas
              dicomImageIds={activeSeries.dicomImageIds}
              sliceIndex={local.currentSliceIndex}
              sliceCount={sliceCount}
              plane={activeSeries.plane}
              windowWidth={windowWidth}
              windowCenter={windowCenter}
              zoom={zoom}
              pan={pan}
              inverted={inverted}
              activeTool={activeTool}
              cursorPos={cursorPos}
              patientIdMasked={patientIdMasked}
              studyDate={studyDate}
              seriesDescription={activeSeries.seriesDescription}
            />
          ) : isUploaded ? (
            <div className="empty-state">
              <div className="empty-state-icon">📁</div>
              <div className="empty-state-title">Re-upload to view</div>
              <div style={{ fontSize: 12, opacity: 0.7 }}>
                Uploaded DICOM files are kept in browser memory for this session only.
              </div>
            </div>
          ) : (
            <MRICanvas
              sliceIndex={local.currentSliceIndex}
              sliceCount={sliceCount}
              plane={activeSeries.plane}
              windowWidth={windowWidth}
              windowCenter={windowCenter}
              zoom={zoom}
              pan={pan}
              inverted={inverted}
              activeTool={activeTool}
              cursorPos={cursorPos}
              patientIdMasked={patientIdMasked}
              studyDate={studyDate}
            />
          )
        ) : (
          <div className="empty-state">
            <div className="empty-state-icon">📭</div>
            <div className="empty-state-title">No series available</div>
          </div>
        )}
      </div>

      {/* Bottom Slice Scrubber */}
      <div className={styles.scrubber}>
        <button
          id="slice-prev"
          className={styles.scrubBtn}
          onClick={() => setCurrentSlice(caseId, Math.max(0, local.currentSliceIndex - 1))}
          disabled={local.currentSliceIndex === 0}
          title="Previous Slice [←]"
        >
          ‹
        </button>

        <input
          id="slice-slider"
          type="range"
          min={0}
          max={sliceCount - 1}
          value={local.currentSliceIndex}
          onChange={e => setCurrentSlice(caseId, Number(e.target.value))}
          className={styles.sliderInput}
          title={`Slice ${local.currentSliceIndex + 1} of ${sliceCount}`}
        />

        <button
          id="slice-next"
          className={styles.scrubBtn}
          onClick={() => setCurrentSlice(caseId, Math.min(sliceCount - 1, local.currentSliceIndex + 1))}
          disabled={local.currentSliceIndex === sliceCount - 1}
          title="Next Slice [→]"
        >
          ›
        </button>

        <span className={styles.sliceReadout}>
          Slice {local.currentSliceIndex + 1} / {sliceCount}
        </span>

        <span className={styles.scrollHint}>
          ↕ Scroll: scrub · Drag: {activeTool.toUpperCase()}
        </span>
      </div>
    </div>
  );
}

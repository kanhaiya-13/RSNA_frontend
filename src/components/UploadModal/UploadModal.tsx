'use client';

import React, { useState, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useAppState } from '@/context/AppStateContext';
import type { Case, Finding, Plane, Series } from '@/data/mockData';
import { parseAndRegisterDicomSeries, type ClientDicomSeries } from '@/utils/dicomClient';
import styles from './UploadModal.module.css';

interface UploadModalProps {
  isOpen: boolean;
  onClose: () => void;
}

function buildUploadedCaseData(
  mlResult: any,
  clientSeriesList: ClientDicomSeries[],
  opts: { patientId: string; studyDate: string; plane: Plane; notes: string }
): Case {
  const caseId = `case-uploaded-${Date.now()}`;
  const clientByUid = new Map(clientSeriesList.map(cs => [cs.seriesInstanceUid, cs]));
  const backendSeriesResults: any[] = Array.isArray(mlResult.seriesResults) ? mlResult.seriesResults : [];

  const seriesList: Series[] = [];
  const seriesIdByUid = new Map<string, string>();

  if (backendSeriesResults.length > 0) {
    backendSeriesResults.forEach((sr, idx) => {
      const suid: string = sr.seriesInstanceUid;
      const client = clientByUid.get(suid);
      const seriesId = `s-uploaded-${Date.now()}-${idx}`;
      seriesIdByUid.set(suid, seriesId);

      const sopUids: string[] = client?.sopInstanceUids?.length
        ? client.sopInstanceUids
        : Array.isArray(sr.sopInstanceUids)
          ? sr.sopInstanceUids
          : [];

      seriesList.push({
        seriesId,
        plane: (sr.plane || client?.plane || opts.plane || 'sagittal') as Plane,
        sliceCount: client?.dicomImageIds?.length || sr.numSlices || sopUids.length || 1,
        seriesInstanceUid: suid,
        seriesDescription: sr.seriesDescription || client?.seriesDescription || '',
        dicomImageIds: client?.dicomImageIds,
        sopInstanceUids: sopUids,
      });
    });
  } else {
    const client = clientSeriesList[0];
    const seriesId = `s-uploaded-${Date.now()}-0`;
    seriesList.push({
      seriesId,
      plane: (client?.plane || opts.plane || 'sagittal') as Plane,
      sliceCount: client?.dicomImageIds?.length || mlResult.num_slices || 1,
      seriesInstanceUid: client?.seriesInstanceUid,
      seriesDescription: client?.seriesDescription || '',
      dicomImageIds: client?.dicomImageIds,
      sopInstanceUids: client?.sopInstanceUids,
    });
  }

  const primarySeries = seriesList[0];
  const findings: Finding[] = (mlResult.findings || []).map((f: any, idx: number) => {
    const sliceScoresBySopUid: Record<string, number> = {};
    const contributingSeries: string[] = [];

    for (const sr of backendSeriesResults) {
      const sid = seriesIdByUid.get(sr.seriesInstanceUid);
      const sf = Array.isArray(sr.findings)
        ? sr.findings.find((item: any) => item.findingName === f.findingName)
        : null;
      if (sid) contributingSeries.push(sid);
      if (sf && Array.isArray(sf.sliceSopInstanceUids) && Array.isArray(sf.sliceScores)) {
        sf.sliceSopInstanceUids.forEach((uid: string, sIdx: number) => {
          sliceScoresBySopUid[uid] = sf.sliceScores[sIdx];
        });
      }
    }

    if (contributingSeries.length === 0 && primarySeries) {
      contributingSeries.push(primarySeries.seriesId);
    }

    if (
      Object.keys(sliceScoresBySopUid).length === 0 &&
      Array.isArray(f.sliceSopInstanceUids) &&
      Array.isArray(f.sliceScores)
    ) {
      f.sliceSopInstanceUids.forEach((uid: string, sIdx: number) => {
        sliceScoresBySopUid[uid] = f.sliceScores[sIdx];
      });
    }

    const peakSopUid: string | undefined = f.peakSopInstanceUid;
    let peakSliceIndex = typeof f.peakSliceIndex === 'number' ? f.peakSliceIndex : 0;
    if (peakSopUid && primarySeries?.sopInstanceUids?.length) {
      const mappedIdx = primarySeries.sopInstanceUids.indexOf(peakSopUid);
      if (mappedIdx >= 0) peakSliceIndex = mappedIdx;
    }

    const mappedSliceScores =
      primarySeries?.sopInstanceUids?.length
        ? primarySeries.sopInstanceUids.map(uid => sliceScoresBySopUid[uid] ?? 0)
        : f.sliceScores || [];

    return {
      findingId: `${caseId}-f${idx}`,
      findingName: f.findingName,
      probability: f.probability,
      confidenceTier: f.confidenceTier,
      modelReliabilityTier: f.modelReliabilityTier,
      contributingSeries,
      sliceScores: mappedSliceScores,
      peakSliceIndex,
      peakSopInstanceUid: peakSopUid,
      sliceSopInstanceUids: f.sliceSopInstanceUids,
      sliceScoresBySopUid,
      reviewState: 'unreviewed',
      doctorNote: opts.notes ? `Doctor clinical note: ${opts.notes}` : undefined,
    };
  });

  return {
    caseId,
    patientIdMasked: opts.patientId || `PT-###-${Math.floor(1000 + Math.random() * 9000)}`,
    studyDate: opts.studyDate || new Date().toISOString().split('T')[0],
    readStatus: 'unread',
    isUploaded: true,
    hasSpatialHeatmap: Boolean(mlResult.hasSpatialHeatmap),
    series: seriesList,
    findings,
  };
}

export default function UploadModal({ isOpen, onClose }: UploadModalProps) {
  const router = useRouter();
  const { addUploadedCase } = useAppState();

  const [files, setFiles] = useState<File[]>([]);
  const [patientId, setPatientId] = useState(`PT-###-${Math.floor(1000 + Math.random() * 9000)}`);
  const [studyDate, setStudyDate] = useState(new Date().toISOString().split('T')[0]);
  const [plane, setPlane] = useState<'sagittal' | 'coronal' | 'axial'>('sagittal');
  const [notes, setNotes] = useState('');
  
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisStep, setAnalysisStep] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!isOpen) return null;

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    if (e.target.files) {
      setFiles(Array.from(e.target.files));
      setErrorMsg('');
    }
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      setFiles(Array.from(e.dataTransfer.files));
      setErrorMsg('');
    }
  }

  async function handleAnalyze(e: React.FormEvent) {
    e.preventDefault();
    setIsAnalyzing(true);
    setErrorMsg('');
    setAnalysisStep('Uploading MRI scan files & preparing volume...');

    try {
      const formData = new FormData();
      files.forEach(f => formData.append('files', f));
      formData.append('patientId', patientId);
      formData.append('studyDate', studyDate);
      formData.append('plane', plane);
      formData.append('notes', notes);

      setAnalysisStep('Running 2.5D ResNet-34 5-Fold Ensemble Model...');

      const clientSeriesPromise = parseAndRegisterDicomSeries(files, plane);
      const publicBackendUrl = process.env.NEXT_PUBLIC_BACKEND_URL?.trim();
      let caseData: Case;

      if (publicBackendUrl) {
        const directForm = new FormData();
        files.forEach(f => directForm.append('files', f));

        const [res, clientSeriesList] = await Promise.all([
          fetch(`${publicBackendUrl.replace(/\/+$/, '')}/predict`, {
            method: 'POST',
            body: directForm,
          }),
          clientSeriesPromise,
        ]);

        const rawText = await res.text();
        let mlResult: any = null;
        try {
          mlResult = rawText ? JSON.parse(rawText) : null;
        } catch {
          throw new Error(
            rawText
              ? `Backend error (${res.status}): ${rawText.slice(0, 140)}`
              : `Backend error (${res.status})`
          );
        }

        if (!res.ok || !mlResult?.success) {
          throw new Error(mlResult?.detail || mlResult?.error || 'Failed to analyze MRI scan');
        }

        caseData = buildUploadedCaseData(mlResult, clientSeriesList, {
          patientId,
          studyDate,
          plane,
          notes,
        });
      } else {
        const [res, clientSeriesList] = await Promise.all([
          fetch('/api/analyze', {
            method: 'POST',
            body: formData,
          }),
          clientSeriesPromise,
        ]);

        const rawText = await res.text();
        let data: any = null;
        try {
          data = rawText ? JSON.parse(rawText) : null;
        } catch {
          throw new Error(
            rawText
              ? `Server error (${res.status}): ${rawText.slice(0, 140)}`
              : `Server error (${res.status})`
          );
        }

        if (!res.ok || !data?.success) {
          throw new Error(data?.error || 'Failed to analyze MRI scan');
        }

        if (data.mlResult) {
          caseData = buildUploadedCaseData(data.mlResult, clientSeriesList, {
            patientId,
            studyDate,
            plane,
            notes,
          });
        } else {
          caseData = data.caseData;
          if (caseData?.series?.[0] && clientSeriesList[0]) {
            caseData.series[0].dicomImageIds = clientSeriesList[0].dicomImageIds;
            caseData.series[0].sopInstanceUids = clientSeriesList[0].sopInstanceUids;
          }
        }
      }

      setAnalysisStep('Finalizing 12 abnormality probability predictions...');

      // Add to global state
      addUploadedCase(caseData);

      // Short pause for UX feedback
      setTimeout(() => {
        setIsAnalyzing(false);
        onClose();
        router.push(`/case/${caseData.caseId}`);
      }, 600);

    } catch (err: any) {
      console.error('Analysis failed:', err);
      setErrorMsg(err.message || 'Error occurred during AI model analysis.');
      setIsAnalyzing(false);
    }
  }

  return (
    <div className={styles.backdrop} onClick={() => !isAnalyzing && onClose()}>
      <div className={styles.modal} onClick={e => e.stopPropagation()}>
        <div className={styles.header}>
          <div className={styles.titleWrap}>
            <span className={styles.headerIcon}>⚡</span>
            <div>
              <h2 className={styles.title}>Upload & Analyze MRI Scan</h2>
              <p className={styles.subtitle}>Run trained ResNet-34 5-fold ensemble model on new scan</p>
            </div>
          </div>
          <button className={styles.closeBtn} onClick={onClose} disabled={isAnalyzing}>×</button>
        </div>

        <form onSubmit={handleAnalyze} className={styles.form}>
          {/* File Drop Area */}
          <div
            className={`${styles.dropzone} ${files.length > 0 ? styles.dropzoneHasFiles : ''}`}
            onDragOver={e => e.preventDefault()}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,.dcm,.zip,.nii,.nii.gz,.npz"
              style={{ display: 'none' }}
              onChange={handleFileChange}
            />
            <div className={styles.dropIcon}>📁</div>
            {files.length === 0 ? (
              <>
                <div className={styles.dropText}>
                  <strong>Click to select</strong> or drag & drop MRI scan files
                </div>
                <div className={styles.dropHint}>Supports PNG, JPG, DICOM (.dcm), NIfTI (.nii), or NPZ volumes</div>
              </>
            ) : (
              <div className={styles.fileSelectedText}>
                <strong>{files.length} file{files.length > 1 ? 's' : ''} selected</strong>
                <span className={styles.fileListPreview}>
                  {files.slice(0, 3).map(f => f.name).join(', ')}
                  {files.length > 3 ? ` +${files.length - 3} more` : ''}
                </span>
              </div>
            )}
          </div>

          {/* Input metadata grid */}
          <div className={styles.grid}>
            <div className={styles.field}>
              <label className={styles.label}>Patient ID (Masked)</label>
              <input
                type="text"
                className={styles.input}
                value={patientId}
                onChange={e => setPatientId(e.target.value)}
                required
                disabled={isAnalyzing}
              />
            </div>

            <div className={styles.field}>
              <label className={styles.label}>Study Date</label>
              <input
                type="date"
                className={styles.input}
                value={studyDate}
                onChange={e => setStudyDate(e.target.value)}
                required
                disabled={isAnalyzing}
              />
            </div>

            <div className={styles.field}>
              <label className={styles.label}>MRI Acquisition Plane</label>
              <select
                className={styles.select}
                value={plane}
                onChange={e => setPlane(e.target.value as any)}
                disabled={isAnalyzing}
              >
                <option value="sagittal">Sagittal</option>
                <option value="coronal">Coronal</option>
                <option value="axial">Axial</option>
              </select>
            </div>
          </div>

          <div className={styles.field}>
            <label className={styles.label}>Clinical Notes / Indication (Optional)</label>
            <input
              type="text"
              className={styles.input}
              placeholder="e.g. Right knee pain following sports injury..."
              value={notes}
              onChange={e => setNotes(e.target.value)}
              disabled={isAnalyzing}
            />
          </div>

          {errorMsg && (
            <div className={styles.errorBanner}>
              ⚠️ {errorMsg}
            </div>
          )}

          {isAnalyzing && (
            <div className={styles.analyzingBox}>
              <div className={styles.spinner} />
              <div className={styles.analyzingText}>
                <strong>Analyzing MRI with PyTorch Ensemble…</strong>
                <span>{analysisStep}</span>
              </div>
            </div>
          )}

          <div className={styles.footerActions}>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={onClose}
              disabled={isAnalyzing}
            >
              Cancel
            </button>

            <button
              type="submit"
              className="btn btn-primary"
              disabled={isAnalyzing}
              style={{ minWidth: '180px' }}
            >
              {isAnalyzing ? 'Processing...' : '⚡ Analyze Scan'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

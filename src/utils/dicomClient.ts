'use client';

import dicomParser from 'dicom-parser';
import JSZip from 'jszip';
import type { Plane } from '@/data/mockData';

export interface ClientDicomSeries {
  seriesInstanceUid: string;
  seriesDescription: string;
  plane: Plane;
  dicomImageIds: string[];
  sopInstanceUids: string[];
}

function inferPlaneFromDataSet(dataSet: dicomParser.DataSet, fallback: Plane): Plane {
  const iopStr = dataSet.string('x00200037');
  if (iopStr) {
    const parts = iopStr.split('\\').map(Number);
    if (parts.length === 6 && parts.every(Number.isFinite)) {
      const [rx, ry, rz, cx, cy, cz] = parts;
      const nx = Math.abs(ry * cz - rz * cy);
      const ny = Math.abs(rz * cx - rx * cz);
      const nz = Math.abs(rx * cy - ry * cx);
      if (nx >= ny && nx >= nz) return 'sagittal';
      if (ny >= nx && ny >= nz) return 'coronal';
      return 'axial';
    }
  }
  const desc = (dataSet.string('x0008103e') || '').toLowerCase();
  if (desc.includes('sag')) return 'sagittal';
  if (desc.includes('cor')) return 'coronal';
  if (desc.includes('ax')) return 'axial';
  return fallback;
}

export async function extractDicomFiles(files: File[]): Promise<File[]> {
  const out: File[] = [];
  for (const file of files) {
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.zip')) {
      const zip = await JSZip.loadAsync(file);
      const entries = Object.values(zip.files).filter(
        entry =>
          !entry.dir &&
          !entry.name.includes('__MACOSX') &&
          !entry.name.split('/').pop()?.startsWith('.')
      );
      for (const entry of entries) {
        const blob = await entry.async('blob');
        if (blob.size > 0) {
          const baseName = entry.name.split('/').pop() || entry.name;
          out.push(new File([blob], baseName, { type: 'application/dicom' }));
        }
      }
    } else if (!lower.endsWith('.npz')) {
      out.push(file);
    }
  }
  return out;
}

export async function parseAndRegisterDicomSeries(
  files: File[],
  fallbackPlane: Plane
): Promise<ClientDicomSeries[]> {
  const dicomFiles = await extractDicomFiles(files);
  if (dicomFiles.length === 0) return [];

  const dicomImageLoader = (await import('@cornerstonejs/dicom-image-loader')).default;

  interface ParsedSlice {
    file: File;
    seriesUid: string;
    sopUid: string;
    instanceNum: number;
    seriesDesc: string;
    plane: Plane;
  }

  const bySeries = new Map<string, ParsedSlice[]>();

  for (const file of dicomFiles) {
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const dataSet = dicomParser.parseDicom(buf);
      const seriesUid = (dataSet.string('x0020000e') || '').trim();
      const sopUid = (dataSet.string('x00080018') || '').trim();
      const instRaw = dataSet.string('x00200013');
      const instanceNum = instRaw !== undefined ? parseInt(instRaw, 10) : Number.NaN;
      if (!seriesUid || !sopUid || Number.isNaN(instanceNum)) continue;

      const entry: ParsedSlice = {
        file,
        seriesUid,
        sopUid,
        instanceNum,
        seriesDesc: (dataSet.string('x0008103e') || '').trim(),
        plane: inferPlaneFromDataSet(dataSet, fallbackPlane),
      };
      const list = bySeries.get(seriesUid) || [];
      list.push(entry);
      bySeries.set(seriesUid, list);
    } catch {
      // Skip non-DICOM files
    }
  }

  const result: ClientDicomSeries[] = [];
  for (const seriesUid of Array.from(bySeries.keys()).sort()) {
    const slices = bySeries.get(seriesUid)!;
    slices.sort((a, b) => a.instanceNum - b.instanceNum);

    const dicomImageIds: string[] = [];
    const sopInstanceUids: string[] = [];
    for (const s of slices) {
      const imageId = dicomImageLoader.wadouri.fileManager.add(s.file);
      dicomImageIds.push(imageId);
      sopInstanceUids.push(s.sopUid);
    }

    result.push({
      seriesInstanceUid: seriesUid,
      seriesDescription: slices[0].seriesDesc,
      plane: slices[0].plane,
      dicomImageIds,
      sopInstanceUids,
    });
  }

  return result;
}

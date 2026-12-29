import { NextRequest, NextResponse } from 'next/server';
import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs/promises';
import os from 'os';

const MAX_UPLOAD_BYTES = 250 * 1024 * 1024; // 250 MB

export const maxDuration = 60;

async function runRemoteInference(files: File[], backendUrl: string): Promise<any> {
  const forwardForm = new FormData();
  for (const file of files) {
    forwardForm.append('files', file, file.name);
  }

  const headers: Record<string, string> = {};
  if (process.env.BACKEND_API_KEY) {
    headers['x-api-key'] = process.env.BACKEND_API_KEY;
  }

  const targetUrl = `${backendUrl.replace(/\/+$/, '')}/predict`;
  const response = await fetch(targetUrl, {
    method: 'POST',
    headers,
    body: forwardForm,
  });

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      payload?.detail || payload?.error || `Backend inference failed with status ${response.status}`;
    throw Object.assign(new Error(message), { status: response.status });
  }
  return payload;
}

async function runLocalInference(files: File[]): Promise<any> {
  let tempDir: string | null = null;
  try {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mri_upload_'));

    let targetInput = tempDir;
    const isSingleArchive =
      files.length === 1 &&
      (files[0].name.toLowerCase().endsWith('.zip') || files[0].name.toLowerCase().endsWith('.npz'));

    if (isSingleArchive) {
      const safeName = path.basename(files[0].name).replace(/[^a-zA-Z0-9._-]/g, '_');
      const archivePath = path.join(tempDir, safeName);
      await fs.writeFile(archivePath, Buffer.from(await files[0].arrayBuffer()));
      targetInput = archivePath;
    } else {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const safeName = path.basename(file.name).replace(/[^a-zA-Z0-9._-]/g, '_');
        await fs.writeFile(
          path.join(tempDir, `${i.toString().padStart(4, '0')}_${safeName}`),
          Buffer.from(await file.arrayBuffer())
        );
      }
    }

    const rsnaModelDir = path.resolve(process.cwd(), '..', 'RSNA_model');
    const predictScript = path.join(rsnaModelDir, 'predict.py');

    const pyOutput = await new Promise<string>((resolve, reject) => {
      const pyProcess = spawn('python', [predictScript, '--input', targetInput], {
        cwd: rsnaModelDir,
      });

      let stdout = '';
      let stderr = '';

      pyProcess.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
      pyProcess.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

      pyProcess.on('close', (code) => {
        if (code === 0 && stdout.trim()) {
          resolve(stdout.trim());
        } else {
          // Try to parse structured JSON error from predict.py
          try {
            const parsed = JSON.parse(stdout.trim());
            if (parsed && parsed.error) {
              reject(new Error(parsed.error));
              return;
            }
          } catch {
            // ignore JSON parse failure
          }
          reject(new Error(stderr.trim() || stdout.trim() || `Inference process exited with code ${code}`));
        }
      });

      pyProcess.on('error', (err) => {
        reject(err);
      });
    });

    return JSON.parse(pyOutput);
  } finally {
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export async function POST(req: NextRequest) {
  try {
    const formData = await req.formData();
    const files = (formData.getAll('files') as File[]).filter((f) => f && f.size > 0);
    const patientId = (formData.get('patientId') as string) || `PT-###-${Math.floor(1000 + Math.random() * 9000)}`;
    const studyDate = (formData.get('studyDate') as string) || new Date().toISOString().split('T')[0];
    const plane = ((formData.get('plane') as string) || 'sagittal').toLowerCase() as 'sagittal' | 'coronal' | 'axial';
    const notes = (formData.get('notes') as string) || '';

    if (files.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Empty upload: please attach a study .zip or DICOM files.' },
        { status: 400 }
      );
    }

    const totalBytes = files.reduce((acc, f) => acc + f.size, 0);
    if (totalBytes > MAX_UPLOAD_BYTES) {
      return NextResponse.json(
        { success: false, error: `Upload exceeds ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB limit.` },
        { status: 413 }
      );
    }

    const backendUrl =
      process.env.BACKEND_API_URL?.trim() || process.env.NEXT_PUBLIC_BACKEND_URL?.trim();
    const mlResult = backendUrl
      ? await runRemoteInference(files, backendUrl)
      : await runLocalInference(files);
    if (!mlResult.success) {
      return NextResponse.json(
        { success: false, error: mlResult.error || 'Model inference failed' },
        { status: 422 }
      );
    }

    const caseId = `case-uploaded-${Date.now()}`;
    const seriesId = `s-uploaded-${Date.now()}`;
    const sliceCount = mlResult.num_slices;

    const findings = mlResult.findings.map((f: any, idx: number) => ({
      findingId: `${caseId}-f${idx}`,
      findingName: f.findingName,
      probability: f.probability,
      confidenceTier: f.confidenceTier,
      modelReliabilityTier: f.modelReliabilityTier,
      contributingSeries: [seriesId],
      sliceScores: f.sliceScores,
      sliceIndices: f.sliceIndices,
      peakSliceIndex: f.peakSliceIndex,
      reviewState: 'unreviewed',
      doctorNote: notes ? `Doctor clinical note: ${notes}` : undefined,
    }));

    const newCase = {
      caseId,
      patientIdMasked: patientId,
      studyDate,
      readStatus: 'unread',
      isUploaded: true,
      series: [
        {
          seriesId,
          plane,
          sliceCount,
        },
      ],
      findings,
    };

    return NextResponse.json({
      success: true,
      caseData: newCase,
      modelName: mlResult.model || 'ResNet-34 5-Fold Ensemble (PyTorch)',
    });
  } catch (err: any) {
    console.error('API analyze error:', err?.message || 'Inference failed');
    return NextResponse.json(
      { success: false, error: err?.message || 'Failed to process MRI scan' },
      { status: err?.status || 500 }
    );
  }
}

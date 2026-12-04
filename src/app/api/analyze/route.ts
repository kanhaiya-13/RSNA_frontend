/**
 * POST /api/analyze
 *
 * Thin proxy that forwards multipart MRI upload data to the FastAPI
 * Python backend running on localhost:8000 and reshapes the response
 * into the frontend data contract.
 *
 * The Python backend (RSNA_models/backend.py) must be running:
 *   cd C:\Projects\RSNA\RSNA_models
 *   python backend.py
 */

import { NextRequest, NextResponse } from 'next/server';

const BACKEND_URL = process.env.BACKEND_URL ?? 'http://127.0.0.1:8000';

export async function POST(req: NextRequest) {
  try {
    const incomingForm = await req.formData();

    // Re-map field names from the UploadModal to what the backend expects
    const outgoing = new FormData();

    const fileEntries = incomingForm.getAll('files') as File[];
    for (const f of fileEntries) {
      if (f && f.size > 0) {
        outgoing.append('files', f, f.name);
      }
    }

    // If no files were actually sent, append a tiny placeholder so FastAPI
    // still gets a valid multipart body (backend will return DEMO predictions).
    if (fileEntries.filter(f => f && f.size > 0).length === 0) {
      const placeholder = new Blob([''], { type: 'text/plain' });
      outgoing.append('files', placeholder, 'placeholder.txt');
    }

    const plane      = (incomingForm.get('plane')      as string) || 'sagittal';
    const patientId  = (incomingForm.get('patientId')  as string) || '';
    const studyDate  = (incomingForm.get('studyDate')  as string) || '';
    const notes      = (incomingForm.get('notes')      as string) || '';

    outgoing.append('plane',      plane);
    outgoing.append('patient_id', patientId);
    outgoing.append('study_date', studyDate);
    outgoing.append('notes',      notes);

    // Forward to FastAPI
    let backendRes: Response;
    try {
      backendRes = await fetch(`${BACKEND_URL}/predict`, {
        method: 'POST',
        body: outgoing,
      });
    } catch (connErr: any) {
      return NextResponse.json(
        {
          success: false,
          error:
            `Cannot connect to the AI backend at ${BACKEND_URL}. ` +
            `Please start it with: cd RSNA_models && python backend.py`,
        },
        { status: 503 }
      );
    }

    const payload = await backendRes.json();

    if (!backendRes.ok || !payload.success) {
      return NextResponse.json(
        { success: false, error: payload.detail ?? payload.error ?? 'Backend inference failed' },
        { status: backendRes.status }
      );
    }

    // The backend already returns caseData in the correct shape.
    return NextResponse.json({
      success:    true,
      caseData:   payload.caseData,
      modelName:  payload.model,
      demoMode:   payload.demo_mode ?? false,
    });

  } catch (err: any) {
    console.error('[/api/analyze] Unexpected error:', err);
    return NextResponse.json(
      { success: false, error: err?.message ?? 'Unexpected server error' },
      { status: 500 }
    );
  }
}

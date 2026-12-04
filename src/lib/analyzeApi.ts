import type { Case } from '@/data/mockData';

export interface AnalyzeParams {
  files: File[];
  patientId: string;
  studyDate: string;
  plane: 'sagittal' | 'coronal' | 'axial';
  notes: string;
}

export interface AnalyzeResult {
  success: boolean;
  caseData?: Case;
  modelName?: string;
  demoMode?: boolean;
  error?: string;
}

export async function analyzeScan(params: AnalyzeParams): Promise<AnalyzeResult> {
  const backendBaseUrl = process.env.NEXT_PUBLIC_BACKEND_URL?.trim().replace(/\/+$/, '');

  const formData = new FormData();
  const validFiles = params.files.filter(f => f && f.size > 0);

  if (backendBaseUrl) {
    for (const f of validFiles) {
      formData.append('files', f, f.name);
    }
    if (validFiles.length === 0) {
      const placeholder = new Blob([''], { type: 'text/plain' });
      formData.append('files', placeholder, 'placeholder.txt');
    }
    formData.append('plane', params.plane || 'sagittal');
    formData.append('patient_id', params.patientId || '');
    formData.append('study_date', params.studyDate || '');
    formData.append('notes', params.notes || '');

    let res: Response;
    try {
      res = await fetch(`${backendBaseUrl}/predict`, {
        method: 'POST',
        body: formData,
      });
    } catch {
      return {
        success: false,
        error: 'Unable to reach the AI backend server. Please check your network connection or try again shortly.',
      };
    }

    if (res.status === 413) {
      return {
        success: false,
        error: 'Upload is too large (over 30 MB limit). Please select fewer or smaller files.',
      };
    }

    let payload: any = null;
    try {
      payload = await res.json();
    } catch {
      return {
        success: false,
        error: res.status >= 500
          ? `Backend server error (HTTP ${res.status}). Please try again.`
          : `Unexpected response from backend (HTTP ${res.status}).`,
      };
    }

    if (!res.ok || !payload?.success) {
      return {
        success: false,
        error: payload?.detail ?? payload?.error ?? `Backend inference failed (HTTP ${res.status}).`,
      };
    }

    return {
      success: true,
      caseData: { ...payload.caseData, demoMode: Boolean(payload.demo_mode) },
      modelName: payload.model,
      demoMode: Boolean(payload.demo_mode),
    };
  }

  // Fallback to Next.js /api/analyze route for local development
  for (const f of validFiles) {
    formData.append('files', f);
  }
  formData.append('patientId', params.patientId);
  formData.append('studyDate', params.studyDate);
  formData.append('plane', params.plane);
  formData.append('notes', params.notes);

  let res: Response;
  try {
    res = await fetch('/api/analyze', {
      method: 'POST',
      body: formData,
    });
  } catch {
    return {
      success: false,
      error: 'Unable to reach the local /api/analyze endpoint. Please check that the server is running.',
    };
  }

  if (res.status === 413) {
    return {
      success: false,
      error: 'Upload is too large (over 30 MB limit). Please select fewer or smaller files.',
    };
  }

  let data: any = null;
  try {
    data = await res.json();
  } catch {
    return {
      success: false,
      error: `Unexpected server response (HTTP ${res.status}).`,
    };
  }

  if (!res.ok || !data?.success) {
    return {
      success: false,
      error: data?.error ?? `Failed to analyze MRI scan (HTTP ${res.status}).`,
    };
  }

  return {
    success: true,
    caseData: { ...data.caseData, demoMode: Boolean(data.demoMode) },
    modelName: data.modelName,
    demoMode: Boolean(data.demoMode),
  };
}

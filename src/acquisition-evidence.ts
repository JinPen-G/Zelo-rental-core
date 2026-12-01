/** 取得凭证附件沿公共文件原会话冻结；上传不修改凭证正文，原结果观察不签发PUT。 */
export const ACQUISITION_EVIDENCE_BINDING = {
  businessModule: "rental-core", businessType: "rental_asset_acquisition", uploadScene: "asset-acquisition-evidence"
} as const;
export interface CreateAcquisitionEvidenceRequest {
  idempotencyKey: string;
  expectedRevision: number;
  fileName: string;
  mimeType: "image/jpeg" | "image/png" | "image/webp" | "application/pdf";
  sizeBytes: number;
  contentHash: string;
}
export interface AcquisitionEvidenceFile {
  id: string; fileName: string; mimeType: string; sizeBytes: number; uploadedBy?: string; createdAt: string;
}
export interface AcquisitionEvidenceObservation {
  operationId: string;
  status: "unknown" | "pending_upload" | "freeze_pending" | "failed" | "completed";
  descriptionHash?: string;
  file?: AcquisitionEvidenceFile;
  retryable: false;
}

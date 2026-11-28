/** 独立管控证据合同。上传沿公共文件原会话；只读观察不签发PUT或承诺可以重试。 */
export const ASSET_CONTROL_EVIDENCE_BINDING = {
  businessModule: "rental-core", businessType: "rental_asset_control", uploadScene: "asset-control-evidence"
} as const;
export interface CreateAssetControlEvidenceRequest {
  idempotencyKey: string;
  fileName: string;
  mimeType: "image/jpeg" | "image/png" | "image/webp" | "application/pdf";
  sizeBytes: number;
  contentHash: string;
}
export interface AssetControlEvidenceFile {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy?: string;
  createdAt: string;
}
export interface AssetControlEvidenceObservation {
  operationId: string;
  status: "unknown" | "pending_upload" | "freeze_pending" | "failed" | "completed";
  descriptionHash?: string;
  file?: AssetControlEvidenceFile;
  retryable: false;
}

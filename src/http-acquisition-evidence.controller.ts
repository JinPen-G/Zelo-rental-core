/** 取得凭证附件的窄入口。当前Core/动作/对象范围由原Guard和同事务文件参加者复验。 */
import { Body, Controller, Get, Inject, Param, Post, Req, ServiceUnavailableException } from "@nestjs/common";
import { IsIn, IsInt, IsString, Matches, Max, MaxLength, Min } from "class-validator";
import type { SystemUserRow } from "@rental-os/platform-contracts";
import type { CreateAcquisitionEvidenceRequest } from "./acquisition-evidence";
import { RENTAL_FILES_STORAGE, type RentalFileStorageHttpApplication } from "./http-file-applications";

export class CreateAcquisitionEvidenceDto implements CreateAcquisitionEvidenceRequest {
  @IsString() @Matches(/^[A-Za-z0-9_-]{1,128}$/u) idempotencyKey!: string;
  @IsInt() @Min(1) @Max(2_000_000_000) expectedRevision!: number;
  @IsString() @Matches(/\S/u) @MaxLength(180) fileName!: string;
  @IsIn(["image/jpeg", "image/png", "image/webp", "application/pdf"]) mimeType!: CreateAcquisitionEvidenceRequest["mimeType"];
  @IsInt() @Min(1) @Max(20 * 1024 * 1024) sizeBytes!: number;
  @IsString() @Matches(/^[a-f0-9]{64}$/u) contentHash!: string;
}
export class CompleteAcquisitionEvidenceDto { @IsString() @Matches(/^[a-f0-9]{64}$/u) checksum!: string; }
@Controller("rental/v1/asset-acquisitions/:acquisitionId/evidence")
export class AcquisitionEvidenceController {
  constructor(@Inject(RENTAL_FILES_STORAGE) private readonly storage: RentalFileStorageHttpApplication) {}
  private application() {
    if (!this.storage.acquisitionEvidence) throw new ServiceUnavailableException("取得凭证附件原权威尚未装配");
    return this.storage.acquisitionEvidence;
  }
  @Get() list(@Req() req: { user: SystemUserRow }, @Param("acquisitionId") acquisitionId: string) {
    return this.application().list(req.user.tenantId, acquisitionId);
  }
  @Post("uploads") create(@Req() req: { user: SystemUserRow }, @Param("acquisitionId") acquisitionId: string, @Body() body: CreateAcquisitionEvidenceDto) {
    return this.application().create(req.user.tenantId, acquisitionId, body);
  }
  @Post("uploads/:sessionId/complete") complete(@Req() req: { user: SystemUserRow }, @Param("acquisitionId") acquisitionId: string,
    @Param("sessionId") sessionId: string, @Body() body: CompleteAcquisitionEvidenceDto) {
    return this.application().complete(req.user.tenantId, acquisitionId, sessionId, body);
  }
  @Get("operations/:operationId") observe(@Req() req: { user: SystemUserRow }, @Param("acquisitionId") acquisitionId: string, @Param("operationId") operationId: string) {
    return this.application().observe(req.user.tenantId, acquisitionId, operationId);
  }
  @Get(":fileId/download-url") download(@Req() req: { user: SystemUserRow }, @Param("acquisitionId") acquisitionId: string, @Param("fileId") fileId: string) {
    return this.application().download(req.user.tenantId, acquisitionId, fileId);
  }
  @Post("operations/:operationId/reconcile") reconcile(@Req() req: { user: SystemUserRow }, @Param("acquisitionId") acquisitionId: string, @Param("operationId") operationId: string) {
    return this.application().reconcile(req.user.tenantId, acquisitionId, operationId);
  }
}

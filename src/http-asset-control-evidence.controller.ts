/** 管控附件的窄入口。当前Core/动作/对象范围由原Guard和同事务文件参加者复验。 */
import { Body, Controller, Get, Inject, Param, Post, Req, ServiceUnavailableException } from "@nestjs/common";
import { IsIn, IsInt, IsString, Matches, Max, MaxLength, Min } from "class-validator";
import type { SystemUserRow } from "@rental-os/platform-contracts";
import type { CreateAssetControlEvidenceRequest } from "./asset-control-evidence";
import { RENTAL_FILES_STORAGE, type RentalFileStorageHttpApplication } from "./http-file-applications";

export class CreateAssetControlEvidenceDto implements CreateAssetControlEvidenceRequest {
  @IsString() @Matches(/^[A-Za-z0-9_-]{1,128}$/u) idempotencyKey!: string;
  @IsString() @Matches(/\S/u) @MaxLength(180) fileName!: string;
  @IsIn(["image/jpeg", "image/png", "image/webp", "application/pdf"]) mimeType!: CreateAssetControlEvidenceRequest["mimeType"];
  @IsInt() @Min(1) @Max(20 * 1024 * 1024) sizeBytes!: number;
  @IsString() @Matches(/^[a-f0-9]{64}$/u) contentHash!: string;
}
export class CompleteAssetControlEvidenceDto { @IsString() @Matches(/^[a-f0-9]{64}$/u) checksum!: string; }
@Controller("rental/v1/asset-controls/:controlId/evidence")
export class AssetControlEvidenceController {
  constructor(@Inject(RENTAL_FILES_STORAGE) private readonly storage: RentalFileStorageHttpApplication) {}
  private application() {
    if (!this.storage.assetControlEvidence) throw new ServiceUnavailableException("管控附件原权威尚未装配");
    return this.storage.assetControlEvidence;
  }
  @Get() list(@Req() req: { user: SystemUserRow }, @Param("controlId") controlId: string) {
    return this.application().list(req.user.tenantId, controlId);
  }
  @Post("uploads") create(@Req() req: { user: SystemUserRow }, @Param("controlId") controlId: string, @Body() body: CreateAssetControlEvidenceDto) {
    return this.application().create(req.user.tenantId, controlId, body);
  }
  @Post("uploads/:sessionId/complete") complete(@Req() req: { user: SystemUserRow }, @Param("controlId") controlId: string,
    @Param("sessionId") sessionId: string, @Body() body: CompleteAssetControlEvidenceDto) {
    return this.application().complete(req.user.tenantId, controlId, sessionId, body);
  }
  @Get("operations/:operationId") observe(@Req() req: { user: SystemUserRow }, @Param("controlId") controlId: string, @Param("operationId") operationId: string) {
    return this.application().observe(req.user.tenantId, controlId, operationId);
  }
  @Get(":fileId/download-url") download(@Req() req: { user: SystemUserRow }, @Param("controlId") controlId: string, @Param("fileId") fileId: string) {
    return this.application().download(req.user.tenantId, controlId, fileId);
  }
  @Post("operations/:operationId/reconcile") reconcile(@Req() req: { user: SystemUserRow }, @Param("controlId") controlId: string, @Param("operationId") operationId: string) {
    return this.application().reconcile(req.user.tenantId, controlId, operationId);
  }
}

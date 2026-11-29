/** 调拨HTTP输入；明确实物确认，不接收客户端出发/签收事实时点。 */
import { Equals, IsInt, IsISO8601, IsOptional, IsString, Matches, MaxLength, Min } from "class-validator";
export class AssetTransferCommandDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{1,128}$/u) operationId!: string;
  @IsInt() @Min(0) expectedRevision!: number;
  @IsString() @Matches(/\S/u) @MaxLength(500) reason!: string;
  @Equals(true) confirmed!: true;
}
export class DispatchAssetTransferDto extends AssetTransferCommandDto {
  @IsString() @Matches(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,190}$/u) assetId!: string;
  @IsString() @Matches(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,190}$/u) fromLocationId!: string;
  @IsString() @Matches(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,190}$/u) toLocationId!: string;
  @IsOptional() @IsISO8601() plannedArrivalAt?: string;
}

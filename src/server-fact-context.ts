/** 原ALS的人类业务读取接点；服务身份必须使用其显式登记的服务操作，不能进入旧报价/资金上下文。 */
import { ForbiddenException } from "@nestjs/common";
import { getRequestIdentity, type HumanRequestIdentity } from "@rental-os/platform-server/request-identity";

function human(value: ReturnType<typeof getRequestIdentity>): value is Partial<HumanRequestIdentity> {
  return value !== undefined && value.kind !== "service" && value.audience !== "service";
}
export function getRentalHumanRequestIdentity(): Partial<HumanRequestIdentity> | undefined {
  const value = getRequestIdentity();
  if (!value) return undefined;
  if (!human(value)) throw new ForbiddenException("服务主体不能进入原人类业务入口");
  return value;
}

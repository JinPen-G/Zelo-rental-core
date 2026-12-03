/**
 * Rental 数据发行的合同与迁移原文核对，供宿主形成数据计划和原 Prisma 账映射。
 * 迁移字节由受控包读取，物理结构与执行收据由宿主沿原数据观察接点核验。
 */
import { createHash } from "node:crypto";
import { CoreDataContractSchema, type CoreDataContract } from "@rental-os/core-contracts";
import { corePrismaMigrationName } from "@rental-os/core-contracts/deployment";

export const RENTAL_DATA_VERSION = "0.1.16";
// 原绑定仍记录 0.1.0；新表就绪由物理版本和完整迁移链核定。
export const RENTAL_DATA_READABLE = { minInclusive: "0.1.0", maxExclusive: "0.2.0" } as const;
/** 与本版数据计划一起发行；宿主从同一固定包取模型，不回读作者工作区。 */
export const RENTAL_PRISMA_SCHEMA = {
  file: "prisma/schema.prisma",
  sha256: "08dd7ecebeb5cc1f4a389ee13e062501e89cd7e5ef86bb821e9d58eaf050f7b1"
} as const;
export const RENTAL_DATA_MIGRATIONS = [{
  id: "rental.20261119030000-initial",
  file: "prisma/migrations/20261119030000_rental_initial/migration.sql",
  name: "20261119030000_rental_initial",
  sha256: "59e69aadf4db0138561ec9233955941da32a2f27f576583bd7915b9f1a7d05ae"
}, {
  id: "rental.20261125010000-exchange-workflow",
  file: "prisma/migrations/20261125010000_rental_exchange_workflow/migration.sql",
  name: "20261125010000_rental_exchange_workflow",
  sha256: "0313e71d8b5d19186296e767792ae7539c54df409e074e1c4cb381f793f33c93"
}, {
  id: "rental.20261128010000-marketing-rules",
  file: "prisma/migrations/20261128010000_rental_marketing_rules/migration.sql",
  name: "20261128010000_rental_marketing_rules",
  sha256: "e1d70f6c96897835656b9bc9f635b191fd1e513243d3c0a31c4da8a8e2792272"
}, {
  id: "rental.20261128020000-marketing-pricing-policy",
  file: "prisma/migrations/20261128020000_rental_marketing_pricing_policy/migration.sql",
  name: "20261128020000_rental_marketing_pricing_policy",
  sha256: "7f7cc6d767bff71d1740e3e61b3ba695b5c76d34a648a97138ab042b408c63f9"
}, {
  id: "rental.20261128030000-asset-controls",
  file: "prisma/migrations/20261128030000_rental_asset_controls/migration.sql",
  name: "20261128030000_rental_asset_controls",
  sha256: "eb85dad0d527430a3fd5ab10c77ce065f2b1de0f4695493ffafde0e9e0e070d0"
}, {
  id: "rental.20261129010000-asset-transfers",
  file: "prisma/migrations/20261129010000_rental_asset_transfers/migration.sql",
  name: "20261129010000_rental_asset_transfers",
  sha256: "aabb1ca84423a6a415b9eac62d6fdd5f7daf62584940b6b37a42ecb4dda99299"
}, {
  id: "rental.20261129020000-asset-operating-profiles",
  file: "prisma/migrations/20261129020000_rental_asset_operating_profiles/migration.sql",
  name: "20261129020000_rental_asset_operating_profiles",
  sha256: "2a3b12e21ed5341f32a4576a0c421896a18a0d02ed790737a0ac2a578c0ae3a6"
}, {
  id: "rental.20261129030000-asset-acquisitions",
  file: "prisma/migrations/20261129030000_rental_asset_acquisitions/migration.sql",
  name: "20261129030000_rental_asset_acquisitions",
  sha256: "5ff20949dcca5dde22c14604b3416e3d2a3fe3213bec8611f649032e6449179c"
}, {
  id: "rental.20261201010000-operating-lots",
  file: "prisma/migrations/20261201010000_rental_operating_lots/migration.sql",
  name: "20261201010000_rental_operating_lots",
  sha256: "b22bc9b52841a69302e64b9ce16efce2f313fc0bad5a7e463ff05af26063a7c1"
}, {
  id: "rental.20261201020000-fixed-compositions",
  file: "prisma/migrations/20261201020000_rental_fixed_compositions/migration.sql",
  name: "20261201020000_rental_fixed_compositions",
  sha256: "ba9af6540bd2afc4d07f2b5bbf436d75a3a02d174e940b01e45daf7071cfc3c5"
}, {
  id: "rental.20261202010000-receipt-costs",
  file: "prisma/migrations/20261202010000_rental_receipt_costs/migration.sql",
  name: "20261202010000_rental_receipt_costs",
  sha256: "81ce6a15c6b7d0a874205c015d9c73dac55732f0e9db9e77301d3c7859c9df49"
}, {
  id: "rental.20261202020000-work-order-costs",
  file: "prisma/migrations/20261202020000_rental_work_order_costs/migration.sql",
  name: "20261202020000_rental_work_order_costs",
  sha256: "44fce7124a29ac4bf8b818a26aa397d56a3ae53bc3e84d57fb95df129416b962"
}, {
  id: "rental.20261203010000-confirmed-rent",
  file: "prisma/migrations/20261203010000_rental_confirmed_rent/migration.sql",
  name: "20261203010000_rental_confirmed_rent",
  sha256: "b8695354b47b357d438f09029b2d78cede242104db6606d4a6d618507eedd951"
}, {
  id: "rental.20261203020000-rent-cash-reconciliation",
  file: "prisma/migrations/20261203020000_rental_rent_cash_reconciliation/migration.sql",
  name: "20261203020000_rental_rent_cash_reconciliation",
  sha256: "e26bd701bb091b906df8117c714c991876ba5e453872825db8ec63cb9ee10f5b"
}, {
  id: "rental.20261203030000-exchange-rent-attributions",
  file: "prisma/migrations/20261203030000_rental_exchange_rent_attributions/migration.sql",
  name: "20261203030000_rental_exchange_rent_attributions",
  sha256: "efac5f60dfa1dc6537aa62e6a161c62002b9e92285c331c4435bb815d3ff7e90"
}, {
  id: "rental.20261203040000-extension-rent-attributions",
  file: "prisma/migrations/20261203040000_rental_extension_rent_attributions/migration.sql",
  name: "20261203040000_rental_extension_rent_attributions",
  sha256: "bed03c5fdfd013025f4d00dd093ad54d1b7a4ea55811d0570266641fe3364972"
}] as const;

export interface RentalMigrationArtifact {
  readonly id: string;
  readonly file: string;
  readonly sha256: string;
  readonly name: string;
  readonly bytes: Uint8Array;
}

export interface RentalDataRelease {
  readonly data: CoreDataContract;
  /** 包内原迁移目录名称，定位固定SQL；正式组合账名从deploymentMigrationNames读取。 */
  readonly migrationNames: readonly string[];
  readonly deploymentMigrationNames: readonly string[];
  readonly migrationSql: readonly string[];
}

export function readRentalPrismaSchema(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > 32 * 1024 * 1024
    || createHash("sha256").update(bytes).digest("hex") !== RENTAL_PRISMA_SCHEMA.sha256)
    throw new Error("Rental schema 原文与本版数据发行不一致");
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** 所选数据版本及摘要来自固定发行，迁移顺序同时用于结构核验和原账读取。 */
export function createRentalDataRelease(input: {
  readonly version: CoreDataContract["version"];
  readonly readable: CoreDataContract["readable"];
  readonly migrations: readonly RentalMigrationArtifact[];
}): RentalDataRelease {
  const data = CoreDataContractSchema.parse({
    version: input.version,
    readable: input.readable,
    migrations: input.migrations.map(migration => ({
      id: migration.id,
      file: migration.file,
      sha256: migration.sha256
    }))
  });
  if (!data.migrations.length) throw new Error("Rental 数据发行缺少自有迁移");

  const names = new Set<string>();
  const migrationSql = input.migrations.map((migration, index) => {
    const declared = data.migrations[index];
    const path = /^(?:prisma\/)?migrations\/([^/]+)\/migration\.sql$/.exec(declared.file);
    if (!declared.id.startsWith("rental."))
      throw new Error(`Rental 迁移 ${declared.id} 须属于 rental 命名空间`);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,254}$/.test(migration.name)
      || !path || path[1] !== migration.name || names.has(migration.name))
      throw new Error(`Rental 迁移 ${declared.file} 与原 Prisma 账名称未唯一对应`);
    names.add(migration.name);
    if (!(migration.bytes instanceof Uint8Array) || !migration.bytes.byteLength
      || migration.bytes.byteLength > 32 * 1024 * 1024)
      throw new Error(`Rental 迁移 ${declared.file} 原文须为 1 字节至 32 MiB`);

    // Prisma 校验原始字节，换行或编码的归一化也会改变已登记的迁移身份。
    if (createHash("sha256").update(migration.bytes).digest("hex") !== declared.sha256)
      throw new Error(`Rental 迁移 ${declared.file} 原文摘要变化`);
    const sql = new TextDecoder("utf-8", { fatal: true }).decode(migration.bytes);
    if (!sql.trim()) throw new Error(`Rental 迁移 ${declared.file} 原文为空`);
    return sql;
  });
  return { data, migrationNames: [...names],
    deploymentMigrationNames: data.migrations.map(migration => corePrismaMigrationName("rental", migration.id)),
    migrationSql };
}

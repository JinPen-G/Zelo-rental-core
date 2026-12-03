# Rental 数据接入

Rental 自己维护121个模型、5个枚举，以及由 raw SQL 仓储使用的6张换货工作流表、3张营销版本表、2张空间营销策略表和3张人工管控表。公共账号、角色、授权、配置与台账由底座维护，AI 模型属于可选 AI 模块。业务模型与原始迁移共同构成 Rental 的物理数据范围。[业务模型](schema.prisma) · [换货工作流迁移](migrations/20261125010000_rental_exchange_workflow/migration.sql) · [营销版本迁移](migrations/20261128010000_rental_marketing_rules/migration.sql) · [营销策略迁移](migrations/20261128020000_rental_marketing_pricing_policy/migration.sql) · [人工管控迁移](migrations/20261128030000_rental_asset_controls/migration.sql)

## 组合新宿主

1. 从部署锁和明确的已准备包目录调用 `requireRentalDataPackage(directory, pin, hostVersions)`。它核对实际完整包、清单、实现/数据版本、范围、schema 和原迁移摘要；缺少标准清单的源码目录不能充当安装证明。将返回的 `prisma` 贡献交给公共 `composeCorePrismaSchema`，宿主在自己的目录生成组合 Client。[固定包读取](../src/data-package.ts) · [源码组合](../src/prisma-schema.ts)
2. 使用同次固定包读取返回的 `dataPlan`，将其 `publicForeignKeys` 传给公共 `createPublicPlatformDataPlan`。两份计划分别检查公共表和 Rental 表；迁移执行状态从同一数据库的原 `_prisma_migrations` 读取。原 `createRentalMysqlDataPlan()` 保留给包内已核定源码消费者，新宿主不从另一作者目录混读迁移。[Rental 数据计划](../src/mysql-data.ts) · [公共数据计划](https://github.com/JinPen-G/Nativark/blob/63e20379278cb2292735e43ce2f9677530704e39/apps/platform-api/src/platform-data.ts) · [原账读取](https://github.com/JinPen-G/Nativark/blob/63e20379278cb2292735e43ce2f9677530704e39/packages/core-host/src/mysql-deployment.ts)
3. 固定包和版本后，使用公共 `createCoreMigrationDeployment` 准备公共迁移与所选 Core 的新部署目录，再按部署流程应用、初始化与验证。准备文件、应用迁移和租户授权分别办理。[部署组合](https://github.com/JinPen-G/Nativark/blob/63e20379278cb2292735e43ce2f9677530704e39/packages/core-contracts/src/deployment.ts) · [完整接入步骤](https://github.com/JinPen-G/Nativark/blob/63e20379278cb2292735e43ce2f9677530704e39/packages/core-contracts/README.md#五步快速接入)

```ts
import { composeCorePrismaSchema } from "@rental-os/core-contracts/prisma";
import { requireRentalDataPackage } from "@rental-os/rental-core/data-package";

const rental = requireRentalDataPackage(installedDirectory, rentalPin, platformRelease.versions);
const schema = composeCorePrismaSchema(publicSchema, [rental.prisma]);
const platformData = createPublicPlatformDataPlan(rental.dataPlan.publicForeignKeys);
```

`publicSchema` 为固定公共发行的源码，`rentalPin` 来自部署锁；`createPublicPlatformDataPlan` 由宿主导入。生成器和输出目录归宿主，同一组合使用同一个数据库与事务。数据计划读取包内固定 SQL 和摘要，不连接数据库、不执行 DDL；调用 `readPhysical` 才读取实际结构。

## 构建与初始化

[发行工厂](../src/package.ts) `createRentalPackage` 接收已构建代码、声明、客户端、数据和许可的完整字节 Map，以及真实固定 Core 来源、底座来源和公开接入手册。工厂检查 npm 正式出口和相对依赖，按同一数据发行生成 `core.manifest.json`、`CORE_GUIDE.md` 与确定性归档。仅有源码或缺少构建文件时会失败；生成包不代表已经安装、迁移或放行业务。原权限码保留在 HTTP/worker 的真实策略中，清单不新增一套替代授权。

空库完成迁移后，部署人员可在显式事务中调用 [initializeRentalCategories](../src/initialize-categories.ts)。它只维护原四个内置品类、当前库 legacy 快照和不可变内置版本，不创建演示租户、账号、经营空间或 Core 授权。调用方提供操作者与时间，并负责原部署权限和事务提交；失败回滚同一事务。

重复初始化不覆盖已保存品类正文、版本政策或既有推荐；发现同 ID 的发布正文不同则拒绝。已有品类缺少推荐时仍沿原 Seed 指向 legacy 快照，不能把当前代码当作历史运行依据。业务空间和原绑定沿正式业务入口创建，普通升级不重跑业务 Seed。

## 迁移与历史

新空库先应用公共链，再应用本包[Rental 初始迁移](migrations/20261119030000_rental_initial/migration.sql)。该迁移创建业务表，追加原 AuthSession／OperationLog 关系，保留原批准、配置快照和检查修订的7个 CHECK，以及原操作键的二进制排序规则。初始迁移不填充示范业务、不更新历史对象，也不执行模型或资金操作。

随后应用[换货工作流前进迁移](migrations/20261125010000_rental_exchange_workflow/migration.sql)，物理数据版本推进至 `0.1.1`。原七份换货 SQL 的最终结构承接为六表，包含企业审批与费用确认、检查准备、媒体及完成 claim、媒体使用、客户同意和原执行收据。原操作键、字段默认、状态、唯一约束、外键及排序规则由同一迁移提供，MySQL 原默认外键更新动作显式写为 `RESTRICT`。SQL 文件头保留七份来源目录名。

| 表 | 持久事实 |
| --- | --- |
| `enterprise_exchange_approvals` | 换货费用审批、员工费用确认和修订 |
| `rental_exchange_inspection_preparations` | 原检查准备及请求、载荷摘要 |
| `rental_exchange_inspection_media` | 原媒体绑定、完成占用和完成证据 |
| `rental_exchange_inspection_media_uses` | 媒体与原检查准备的使用关联 |
| `rental_exchange_inspection_consents` | 原客户同意及操作键 |
| `rental_approved_exchange_executions` | 批准、准备、同意和 Core 变更的原执行收据 |

六表进入同一物理数据计划。部署观察同时核原迁移账和实际表、列、约束，任一表缺失均拒绝 Rental 准入。原独立 `0.1.0` 数据库通过追加本迁移升级，已应用的初始迁移保留原摘要。

绑定的可读范围继续为 `>=0.1.0 <0.2.0`。在完整的新物理版本和两份迁移收据核定后，原 `dataVersion=0.1.0` 绑定仍沿原经营空间读取就绪状态，保留其授权、配置与绑定修订。部署准入另外要求观察版本等于本版 `0.1.1` 且完整迁移链匹配，未迁移库由该检查拒绝。

旧 Rental `0.1.12` 实现的数据观察会拒绝新增的所属迁移。程序回退须使用经过实际兼容验证的版本，或由部署负责人按备份恢复方案处理数据库与程序组合，原可读范围声明不能作为升级后回退成功的依据。已有混合库的原七份迁移及数据继续沿原链核对，切换独立迁移链须另行核定。

开发源码的数据版本 `0.1.2` 追加[营销版本迁移](migrations/20261128010000_rental_marketing_rules/migration.sql)：`rental_marketing_plans`保存可变草稿及当前发布指针，`rental_marketing_plan_versions`只追加完整发布正文，`rental_marketing_plan_events`按修订记录实际操作者和原因。三表复用原经营空间复合外键，写入在原品类/空间锁事务内校验修订，发布正文没有原地更新入口。[仓储](../src/mysql-marketing-plans.ts)

本迁移只创建新表，没有旧方案/报价/订单/已发券回填，也不会自动启用新计价策略。已发行发现清单继续描述原 `0.2.1` 包；源码迁移尚未执行或发布。上线前须核新表、三份迁移摘要、应用/消费端与权限分配；旧程序会拒绝未知迁移，不能以直接回退二进制代替已核定的成对回退。需要回退时保留新方案与版本原文，并沿部署负责人批准的备份/恢复流程处理，不自动删表或改原账。

开发数据版本`0.1.3`再追加[空间营销策略迁移](migrations/20261128020000_rental_marketing_pricing_policy/migration.sql)。`rental_marketing_pricing_policies`保存当前策略与修订，`rental_marketing_pricing_policy_events`按修订追加操作者、原操作号和原因；业务写入、事件与原幂等收据在同一事务提交。表已核存在且空间没有记录时才观察为`legacy/0`，缺表或读取失败不能当作旧模式。策略及发布规则一起参加原报价提交复验。[策略仓储](../src/mysql-marketing-pricing-policy.ts)

该迁移不转换旧方案、不更新历史快照，创建新表也不等于启用新策略。上线前须核完整四份SQL、物理结构及新报价/后继动作的消费者。显式切回`legacy`只影响后续新报价，已保存的新策略报价仍需要能读取该版本的程序；因此切换策略不能代替程序/数据库回退。旧发行声明、SQL、Tag和原迁移账保持原字节，迁移与实际回退仍由部署负责人另行核定。

Rental 数据版本、可读范围、迁移 ID、包内路径和原文摘要由同一[发行声明](../src/data.ts)提供。包内目录名定位 SQL；部署目录及原账名称使用公共 `corePrismaMigrationName`，与 `deploymentMigrationNames` 保持一致。已应用 SQL 不因换行、编码或打包变化改写。

已有混合数据库继续使用原[组合迁移链](https://github.com/JinPen-G/Nativark/blob/63e20379278cb2292735e43ce2f9677530704e39/apps/api/prisma/migrations)及原收据。不能将新空库基线套用已有库，或把新计划的版本当作存量数据已经迁移。存量切换、备份、迁移与回退另按对应部署验证办理。

普通业务、客户、企业、渠道、支付和检查的物理字段及业务外键沿原 schema 保留。无 AI 组合省略 AI 的反向关系，原组合 schema 继续保留可选 AI 的历史关联；启用 AI 的新组合还须接其正式数据贡献。

## 人工管控开发数据

本源码的人工管控追加[三表迁移](migrations/20261128030000_rental_asset_controls/migration.sql)，数据声明为 `0.1.4`：空间管控类型、冻结管控事实和逐修订事件。原 schema、初始迁移、换货迁移、发行Tag和根发现清单字节保持原样；三表由raw SQL仓储读写，不要求在原Prisma schema中复制JSON对象。原操作收据仍使用现有Rental幂等账，没有第二套执行账。

类型修订和管控事件追加于同一次原事务，原工单可与控制记录同事务创建。未来生效只进入原库存占用区间，预计结束不参与释放算术；实际解除只终止本条。资产状态、其他工单、归还处置与订单不被管控解除改写。物理观察包含三表、约束、索引和原迁移摘要，缺表不能把空结果当成可租。

当前组合保留初始、换货、营销版本、营销策略、人工管控五份迁移的原文及摘要，数据声明为`0.1.4`；不能只凭版本数字跳过其中任一份。早期单独车辆开发提交没有营销两份迁移，不能用其不完整计划替换已经采用营销数据的安装计划。现有库升级须固定这条完整链，再核原账、备份与迁移窗口；尚未执行任何数据库迁移。原版本物理观察可能拒绝新增表/账，回退不能只换旧程序或删除原迁移记录。


## 单件资产调拨开发数据

数据版本`0.1.5`追加[调拨迁移](migrations/20261129010000_rental_asset_transfers/migration.sql)：`rental_asset_transfers`保留冻结的两端地点、在途状态与实际起止；`rental_asset_transfer_events`追加逐修订履历。`activeAssetId`唯一约束保证同车最多一条在途事实；状态、实际结束和当前资产索引共同核对。原schema、前五份SQL、根发行清单及Tag不改，完整链为六份Rental迁移。

原Rental幂等账与业务同事务提交，不新增执行账。调出后资产仍归来源地点，并沿原库存占用阻租；预计到达不释放。签收在同一事务迁移到冻结目的地，确认已返源则留在来源地点；两种结束均不改变原资产状态、工单、管控或订单。数据计划包含两表、原摘要和物理约束，缺表不能当作空闲。

新开发组合采用22条完整迁移（含MCP时27条）。现有`0.1.4`库须沿受权迁移窗口追加该SQL并核实际结构和原账；本次只提供代码和迁移原文，没有执行本地或业务数据库迁移。旧程序的数据观察可能拒绝新增账/表，须保留当前调拨与原收据，按已批准的成对恢复方案回退，不能直接换旧程序、删除新表或改原迁移账。


## 单件资产经营档案开发数据

数据版本`0.1.6`追加[经营档案迁移](migrations/20261129020000_rental_asset_operating_profiles/migration.sql)，完整Rental链为七份SQL。两表分别保存当前登记快照和逐修订前后像；每资产仅一份当前档案，资产/修订联合主键保留唯一履历。原schema、前六份SQL和根发行清单字节不变。没有根据已有资产自动补权属、币种或取得时间，也不产生库存、采购、资金和成本记录。

当前快照、原事件与现有幂等账在同一事务提交。物理观察由同源完整迁移材料生成；缺表/缺账拒绝，不能把缺失解释成尚未登记。新装组合为公共14＋Rental7＋公共AI1＋Rental扩展1，共23条（含MCP时28条），AI后置扩展新增精确`>=0.1.6 <0.1.7`前置，旧版本入口保留。

这里只提供追加SQL和开发组合，未执行本地或业务库迁移。已有库须核实际账、结构、备份与受权迁移窗口；禁止重跑初始SQL。回退须证明旧程序接受当前数据账和结构，保留新登记及收据；不能删除新表/履历或改原账来伪装回退。


## 资产取得凭证开发数据

开发数据版本`0.1.7`追加[取得凭证迁移](migrations/20261129030000_rental_asset_acquisitions/migration.sql)，完整Rental链为八份SQL。四表分别保存凭证当前正文、行范围索引、原接收数量关联与追加修订。关联以原单件登记事件或原receive/single流水为依据，凭证行数量和来源实收数量在Tenant→空间→凭证→原来源锁内共同复核；与原幂等收据同事务提交。未收到数量不进入库存，关联撤销不表示退货或退款。

确认凭证只冻结取得资料，不确认成本或支付。更正保留原修订和前后像，有接收历史的行目标与币种不可覆盖；未来成本消费须引用明确的确认修订，并补齐已消费成本的调整围栏。没有自动生成历史凭证、来源、成本或付款。

原schema、前七份SQL、已发行清单/来源/Tag不变。新装组合为公共14＋Rental8＋公共AI1＋Rental扩展1，共24条（含MCP29条），AI后置扩展新增精确`>=0.1.7 <0.1.8`前置，旧分支保留。宿主须观察完整新表和迁移账，缺失不得作为空列表。已有库须单独批准追加迁移并核备份、原账与同版客户端；没有执行本地业务库迁移。回退须先停新写，保留已生成凭证和原收据，不能删除表/改旧SQL来回退。

## 数量型经营批次开发数据

开发数据`0.1.8`追加[经营批次迁移](migrations/20261201010000_rental_operating_lots/migration.sql)，Rental完整链为九份SQL。四张表保存原确认接收根份额、批次有效区间、逐根数量及追加事件；复合租户/空间外键、正数量与修订/区间约束随同一迁移核验。原Prisma schema、前八份SQL及发行清单/Tag字节保留，raw SQL仓储不生成另一套模型。

Tenant→权益目录→空间→批次/原来源的事务锁串行化登记与拆并，父子数量守恒、来源占用和原幂等收据同事务提交。原凭证更正/撤销需读取根消费关系，因此必须先具备完整0.1.8数据链，不能只开页面或把缺表当无消费。此迁移不把旧流水标签转换为批次，也不增加库存、确认成本或重写历史。

固定新装组合为公共14＋Rental9＋公共AI1＋Rental扩展1，共25条（含MCP30条）；后置AI前置新增精确`>=0.1.8 <0.1.9`，旧版本分支保持。现有库升级须单独核原账、备份和追加迁移窗口，不能直接跑新装SQL。旧应用不具备根消费围栏，已有批次后不得仅切旧程序继续更正凭证；须先停新写、选择支持该围栏的候选或获批的数据恢复路径，不删除批次/来源/收据来回退。

## 固定组合开发数据

开发数据`0.1.9`追加[固定组合迁移](migrations/20261201020000_rental_fixed_compositions/migration.sql)，Rental完整链为十份SQL。三张表保存当前组合、带明确数量的成员半开区间及原修订事件，复合租户/空间外键、成员类型、数量和结束边界一起核验；正文、成员索引及原幂等收据同事务提交。最大utf8mb4声明索引3056字节，旧SQL/schema与发行清单保持原字节。

组合登记和批次拆并共用Tenant→权益→空间围栏；有效组合仍引用批次时拒绝拆并。因此该应用候选必须先具备完整0.1.9结构，缺表/缺原账不能解释为空结果或无引用。历史商品套装、订单分配与手工标签不自动生成固定成员。

固定新装组合为公共14＋Rental10＋公共AI1＋Rental扩展1，共26条（含MCP31条），后置AI新增精确`>=0.1.9 <0.1.10`前置，旧分支保留。未执行本地迁移或业务库变更。现有库升级须核备份、原账与获准追加迁移；旧程序不具备组合占用围栏，已有组合后不能只切旧程序继续批次拆并。回退须先停新写并选择能保留原围栏与收据的版本或获批恢复路径，不删除组合/区间/履历来伪造回退。

## 实收取得成本开发数据

Rental 开发数据 0.1.10 在 0.1.9 后追加第十一份 Rental SQL。成本正文以真实接收关联为主键，同时关联同租户、同空间的取得凭证。事件按同一关联与修订追加，保存前后像和本人原操作号。确认与来源更正在同一空间和原凭证锁顺序下复核已确认份额。部署已有成本事实的库时须同时采用包含该复核的写入程序。存量升级、备份恢复与停写切换需按宿主实际原账单独核定。[新增 SQL](migrations/20261202010000_rental_receipt_costs/migration.sql)

## 养护工单成本

Rental 开发数据 0.1.11 在 0.1.10 后追加第十二份 SQL。正文以原养护工单为主键，事件按修订保存办理前后记录，确认过的结算来源行在当前租户和经营空间唯一。更正保留来源历史占用，防止同一凭证行在另一工单重复确认。新装组合共 28 条迁移。现有库须按原迁移账和获准窗口追加此迁移，回退须保全已确认成本、来源占用和操作收据。[工单成本迁移](migrations/20261202020000_rental_work_order_costs/migration.sql)

## 已确认的原租金分摊

本开发组合为 Rental 数据 0.1.13，追加第十三份 SQL，固定新装组合共 29 条迁移。`rental_confirmed_rent` 按原租户、空间、订单和报价行唯一保存确认事实，原报价可清理，已确认记录保留原费用标识、币种、实际区间和尾差。原操作收据与正文同事务提交。回退须保留已确认记录及原收据。另一开发分支的 0.1.12 养护迁移按各自原账整合。[确认分摊迁移](migrations/20261203010000_rental_confirmed_rent/migration.sql)

## 原实收实退人工归属

Rental 开发数据 0.1.14 增加第十四份 SQL，固定新装组合共 30 条。新表按原租户、空间、订单和追加序号保存对账归属与撤销，外键指向已确认租金行。归属仅消费原实收实退的可用金额，与原操作收据同事务提交。存量部署与回退须保全归属履历、已确认租金行和原操作收据。[现金归属迁移](migrations/20261203020000_rental_rent_cash_reconciliation/migration.sql)

## 换货租金追加归属

Rental 开发数据 0.1.15 追加第十五份 SQL，固定新装组合共 31 条。`rental_exchange_rent_attributions` 按租户、空间、订单和原换货唯一保存原入账租金差额、计价期间、实际资产区间、权重、整数分尾差与原操作。外键分别绑定同范围原确认租金行及原换货；原换货表新增相同范围唯一索引，最大 utf8mb4 声明索引长度为 3056 字节。前十四份 SQL、原 schema 和正式发行清单保持原字节。[追加归属迁移](migrations/20261203030000_rental_exchange_rent_attributions/migration.sql)

确认与原幂等收据沿原订单锁在同一事务提交，不改原费用、退款或库存。使用本读写候选须具备完整 0.1.15 数据链，缺表或缺原账不能当作没有已确认归属。现有库只能在核定原迁移账和获准窗口后追加；回退须保全冻结归属、原费用、来源对象及本人收据，不能删除新记录或重发原操作来回退。该开发版本与新装 CI 结果不构成发布或业务库迁移授权。

Rental 开发数据 0.1.16 追加第十六份 [续租租金归属迁移](migrations/20261203040000_rental_extension_rent_attributions/migration.sql)，固定完整新装账为 32 条。表 rental_extension_rent_attributions 以 tenant/workspace/order/extension 唯一；同范围外键绑定原订单和原续租，保存冻结金额、区间、权重及原操作引用。原续租追加同范围唯一索引，最大 utf8mb4 索引 3056 字节。前十五份 SQL、原 schema 和正式发行清单保持原字节。

该候选只有完成原迁移核验后可写。存量库须经原迁移账核对及单独批准追加；本片未执行本地或业务库迁移。回退保全已确认归属、原续租/费用和本人收据；不删新表或重放原动作来消除结果。完整新装 CI 不能代替存量升级验证。

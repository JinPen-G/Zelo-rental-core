# Rental 商品与资产后台

商品目录、实物资产、状态历史和数量库存共用包内页面与客户端。品类字段、套装组成、库存模式、单位和原状态载荷沿原实现，数量余额和处置限制读取服务端事实。[页面贡献](<index.tsx>) · [页面声明](<pages.ts>) · [请求工厂](<client.ts>)

## 宿主接入

宿主用 createRentalCatalogPageContext 供给当前 AdminRuntime、唯一图片读取方法、包含租户与经营空间的 scopeKey，以及当前身份读取函数，再将上下文交给 createRentalCatalogAdminContribution。图片方法使用宿主现有鉴权传输，返回原 Blob，并接收查询取消信号。上下文在 JSON 和图片请求前后复验同一页面身份。[上下文](<page-context.ts>) · [原宿主上下文](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/apps/admin/src/features/catalog/legacy-catalog-context.ts>) · [原鉴权图片读取](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/apps/admin/src/api/rentalCore.ts>)

商品页使用 catalog/view 和 catalog/manage，资产与库存页使用 asset/view 和 asset/manage。原宿主继续使用 rental-core:catalog:view、rental-core:catalog:manage、rental-core:asset:view 和 rental-core:asset:manage，兼容地址为 /rental/item-groups 与 /rental/assets。宿主将两页和已有业务页面合并为同一 Rental 贡献，菜单顺序从原养护分组声明投影。[旧路由适配](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/apps/admin/src/features/catalog/legacy-catalog-page.tsx>) · [统一 Rental 贡献](<../index.tsx>)

原管理后台的目录薄适配将主页面以及价格、订单和地点等附属标准权限通过唯一原权限映射交给当前 Auth 检查，目录和资产资源共用同一检查入口。范围变化、跨 Core 和未登记权限继续拒绝，权限码映射本身沿正式目录维护。[原权限映射](<../../src/permissions.ts>) · [旧宿主权限复验](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/apps/admin/src/features/catalog/legacy-catalog-page.tsx>)

当前品类的商品、资产、定价与履约导航术语由同一纯模块组合，页面标题消费其结果。[导航术语](<navigation-terminology.ts>)

## 编辑与读取

三个表单复用现有编辑驱动，保存按钮与回车共用本次打开代次的校验及真实请求 Promise。型号先保存原对象，再逐张上传待选照片，已返回的型号 ID 和已完成照片留在当前代次，照片失败时保留输入与剩余文件。库存作业继续使用每次打开生成的原 idempotencyKey，保存载荷保留作业类型、数量、盘点零值、地点、批次与原因。[型号页面](<CatalogPage.tsx>) · [资产页面](<AssetWorkspacePage.tsx>) · [库存作业](<StockOperationsPanel.tsx>) · [编辑驱动](<../orders/useOrderEditor.ts>)

型号列表以型号、经营资料和品类查询处理加载与错误。定价归属是附属读取，由当前已验证 Core 页面宿主核对 price/manage、order/view 或 order/create，请求前后复验权限与页面身份。表格、卡片及其预览分别呈现读取受限、未能读取或正在读取，只有成功取得分组数组后才显示真实归属或未加入分组。刷新重读必需资料及当前有权的分组，附属失败保留在归属展示中，编辑草稿沿原代次保留，创建与编辑仍要求原必需品类事实。[型号查询与刷新](<CatalogPage.tsx>) · [卡片归属](<catalogCards.tsx>) · [页面宿主](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/packages/platform-admin/src/core/useCoreSession.ts>) · [原服务端权限](<../../src/http-auth.ts>)

资产与库存主列表独立读取本页业务记录、经营资料和品类。附属型号目录沿 catalog/view、catalog/manage、order/view 或 order/create，地点目录沿 station/view，通过同一当前宿主核对后才请求，手动刷新与请求完成也复验权限和身份。主记录已经投影的型号与地点名称继续显示，缺失引用名称、图片或单位资料时明确呈现读取受限、等待或未获取，失败时撤下旧附属缓存。刷新恢复当前有权的附属资料，资产编辑及库存作业仍要求原管理权限、完整必需查询和原表单校验，原打开代次及幂等键保留。[资产与库存查询](<AssetWorkspacePage.tsx>) · [卡片引用](<assetCards.tsx>) · [库存保存与流水](<StockOperationsPanel.tsx>)

图片、资产状态历史和库存流水查询传递取消信号，缓存键绑定当前会话与经营空间。照片组件将对象 URL 绑定生成它的查询身份和原字节，身份或字节切换的首帧撤下旧图，并在替换和卸载时释放。订单等旧消费者通过同一照片薄适配接入当前宿主。[照片组件](<ItemGroupPhoto.tsx>) · [旧照片入口](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/apps/admin/src/features/catalog/ItemGroupPhoto.tsx>)

[资产详情](AssetDetailPage.tsx)登记为 `asset-detail`（`/assets/:assetId`），父级和原权限沿资产页。通过原受权资产列表定位当前对象，使用原状态历史及另经 `maintenance:view` 核定的工单读取；没有授予新业务权限或新服务端路由。当前对象不存在、读失败或范围变化时撤下旧详情，未获养护权限不请求或展示其缓存。查询及刷新在原请求工厂之外复验当前页面存续和权限，历史显示原记录时间及其偏移，不套浏览器时区；状态历史沿服务端最近200条上限，缺记录不解释为过去没有限制。

详情沿公共 `RecordDetailLayout`、`RecordFacts`、Tabs和Table组织当前状态、人工管控、状态历史与养护记录；原资产列表/卡片、甘特抽屉及工单详情互相定位同一资产。人工管控沿原受权 `asset-controls?assetId=…` 读取，未解除提示、未来开始、计划与实际结束及冻结出租/验收条件分别展示，读取失败不解释为没有限制。查询沿 `asset-detail` 缓存前缀参加原管控提交后的刷新；导航复验当前资产、原响应与页面权限，直达同车同条管控。甘特所选车辆可直接进入该车的管控列表及原新建入口。导航目标由当前注册表解析，卡片先退出预览再进入详情。库存限制常显，工单完成或计划结束均不在页面推导恢复可租，处理和验收进入原养护页面；详情本身没有写入。真实浏览器主题、键盘、窄屏和原业务HTTP仍需分别验收。

## 列表与来源

页面、卡片和列表预检从 `@rental-os/platform-admin/ui` 使用原图标、`ADMIN_TABLE_COLUMN_WIDTH`、卡片事实组件与 `ListPreflightError`。设置分区从 `/forms` 使用同一 `SettingsWorkspace`，字段、动作插槽和样式由原实现供给。[UI 出口](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/packages/platform-admin/src/components/ui/index.ts>) · [表单出口](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/packages/platform-admin/src/forms.ts>)

导出字段、只新增导入、已存在编码检查、批量状态及修订预检沿原逻辑。批量保存前重新读取资料和当前管理权限，原重复冲突由同一错误判断处理。[列表能力](<listCapabilities.ts>) · [旧列表能力入口](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/apps/admin/src/features/listCapabilities.ts>)

型号、资产和数量库存卡片保留原浏览、只读预览、关闭后命令与图片切换。按钮消费公共原生 UIArc 出口，样式与固定图片来源保留同一字节版本及许可说明。[型号卡片](<catalogCards.tsx>) · [资产与库存卡片](<assetCards.tsx>) · [图片来源](<archive/product-listing/SOURCE.md>)

原媒体及来源入口供既有导读沿原路径读取。导读转向本模块后可移除这两处薄转接。[原媒体入口](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/apps/admin/src/features/catalog/CatalogCardMedia.tsx>) · [原来源入口](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/apps/admin/src/features/catalog/archive/product-listing/SOURCE.md>)

## 资产排班

[排班页面](AssetSchedulePage.tsx)由同一目录贡献登记为 `asset-schedule`（`/asset-schedule`），沿原 `asset:view` 权限及当前会话请求工厂读取 `GET /rental/v1/asset-schedule`。查询接受带时区偏移的 `startAt/endAt`（半开区间、最多93天）、`locationId/itemGroupId/assetId/keyword/status/page`，返回经营空间时区、50行资产页、完整范围容量和待分配预约。库存资产最多2000条、每种关联事实最多10000条；超限明确拒绝，不显示部分事实为可用。公开类型从 `@rental-os/rental-core` 导出。[合同](../../src/asset-schedule.ts) · [原事实读取](../../src/mysql-asset-schedule.ts)

资产列表和卡片可进入所选资产的排班或养护工单，排班抽屉也可打开同一资产的养护列表。目标从当前注册表解析，点击时重新核当前范围和目标页面权限；卡片先完成原预览退出。两页的 `assetId` 查询参数仅定位对象，读取继续沿各自原 API 和服务端范围，资产筛选不缩小排班的完整型号/地点容量。清除资产筛选可返回全部受权资产。

日/周/月的日界沿 Core 营业时区函数；容量沿原同时占用峰值及历史缓冲计算，未分配预约计入容量，逾期已履约预占保持无确定结束。资产状态筛选、编号搜索与分页只影响车辆行，不缩小容量分母。当前维护/停用等限制的起止时间没有可靠历史时明确未定；工单条带表示原生命周期，不把计划时间或取消工单当成库存释放证据。页面观察的是读取时的当前库存事实，不是任意过去日期的完整历史回放，也不代替提交时的事务复核。

资产归属、资产状态、预占、分配与可读来源在同一 `RepeatableRead` 只读事务中取得，避免并发归还/养护提交时把不同提交时点的行拼成空闲。查询和来源权限在等待前固定，事务内及返回后仍复验原身份与地点范围；现有HTTP准入和响应前复验继续生效。快照一致不表示可以按旧页面直接配车，正式提交仍由原订单命令重核当前事实。

资产行的 `overlaps` 返回同时分配到该资产的有效预占重叠时段及数量。计算共用原库存的半开区间事件、历史缓冲和逾期未释放口径，每条预占只计一次，查询边界外的区间被裁剪；首尾相接不产生重叠。每页重叠分段同样限10000条，超限拒绝。甘特行、列表及详情显示文字提示和具体时段，不额外暴露受限订单标识；没有重叠提示不代表车辆可租。可读工单以原 `workOrderType` 区分清洁、维修等处理过程。

订单/工单来源编号分别核原 `order:view` / `maintenance:view` 以及原对象地点/本人范围；没有来源权限只返回容量所需占用，不返回客户信息。点击已授权来源通过注册导航进入原订单或工单，分配、改配和计价改期仍由原流程确认。每个条带是可聚焦按钮，并提供列表和详情作为键盘/窄屏入口；失败撤下旧数据，不解释为空闲。

人工管控条带合并关联工单的展示，有工单时负责人只从同一快照内、同一资产的受权原工单投影；工单已验收但管控尚未解除时仍可显示，没有原工单读取权限或对象不在范围内时不返回其负责人。无工单管控显示该管控保存的初始负责人姓名，旧记录缺失时不从当前人员或创建者推定。该条带的“管控详情”进入原管控页面，工单条带继续进入原工单。

排班页面在自动查询、刷新和重试的请求前后核当前资产读取权、会话及页面存续；撤权立即撤下排班、筛选资料和详情。订单/工单读取权参加缓存区分，变化期间返回的旧投影不进入当前结果。原页面卸载、范围变化或快照已更新后，旧导航及续租回调失效；这些前端检查不替代服务端的对象范围与业务授权。

待分配预约及订单条带详情在原订单可读时，取得同一快照的订单状态及履约方式，复用原 `orderQuickActions` 与 UIArc 行操作。按当前原权限定位确认、资源分配、交付、归还和续租入口；承运寄送不凭排班摘要开放续租，仍从原详情核寄送里程碑。当前状态随条带及详情显示，受限来源不返回这些订单字段。

快捷入口经注册订单路由携带原 `action` 提示，不自动选择车辆、打开提交或执行写入。订单页重新读取原状态、办理锁、候选及分配修订；续租/延期沿原试算、报价确认、补款和库存生效流程，不直接写时间。状态或权限变化沿原不可用提示处理。缺少订单摘要的兼容响应只保留原详情入口，不能推定动作可办。

可续租订单在真实归还末端位于视窗内、且与原订单有效结束时间一致时提供[末端拖动](ScheduleExtensionHandle.tsx)。拖动只显示带文字的虚线建议，原排班保持原事实；Esc、指针取消、页面卸载或重新读取使手势失效。条带详情和待分配区域的“准备续租时间”使用同一[分钟数表单](ScheduleExtensionPreparation.tsx)，可用键盘和触屏操作；营业时区显示保持一致，建议按真实经过分钟计算，夏令时不按本地日期猜算。续租作用于整张订单，不能当成单辆资产改期。无结束时间、截断条带和缺结束依据的兼容响应仍可进入原订单办理。

经确认的建议通过当前运行实例内的一次性引用和注册订单路由传递；URL仅含引用，不携带身份、时间或授权字段。刷新后不恢复建议。原订单重新核状态、履约方式及有效结束时间，用户显式采用后才预填原续租表单；不同订单、范围变化或旧建议不能覆盖表单，报价、付款和库存仍由原服务执行。承运寄送继续在原详情核真实寄送里程碑，不从排班推断可续租。订单结束时间仅从同事务的受权订单读取，受限来源不返回该字段。

筛选、列表、抽屉和动作使用公共 UIArc 适配。时间轴为 Rental 专属资源条带投影；公共出口目前没有可复用的只读 Gantt 组件，本地重建 Pro 项目甘特也没有只读合同，因此没有复制私有镜像或把项目拖拽接成订单写入。页面不宣称使用官方 Pro 原始 TSX；正式浏览器主题、窄屏及交互验收需授权宿主。

## 人工管控中心

[管控页面](AssetControlsPage.tsx)登记为 `asset-controls`（`/asset-controls`），资产详情、排班条带和菜单可定位同一资产/管控。使用公共UIArc表格、筛选、日期选择、抽屉、确认和原表单驱动；没有引入本地重建Pro源码或新日历库。时间按服务端返回的经营空间时区输入和显示，非存在的夏令时当地时刻拒绝提交。

新建、紧急停租、延期、取消未来管控和解除分别调用原命令。管控类型可配置阻租、工单与验收要求，每张管控冻结创建时的规则；须验收的类型必须关联原工单。计划结束不自动释放，延期不改旧履历，同车多条限制在库存中按区间并集合并为一次占用。原工单继续承担派工、处理、附件和验收；工单完成后仍从本条管控解除，其他限制及订单保留。[合同](../../src/asset-controls.ts) · [原事务仓储](../../src/mysql-asset-controls.ts)

无工单类型同样可以在创建时选择负责人，候选沿当前空间的有效成员、账号和受权地点读取，提交时在原事务内再次核对。管控保存人员标识及当时姓名，列表、详情、原事件和排班消费同一事实；旧记录不回填。指派本身不授予原资产、订单或工单权限，own范围保持原权威。有工单类型的后续派工继续进入原工单，管控“创建时负责人”不会冒充后继工单当前负责人；独立管控尚未开放改派。

[管控附件](AssetControlEvidencePanel.tsx)独立绑定本条管控，有无工单均可使用。新上传需要当前`asset.control/manage`、有效管控及原资产范围；图片/PDF最大20 MiB，必须有租户可用的真实文件平台，不以模拟文件作为证据。服务端按原Auth主体租约、空间/地点/own范围和Core准入核验，公共文件应用使用原上传会话、实际字节摘要、一次冻结和同事务激活审计。附件保存后不改变库存或验收结果，管控解除不删除文件；结束后不开放新的补证。列表/下载仍核当前管控读权及原资产范围，下载有成功审计和短期签名，不返回对象键。[业务参加者](../../src/file-application-asset-control.ts)

附件路由位于`/rental/v1/asset-controls/:controlId/evidence`：GET列表、POST`uploads`、POST`uploads/:sessionId/complete`、GET`operations/:operationId`及GET`:fileId/download-url`。原键观察只返回本人既有状态，不提供PUT；不存在、超时或过期仍不证明可重发。已经进入原冻结阶段时，有当前管控管理权者可显式POST`operations/:operationId/reconcile`核验原目标，沿公共完成状态机归档已有结果，不再次PUT。页面的[恢复驱动](asset-control-evidence-operation.ts)只保存原键/管控ID/描述摘要，发送前和每个阶段核对同一引用；刷新、关闭、撤权和切换范围后不自动续传，未知结果保留引用。通用`/files`权限和Core停用政策保持原边界，通用登记/完成/下载/删除不能绕过管控专用入口。

管控详情显示最近200条原操作履历，包括原因、操作者标识、修订与时间。使用公共Table的展开行核对原操作号、变更前后区间、状态及冻结的恢复条件；未记录的历史明确显示缺失，不从当前管控或当前类型补齐，也不把当前人员姓名当成历史姓名。展开只展示已受权读取的原履历，不执行写入。

普通命令在原资产锁内核原分配和预约峰值。冲突只投影当前有权读取的订单编号、标识与状态，进入原订单处理。紧急停租必须显式拥有 `rental-core:asset:control:emergency` 并确认原因；管理员标志或通配权限不能替代此码。不自动取消订单、退款或调车。页面读权由 `page.asset-controls/view` 映射原资产、养护或管控权限；写入另核 `asset.control/manage|configure|emergency`。[唯一权限映射](../../src/permissions.ts)

管控提交成功或失败后，页面等待当前范围的原管控、库存、工单履历和排班读取完成；主列表读取失败也会使相关查询失效，其他资产筛选下的管控缓存同样更新。冲突或未知结果保留原输入、冻结修订及恢复引用，只重读事实，不重发命令；附属读取失败单独提示，仍保留原提交错误。卸载、撤权或范围变化后停止原页面反馈。

HTTP公开读口为 `asset-control-types`、`asset-control-options`、`asset-control-assignees`、`asset-controls` 及管控的 `history/conflicts`，均位于 `/rental/v1`。写口使用 `operationId/expectedRevision/reason`；`GET asset-control-operations/:operationId?action=...&targetId=...` 读取本人原账，targetId在创建时是资产、类型保存时是code、其他动作是管控ID。收据确认原修订，当前状态另读；unknown不代表可以重发。原Core停用准入未放宽。[HTTP合同](../../src/http-openapi-asset-controls.ts) · [原账适配](../../src/asset-control-application.ts)

宿主通过 `operationScopeKey` 提供已验证的租户/空间/账号稳定引用，查询代次继续使用 `scopeKey/currentScopeKey`。[恢复驱动](asset-control-operation.ts)在发送前保存原键、动作、目标和修订，不保存原因或凭据；Web Locks隔离多页面。未知结果、损坏引用、浏览器存储或协调能力不可用时阻止新命令。可解释的业务拒绝先回滚本命令保存点，再把 `rejected` 结论提交到原幂等账；只有 `committed/rejected` 原收据或已确认拒绝响应才清除引用。查无收据、关闭、刷新、认证失败或提交不明不会自动重做，历史拒绝不重复返回原时点的订单字段。

迁移和真实环境前置见[数据说明](../../prisma/README.md#人工管控开发数据)。本页面已有类型及离线验证，浏览器主题、语言、键盘、窄屏与真实HTTP/MySQL并发须在授权宿主另验。

## 验证入口

类型检查消费 Rental 后台与原宿主入口。现有列表交互、导航术语和后台结构断言定位同一业务正文，原路由边界继续留在旧宿主。浏览器、真实 HTTP、对象存储与完整标准 Core 装配分别验收。[类型配置](<../tsconfig.json>) · [列表交互](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/tests/admin-list-interactions.test.cjs>) · [导航术语](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/tests/admin-navigation-terminology.test.cjs>) · [后台检查器](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/scripts/validate-react-admin.cjs>)

管控的未来开始与计划结束沿Rental后台共用[营业时点转换](../business-date.ts)和公共DatePicker确认入口。新输入遇夏令时重复/不存在时点保留输入并拒绝提交，不按浏览器时区猜选；编辑期间营业时区变化也须重新核对。计划结束仍只是计划，不自动解除管控。


## 车辆调拨

[调拨页面](AssetTransfersPage.tsx)通过同一后台贡献注册`/asset-transfers`，复用公共CorePage、表格、抽屉、表单、营业时区日期适配和原键恢复；[客户端](client.ts)读取正式`/api/rental/v1/asset-transfers`及`asset-transfer-options`。可按资产、在途/已签收/已返源筛选，查看两端地点、实际/预计时点、原因、修订及原操作履历。甘特条带和资产详情均可进入同车记录，详情常显在途限制。

调出使用`asset.transfer:dispatch`，签收/确认返源使用`asset.transfer:receive`；服务端同时核原资产数据范围和两端当前地点权。调出仅接当前可用单件资产，拒绝既有分配、管控、未完工单/处置或来源地点未来预约峰值不足。在途无自动到期，实际到达必须确认；签收才迁移地点，确认返源只结束本条。其他限制、订单和金额保持原权威。

动作先保存本账号/空间的原操作引用；失败保留输入，未知结果用`asset-transfer-operations/:operationId?action=...&targetId=...`只读核对，不能通过关闭/刷新或换键重发。该读口继续要求当前Core准入与两端/资产读取范围，未新增Core停用善后许可。业务事实和原收据在同一事务，提交后等待资产、库存、排班、工单候选和管控相关读取刷新。新数据要求见[六份迁移与升级边界](../../prisma/README.md#单件资产调拨开发数据)。


## 单件资产经营档案

本节、原登记/接收来源及取得凭证属于行业扩展的资产生命周期方向，默认关闭。普通读取与新办理先核原订阅的`rental.industry.asset-lifecycle`有效权益，再核各自业务权限和当前范围；没有目录、未开通或核验不可用时拒绝。当前仍有对象读取权限的本人原操作收据可独立核对，不能借此浏览普通详情或增加Core停用例外。原物理资产、基础库存、车辆运营和营销入口保持各自原规则。[八方向与开通依据](../../README.md)

[资产详情的经营档案](AssetOperatingProfilePanel.tsx)消费原资产身份与当前保管地点，登记自购/托管/租入/其他/待核来源、所有权人类别与名称、取得/启用/资料生效时间、可空币种、来源依据编号和说明。未知值明确为null，不自动设成自有、零成本或当前时间。单件资产不限品类；数量型库存尚无真实批次来源时不提供经营档案，不虚构单件或批次利润。

资产页仍需原`asset:view|manage`，档案另核`asset.profile:view|manage`；HTTP沿当前租户、空间、地点及本人资产可见性。普通资产查看不开放权属登记内容，管理权不含成本、利润、资金、出租或出售授权。页面以服务端营业时区录入与展示，缺失/失败/受限分开；历史补录保存实际登记时间及声明生效时间，不生成历史库存事件。来源依据当前为人工引用，未验证为采购凭证或法律权属，文件与金额随后沿取得凭证接入。

正式HTTP为`GET/POST /api/rental/v1/assets/:assetId/operating-profile`和`GET /api/rental/v1/assets/:assetId/operating-profile/operations/:operationId`，规范Core路径由原宿主映射。请求使用公开[领域schema](../../src/asset-operating-profile.ts)，POST显式提交所有可空字段、operationId、expectedRevision、原因与确认；响应为committed/rejected/unknown原收据。最近200次修订按同一读快照给出前像和后像，超限显式标记，更早原记录不删除。[HTTP文档](../../src/http-openapi-asset-operating-profile.ts)

经营档案内的[租赁追溯](AssetRentalLineagePanel.tsx)消费`GET /api/rental/v1/assets/:assetId/operating-profile/rental-lineage?after=原订单ID`。除ALC开通权益外，同时核经营档案、资产及原订单读取权；当前租户、空间、地点和本人范围不因关联关系扩大。每页在同一RepeatableRead中按订单ID升序读取20单，`nextAfter`续页，每页重新授权；新增或变更历史可返回首页刷新。只展示本资产的当前保留分配及原履历前后像、明确绑定的检查引用和原归还收据，点击回原受权订单。来源失败、缺失和空结果分别呈现，不返回客户联系方式、金额或检查正文。

[原事实投影](../../src/mysql-asset-rental-lineage.ts)不把分配表的createdAt/updatedAt、当前资产状态或计划租期当成交接时间。新完成的直接交付、领取检查、承运签收和换货沿原事务保存pickupReceipt，记录本次实际领取时间、独立登记时间、原批次与分配数量；换货旧物沿原returnReceipt保存其实际归还依据。数量部分归还保留原领取来源，不重复生成领取。旧记录缺失保留待核，不从检查登记时间补造历史。承运订单级起租时间仍单列，仅原签收动作明确绑定的分配带有领取收据，不能套给换货后的资产。

资产履历按营业时区展示领取依据及归还收据；原资产、经营档案、订单权限和ALC开通门禁保持。原交付流程的事实记录不额外要求开通Pro；Pro关闭不阻止普通交付，也不开放本专项的履历页面。没有新增入口、迁移或Core停用例外。这里只提供实物交接来源，尚不计算计租时长、利用率、收益或现金；后续经营归集仍须核原费用及明确计租区间。

同一履历展示客户实际持有区间。原直接交付或检查领取按原归还收据闭合，换货以旧物归还及新物领取各自记录为准。承运签收须与原订单起租记录一致，持有终点取已核验客户交寄，仓库实收仍展示在原归还栏目。缺原事实、原事实冲突和仍在持有分别显示，开放区间无推算终点。计租分摊还须按原费用覆盖的期间单独核对。

[仓储](../../src/mysql-asset-operating-profile.ts)只写经营档案及逐修订事件；[应用](../../src/asset-operating-profile-application.ts)复用原幂等账、当前授权和同一事务，版本冲突保存明确拒绝收据，失败不留下半份档案。相同原键异参拒绝。原收据按本人账号/空间/资产核对，不因后继修订失效；没有新增Core停用善后许可。页面[恢复驱动](asset-profile-operation.ts)只保存原引用，不保存权属内容，存储/跨页锁不可用不派发，unknown保留且不自动重试。确认成功后刷新失败应重读资料，不重发原修订。

数据版本与追加迁移见[经营档案数据说明](../../prisma/README.md#单件资产经营档案开发数据)。当前切片不包含采购凭证确认、成本、收益、折旧、退出、真实批次与合作授权，不能以档案保存当作这些链路完成。真实登录浏览器及业务数据库并发、旧库升级需单独授权验收。

## 原登记与接收来源

经营档案同时读取原`onboarding`事件：原事件号、当时资产编号、单件数量及实际记录时间。缺少原事件与来源冲突分别显示，不使用首条其他状态变更补证；原事件未记录型号、地点或采购发生时间时保持缺失。当前资产和经营资料仍沿原权限读取，登记事件本身不确认付款或法律权属。

[库存流水](StockOperationsPanel.tsx)的“查看原始入库来源”打开[只读来源浏览](StockReceivingSourcesPanel.tsx)，消费`GET /api/rental/v1/stock-receiving-sources`。它只接受原`receive/single`正数量与完整前后余额，排除盘点增加、调拨、归还、养护释放。使用原流水ID和operationId定位，展示真实已收数量、原型号/地点ID及明确标注的当前名称；batchLabel只是原手工标签，不推导批次余额或剩余成本。[领域合同](../../src/asset-receiving-sources.ts) · [仓储](../../src/mysql-asset-receiving-sources.ts) · [HTTP合同](../../src/http-openapi-asset-receiving-sources.ts)

筛选`itemGroupId/locationId`与当前租户、空间和原地点范围取交集，游标绑定原筛选及记录截止，单页1～100条，默认50。每页独立使用RepeatableRead并复验当前身份；分页不是跨请求长事务或全历史导出，不显示截取数据的全量总额。营业时区来自原空间配置。开通资产生命周期方向后，原库存读取权限可看来源，不包含采购金额、供应商资料或内部成本；员工仅开放同一GET，Core停用原善后集合保持。页面刷新/失败/空结果/撤权分别呈现，库存作业成功后使来源查询失效。该来源切片没有新增数据表、写入、迁移或付款动作。


## 资产取得凭证

[列表和注册详情](AssetAcquisitionsPage.tsx)位于`/asset-acquisitions`与`/asset-acquisitions/:acquisitionId`，分别显示凭证行、分批原接收关联与最近50次修订；历史前后像保留原金额、数量、原因和操作号。录入使用[原表单驱动](../orders/useOrderEditor.ts)及公共UIArc的日期、表格、抽屉和确认入口，营业时点按服务端空间时区转换。权限不足、失败、空结果和未知金额分别展示；分页不提供全历史汇总。

独立权限`asset.acquisition:view/manage/confirm`映射原`rental-core:asset:acquisition:*`。manage负责草稿、提交、取消及原接收关联；confirm负责确认、退回和追加更正。普通资产查看不开放来源方/金额；服务端始终核当前租户、空间、地点、own创建者以及关联资产的原范围。员工接口只放行读取及manage动作，核对类动作留营运端。Core停用没有新增善后放行。

[正式合同](../../src/asset-acquisitions.ts)与[HTTP说明](../../src/http-openapi-asset-acquisitions.ts)供给`GET asset-acquisitions`、`GET asset-acquisition-options`、`GET asset-acquisitions/:id`、`POST asset-acquisitions/:id/commands/:action`及`GET asset-acquisitions/:id/operations/:operationId?action=...`，均在`/api/rental/v1`。列表每页50条，候选按型号/地点每页50条；原来源筛选只收窄范围。来源编号及手工批次标签不能代替内部身份。单件原事件未记历史型号/地点时，明确为关联时当前资产范围；数量接收保留原流水范围。

凭证可有最多30行、200条关联历史。行总额包含运装费用，税额是其中税额；缺失保持null，提交核对须补总额和依据。确认、成本核定、付款与实际入库分别办理。每次关联同时检查本行余量和原实收余量，同一实收可按明确数量合法拆分到多行，超过原量拒绝；撤销只追加原关联的撤销事实，不减少库存或退款。更正有接收历史的行时保留其目标/币种，不将已收数量改小。数量层级不伪称真实批次利润。

每行显式登记型号计量单位，保存/提交/确认及新增关联核当前型号单位；已有接收历史的既有单位冻结，金额更正不跟随后来的型号单位变化。原正文缺单位时详情/历史显示待核，普通读取不补填；须通过原草稿保存或追加更正明确补录，保留前像。原接收事件未记录的历史单位仍缺失，本片不生成单位换算或重写原库存数量。

[仓储](../../src/mysql-asset-acquisitions.ts)在原幂等事务内提交正文、范围索引、关联账和事件，[恢复驱动](asset-acquisition-operation.ts)在发请求前持久保存本人/空间的原键、动作、目标和修订。浏览器存储/Web Locks不可用不派发；unknown、认证失败或断线不换键重发，只查询原收据。确认后刷新失败只重读资料，旧修订的收据不被新修订替代。

原单件经营档案和[库存接收浏览](StockReceivingSourcesPanel.tsx)提供受权凭证导航。核对依据可使用真实线下材料引用或本凭证已完成附件；两者均不证明银行付款。成本/支出归集仍由后续正式业务确认。数据要求见[追加迁移说明](../../prisma/README.md#资产取得凭证开发数据)。离线编译/源行为与CI空库不代替真实登录页面、业务并发、现有库升级或真实存储验收。

[附件面板](AcquisitionEvidencePanel.tsx)沿原公共文件服务上传 jpeg/png/webp/PDF，单份不超过20 MiB，每凭证最多200份进行中或已完成附件。先保存草稿取得稳定ID，再上传；草稿上传需manage，已确认凭证补件需营运端confirm，待核对或已取消时不接受新附件。上传声明绑定原凭证修订、本人原键与内容摘要，当前修订变化后不能继续派发新内容。原文件能力未配置时明确不可用，不生成模拟成功。

上传与正文选择分开。保存草稿或追加更正时，`fields.evidenceFileIds`显式选择最多30份已冻结的本凭证附件；提交/确认在同事务重新核验原文件、当前凭证与上传时原修订的地点/本人/关联资产范围。已确认修订不随新上传改变，后续更正保留原清单前像；取消选择不删除文件。旧历史未记录清单时保持缺失，旧客户端省略字段时保留既有清单，明确空数组才表示未选。缺失或不可读的附件显示原引用及原因，不补占位材料。

专用[文件参加者](../../src/file-application-acquisition.ts)由同一原Auth、事实仓储和文件存储实例装配，HTTP位于`/api/rental/v1/asset-acquisitions/:acquisitionId/evidence`：GET列表、POST`uploads`、POST`uploads/:sessionId/complete`、GET`operations/:operationId`、POST`operations/:operationId/reconcile`、GET`:fileId/download-url`。普通读写与下载核当前ALC权益及原业务权限，通用文件接口不能代替专用入口或删除正式证据。原清理只处理未完成上传及已完成暂存对象。

[浏览器恢复](acquisition-evidence-operation.ts)在每个运输步骤前保留相同原引用。unknown只观察，不生成新上传地址或重传；明确核验仅读取已占用的原冻结目标。Pro到期或凭证状态改变后，当前仍有原对象权限的本人可以观察原键，持原动作权限者可归档已有冻结结果，不因此改变已确认凭证清单。详情不可读时仍保留本地原键核对入口；Core停用没有新增放行。下载需当前范围、原文件审计和有效HTTPS引用。

本片沿开发数据0.1.7的原JSON正文和公共文件表，不增加SQL或修改旧发行。选入新字段后，旧应用的严格正文解析器可能拒绝该修订；回退须使用能读取该正文的候选或原备份方案，不能删除字段、文件或原履历来伪造兼容。

## 数量型经营批次

[经营批次页面](OperatingLotsPage.tsx)使用`/operating-lots`与`/operating-lots/:lotId`。从已确认取得凭证进入登记，选择原有效数量接收关联，明确数量、权属、识别依据及经营生效时间。仅当前QUANTITY类型且与确认行原单位一致的来源可登记；生效时间不能早于原接收登记或晚于当前时间。已有手工batchLabel不自动转换为批次。列表每页50条，以after/nextAfter续页，筛选只收窄当前范围，每页重新授权。

独立`asset.batch:view/manage`权限沿原角色映射，普通读写另核资产生命周期Pro权益，默认关闭。登记还需读取原取得凭证的权限与原地点/own范围；批次读取不会返回凭证供应商、金额或成本。服务端复验当前身份、租户、空间、地点及本人创建范围，营业时区由原空间提供。员工仅接受同样的GET及登记/拆并POST，Core停用的原恢复集合不扩大。

根登记按原claim份额占用数量，多根累计不能超量；拆并不会再占用一次原接收。操作先读全部父批次再填写子批次及逐根来源份额，支持1～10父和1～10子，禁止一进一出重命名。合并必须同型号、原地点、单位、币种和登记权属；每个原根的数量精确守恒，不能丢失、重复或按价格猜比例。提交在同事务结束父批次并启用子批次，区间为半开边界；详情保留来源、父子导航及原办理履历。经营批次不提供当前实物逐批余额，不改变库存、不确认成本，不授权合作资产出租或处置。

[领域](../../src/operating-lots.ts)、[仓储](../../src/mysql-operating-lots.ts)和[原操作应用](../../src/operating-lot-application.ts)沿同一幂等事务提交批次、来源份额及前后像。已被根登记消费的原接收关联不能撤销；破坏原数量、金额或取得依据的更正拒绝，说明/附件补件仍沿原凭证流程。来源调整与成本消费须走其后续正式动作，不覆盖已使用依据。

[HTTP合同](../../src/http-openapi-operating-lots.ts)在`/api/rental/v1/operating-lots`提供列表GET、`:id`详情GET、`:id/commands/:action`POST（register/restructure）和`:id/operations/:operationId?action=...`原收据GET。浏览器[恢复驱动](operating-lot-operation.ts)在发送前保存原引用，unknown或断线只核同一原收据；撤权、范围变化或收据不匹配时不清原键。Pro关闭后仍可在原本人/对象授权下核对原结果，不能借此浏览普通详情或提交新动作。真实页面、业务MySQL并发与存量升级需在获准环境另验。

## 固定组合与成员区间

[固定组合页面](FixedCompositionsPage.tsx)通过`/fixed-compositions`与`/fixed-compositions/:compositionId`登记实际组合、重组成员和结束组合。它与商品的BUNDLE配置、订单分配分别保存：商品配置不能回填实际成员历史，组合登记不改变可租库存、原订单或人工管控，不确认成本。后续经营归集须选择组合或成员单层，不能重复计算。

普通读取与写入均要求资产生命周期Pro权益（默认关闭）以及独立`asset.composition:view/manage`。每名成员还须符合原单件资产/经营档案或经营批次的读取权、租户、空间、地点和本人范围；组合权限不扩大成员权限。单件须已有经营档案，数量成员须是有效经营批次。详情核完整前后像和成员区间，再按当前授权提供原成员导航。列表每页50条，受权范围变化、失败与空结果分别反馈。

每次1～30个不重复成员；单件数量只能为1，批次数量不能超原数量。先读取全部原成员，提交冻结其原修订；服务端在同一Tenant→权益→空间→组合/原成员事务中再核来源、修订及半开区间峰值，不能把不同时期成员相加。同一单件不可重叠，批次在不同组合的重叠数量不可超量。批次仍有未结束组合引用时拒绝直接拆并，须先结束或重组原组合。

登记可填写已发生且不早于成员来源的生效点，另存实际登记时间与核对依据。重组在提交瞬间结束旧成员并启用新成员；结束只关闭本组合。每组合最多200修订，199后只允许结束。详情保留各期冻结来源与结束边界，页面按空间营业时区展示；当前名称、型号、地点、单位是本次登记快照，不伪称过去实物状态，也不追溯改写旧组合来源。

[HTTP合同](../../src/http-openapi-fixed-compositions.ts)提供组合列表/详情、`/fixed-composition-members/:kind/:id`成员准备GET、`:id/commands/:action`POST（register/revise/close）及`:id/operations/:operationId?action=...`原收据GET。[原应用](../../src/fixed-composition-application.ts)沿现有幂等事务与收据；[恢复驱动](fixed-composition-operation.ts)在发送前保存本人、空间、原键、目标、动作与修订。unknown仅核原结果，撤权或错误收据不清键；Pro关闭后仍可在当前原对象及成员权限下读取本人原收据，不放行普通读写，也不扩大Core停用的原恢复集合。

需要完整开发数据0.1.9；新增结构见[迁移说明](../../prisma/README.md#固定组合开发数据)。离线源验证不代替真实登录页面、业务MySQL并发或存量升级验收。

## 取得成本依据

在已确认的取得凭证中打开「取得成本依据」，查看每行的实收与待收份额，展开实收部分可追溯至原接收及关联标识。接口为 `GET /api/rental/v1/asset-acquisitions/:id/cost-basis?revision=...`，要求当前凭证修订、凭证读取权、独立 `asset.cost:view`、资产生命周期 Pro 权益和原业务范围。当凭证发生更正或接收关联有变时，刷新凭证再核对。

份额使用该修订中有效接收关联的追加顺序，按行总金额和累计接收数量计算到分，相邻累计值之差归本次接收。10 件合计 1,000 元，已收 4 件时对应 400 元，待收 600 元。1 元分三次等量收齐时分别为 0.33、0.34、0.33 元。缺少原单位或金额时保留待核。此页面提供成本办理前的凭证金额依据，正式入账及实际支付分别沿各自的业务记录核定。

[金额计算](../../src/acquisition-cost-basis.ts) · [接收份额页面](AcquisitionCostBasisPanel.tsx) · [HTTP 合同](../../src/http-openapi-asset-acquisitions.ts)

## 实收取得成本

打开「取得成本依据」，展开凭证行，在一笔原接收的「实收取得成本」中登记。每笔关联有独立成本修订。填写资本化成本、日常费用或两者，合计必须等于本笔实收份额。例：10 件合计 1,000 元，已收 4 件，本笔可登记为资本化 300 元、日常费用 100 元。按经营空间时区填写已发生的服务期间，并附核对依据与本次办理原因。

具备成本查看及登记权限的人员可保存草稿、提交核对。具备成本查看及确认权限的经营端人员可退回、确认或追加更正。凭证在送核后发生修订，须退回草稿并重新核对。确认后的来源金额、数量、币种和已用份额受保护，说明、附件等允许的补充仍沿原凭证办理。成本履历显示最近 50 次操作及修订前后资料。

成本办理使用资产生命周期 Pro 权益和原凭证、地点、资产、本人范围。浏览器保留本次操作号，响应丢失后可在取得凭证页核对原操作。普通读取需当前权益，原收据按当前身份和原对象范围单独读取。[办理页面](ReceiptCostPanel.tsx) · [接口合同](../../src/http-openapi-receipt-costs.ts)

## 经营批次的取得成本

经营批次详情按每个原来源展示登记数量、实收关联、成本确认修订，以及归属本批次的资本化成本和日常费用。成本尚未确认时显示「取得成本待核」。读取同时核批次、取得凭证、成本查看权限和当前地点或本人范围。

同一接收登记多个根批次时，用累计数量计算到分。先分配总额，再按已确认分类分配该段的资本化金额，余额归日常费用。例如同一笔接收三件共 1 元，资本化和日常费用各 0.50 元。三次按单件登记时总额依次为 0.33、0.34、0.33 元，资本化依次为 0.17、0.17、0.16 元。拆并沿原事件冻结的子批次顺序分配本次参与的父批次份额。历史父项和后继子项各自有生效期间，读取显示当前已确认成本修订。

接口为 `GET /api/rental/v1/operating-lots/:id/acquisition-costs?revision=...`。新登记会在原事务记录该根在实收数量中的起点，历史根按原登记时间及稳定 ID 在未占用区间中排序，无需改写原文。该内部起点仅供成本计算。[批次金额分配](../../src/operating-lot-costs.ts) · [批次详情](OperatingLotsPage.tsx)

## 单件资产的取得成本

单件资产详情的「经营档案」沿原始登记事件查找唯一有效接收关联。已确认时显示资产对应的币种、实收金额、资本化与日常费用、凭证修订、成本修订和办理时间。未关联、待确认与来源冲突分别显示。取得凭证仍提供原始修订及独立办理入口。

`GET /api/rental/v1/assets/:assetId/operating-profile/acquisition-cost` 在同一快照内复核当前资产、经营档案、凭证及成本读取权和资产生命周期 Pro。资产后续换地点或改型号时，归属继续使用原登记与真实接收关联。[单件成本页面](SerializedAcquisitionCostPanel.tsx) · [HTTP 合同](../../src/http-openapi-asset-operating-profile.ts)

实收成本详情可按经营空间时区选择截至时点，核对当时已登记的确认金额、资本化分类、依据及修订。查询覆盖完整修订链，支持早于最近 50 次履历的时点。确认之前显示当时尚无已确认成本。[工单成本](../work-orders/README.md#已验收工单成本)

# Rental 订单后台

订单列表、新建、详情及配货、资金、单据、承运和换货检查共用包内业务实现。原组件、字段校验、金额精度、历史快照、归还批次和原操作收据沿原逻辑维护。

新建页通过 `GET /rental/v1/quote-marketing-options` 读取当前空间唯一策略下的可指定方案标识、名称及版本。该读口沿原下单权限取得同一份持久策略与发布配置，不开放营销草稿；新策略不再显示旧方案候选，旧模式保持旧方案。读取失败保留原选择并显示重试，实际报价仍由Core判断完整资格与规则，显式失效方案不自动替换。

## 原始净租金

新订单下单时按当次报价与订单输入的正式配对，把稳定订单行标识保存在原租金费用行。原始净租金接口用原报价费用及本次授权可见的订单核对这个关联，换货后仍指向原行。存量没有明确关联时显示待核实。关联异常单独提示，已可核对的原始金额仍可查看。

展开原报价行可核对逐件净租金试算。系统先核对原报价已有的净租金、单件分配数量、已生效的逐次换货及原交接，再在原费用期间内按实际持有毫秒数加权。以整数分分配，余分按余数从高到低、原资产标识排序归属。当前只能看见部分资产、还有未闭合区间或欠缺可信单件映射时，整行显示待归集。试算提供后续确认的依据，收款、退款和已经确认的经营金额沿各自原记录办理。

普通整单归还若没有分配收据，可用同次实物处置原记录作终点。系统须同时核对订单、分配、预占、资产、数量及完整去重键。换货和承运仍使用自己的原时间依据。缺少唯一匹配时保持待核。

具备确认权限的人员可在订单详情选择待确认报价行并填写原因。服务器按原订单锁复核预览版本、权益和全部资产范围，确认后独立保存该行金额、参与资产及原区间、权重和尾差。一条原费用行只确认一次。已确认记录可在原报价过期后继续按原授权读取。办理结果待核时，页面保留本人原操作，只查收据。这里确认的是原租金经营归属，后续款项核销、退款及关期调整沿对应原依据处理。

具备原财务查看权限的人员可核对原租金的实收和实退。单一费用行已确认、原订单完全由该租金构成，且原实收实退与实际收款流水及已入账核减一致时，页面按已确认权重展示现金归属。多行及混合费用订单可由具备原财务对账权限、当前订单及资产范围的人员援引真实凭证，将一笔已核原实收或实退的部分金额登记到已确认原报价、换货或续租租金行。每笔流水共用原归属序列及余额；后续来源按原确认的资产区间和权重分摊，不改原费用与支付账。未归属余额仍留在原流水；正租金来源的实收不超过该来源净额，实退不超过该来源实收。已确认负调整仅接受原实退，累计不超过该核减金额，同时受同一原报价行已归属净实收约束；已退款占用的收款归属须先撤销相关退款归属才能撤销。撤销追加履历，自动分摊与人工归属不会同时计入。待核仅回读本人原键。订单资金总额和资产现金归属分别展示。欠款、模拟流水、押金与预授权不能充当租金实收。此处是现时核对结果，关期调整另有正式办理流程。

已确认租金行可以单独查看换货的经营费用调整。页面以原换货计价分段、原优惠、实际服务项目以及原费用入账或核减审核为依据，分列租金、服务与合计。待审、驳回、原记录缺失及混合费用仅核减一部分而无法区分归属时，分别显示实际状态。换货费用调整与上方逐件原始净租金、原实收实退分别核对。

具备 `rental-core:asset:revenue:confirm` 的人员可在[换货归属面板](OrderExchangeRentAttributionPanel.tsx)准备并确认已入账租金差额。每次换货以原生效时间到原计价尾段结束的期间为范围，按该范围内实际且已闭合的资产持有时长分摊；后续换入的资产参与其实际承担的部分。金额以整数分分配，负差额保存负份额及原尾差。服务费单列，确认归属不写费用、库存或退款账。一笔换货仅确认一次，原租金份额保持。

正式入口在 `/api/rental/v1/orders/{id}/original-rent-attribution/exchange-attributions`：`GET` 读取确认记录，`GET /{exchangeId}/preview` 准备，`POST /{exchangeId}/confirm` 提交预览摘要、原操作号、原因和明确确认，`GET /operations/{operationId}` 核对本人原收据。普通读取和确认都核当前订单、全部参与资产、本人及地点范围和资产生命周期 Pro。当前浏览器须能保留原引用并协调其他标签页；未知结果保留同一原键，只读原收据。Pro 停用导致普通读取不可用时，已保留的本人原收据仍按原读权限和对象范围独立核对。缺实际交接、未入账、待审核或混合部分核减不能证明租金份额时，不提供确认。

订单详情的「费用与资金」可展开原报价定价对象与租金行。读口 `GET /api/rental/v1/orders/{id}/original-rent-basis` 同时要求订单查看、`rental-core:asset:revenue:view` 与已开通的资产生命周期 Pro，沿订单地点和本人范围筛选。它从订单所绑定的原报价核对租金、营销、优惠券和会员减免。共用同一计价对象且只保存组合减免时，展示可核对的组金额，单行金额标为待归集。原报价或减免依据缺失、冲突时保留对应状态。页面将金额标为原始净租金，订单后续变更和资金流水沿原栏目读取。[净租金面板](OrderRentBasisPanel.tsx) · [HTTP 合同](../../src/http-openapi-order-rent-basis.ts)

## 接入入口

- [页面贡献](<index.tsx>)绑定当前宿主上下文，[页面声明](<pages.ts>)供路由、菜单和面包屑共用。
- [请求工厂](<client.ts>)复用宿主唯一认证请求，直接读取方法支持取消信号。
- [页面上下文](<page-context.tsx>)绑定当前已验证会话、Rental 经营空间、原权限、原单次请求和现有引用库，并由宿主供给客户预览、商品图片和 AI 事实入口。
- [原列表入口](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/apps/admin/src/features/rental-core/RentalOrdersPage.tsx>)、[原新建入口](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/apps/admin/src/features/rental-core/RentalOrderCreatePage.tsx>)与[原详情入口](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/apps/admin/src/features/rental-core/RentalOrderDetailPage.tsx>)通过薄适配消费同一实现，保留旧深链接。

宿主使用 `createRentalOrderPageContext` 固定页面的会话与范围。上下文的 `requestOriginal` 复用公共 HTTP 的单次模式，`references` 绑定[公共引用库](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/packages/platform-admin/src/operation-reference.ts>)。三个换货 hook 在派发前保留原键，恢复沿原查询与收据进行。

订单和[养护工单](<../work-orders/README.md>)通过[Rental 贡献组合](<../index.tsx>)登记为同一个 Core。宿主通过已登记目标处理列表、新建、详情和养护导航。新建页面使用订单列表作为父级，继承原创建权限和 `/rental/orders/new` 兼容地址。

## 公共接点与装配

列表、新建、详情和单据使用 `@rental-os/platform-admin/ui` 的原图标、列表宽度及 `PageEnter`，加载反馈使用 `/shell` 的同一 `LoadingState`。原列表列定义、页面参数和阶段动作继续由本模块提供。[UI 出口](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/packages/platform-admin/src/components/ui/index.ts>) · [加载出口](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/packages/platform-admin/src/shell.ts>)

包配置提供 `admin/orders`、`admin/orders/client`、`admin/orders/logic` 与 `admin/orders/pages` 正式出口，分别指向 `index.tsx`、`client.ts`、`logic.ts` 和 `pages.ts`。后台类型配置同时包含贡献组合、订单和养护页面。旧宿主的列表、新建与详情导航均投影本模块声明，公共配置与最终授权映射由宿主装配维护。

[旧宿主适配](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/apps/admin/src/features/rental-core/legacy-order-context.tsx>)从同源页面声明投影旧路径和权限，绑定原 `adminRuntime`、实际 AuthStore、原跨领域组件及引用库。订单编辑以打开代次隔离异步校验。原生提交直接等待本代次的 `validateFields`，按钮、回车与浮层确认共用公共表单保存方法。实际请求在途时保留编辑对象，失败保留原输入与未决引用。

`requestOriginal` 使用公共请求的 `retryAuthentication: false` 保持原单次派发，继承同一会话取消与迟到响应围栏。操作引用库从公共 `forms` 出口接入，原引用路径保留同源兼容转接。

确认订单、领取、归还与结算的阶段主动作由当前 `CorePage` 声明，通过 `CorePageActions` 放回原正文流程区。报价和创建保留原报价卡片的大尺寸满宽按钮，创建成功后的查看订单和继续新建保留原 `Result.extra` 位置，返回通过 `navigation` 槽位保留正文起点的原 text 按钮，继续使用当前登记的订单列表目标。`data-core-page` 与 `data-core-action` 共同限定定位目标，供订单 `action` 深链接聚焦当前可见的实际操作入口。禁用入口使用可聚焦容器，`allocation` 定位原配货分区。用户确认、业务执行及原结果读取沿原方法分别进行。

[原资源分配面板](OrderAllocationPanel.tsx)的自动补齐、整组锁定和单项锁定携带点击时已读取的订单分配修订，并由公共 `ActionButton` 等待原命令及刷新结果；不依赖先打开选择窗口。选择/改配、解锁和释放表单继续使用打开时冻结的修订，候选刷新不能替换它。成功或失败都使排班查询失效并重读权威事实，失败保留选择与原因；服务端原幂等键、办理锁、改配权限及修订冲突语义继续生效。

领取／归还检查先等待原办理锁和刷新结果，再打开原表单，失败保留原反馈并返回 `false`。同阶段、同归还批次共用在途 Promise，准备期间的其他批次返回 `false`。派发前、办理锁返回后和刷新完成后均复验原页面身份，卸载后的迟到响应停止写入 token、打开表单和播报旧错误。已确认的原办理 token 保留在原存储中，供原办理流程核对。

检查打开动作声明真实 `pending`，手动开始／结束办理和部分归还入口共用准备状态。公共打开驱动同步调用 `open`，订单准备等待和防重由本模块承担，通用异步打开合同仍由公共装配维护。直接交接、确认和结算返回原命令 Promise。

续租、取货后换货和部分取消的试算使用原 `Button`，沿原文案、位置和加载状态呈现。异步校验按当前编辑代次执行，同代次的重复点击共用在途试算。续租提交同样保留原 primary 按钮，按钮与回车继续通过现有编辑驱动等待校验和原提交结果。[订单详情](<RentalOrderDetailPage.tsx>) · [编辑驱动](<useOrderEditor.ts>)

车辆排班的时间建议由[一次性准备引用](orderExtensionPreparation.ts)交给[原订单提示](OrderExtensionPreparationNotice.tsx)。它只在当前页面运行实例有效，原 `action=extend` 仍只定位；用户点击采用后才打开原表单，不自动试算、申请锁或执行写入。采用时核当前会话、权限、订单标识/状态/履约方式与原有效结束时间，已有续租表单不被覆盖。跨订单、撤权、刷新或已采用的引用失效；建议不是幂等操作或业务收据。绝对时间直接交给原日期控件，页面时区展示不重解释原瞬间。

原订单结束时间、状态或履约方式变化时保留续租输入并作废旧试算。续租试算/提交及补款冲突沿原错误反馈，重读原订单与排班；提交和补款成功同样刷新排班。待补款申请不把条带提前延长，只有原服务确认生效才改变租期和占用。

## 新建报价与客户原委托

[新建页面](<RentalOrderCreatePage.tsx>)复用原会员、预约身份、地址、租期、定价分组、优惠和增值服务控件，所有读取键绑定当前会话与 Rental 范围。报价与创建保留原大尺寸满宽按钮，按钮与原生回车共用字段校验和服务端报价；创建提交该报价的原快照。消息提示复用公共 UI 出口的原 `App` 适配。创建后的列表、详情和继续新建动作沿正式页面声明处理。尚未创建订单的字段、报价及增值服务选择通过公共 `UnsavedChangesGuard` 提示放弃或继续编辑，报价与创建在途时保留当前页面。报价结果仍属于未提交的订单草稿。

[表单绑定](<useOrderEditor.ts>)保留原 `validateFields` 的字段与选项两种重载。同一编辑代次复用绑定对象，查询刷新期间的校验继续使用原对象。会员、字段或增值服务改变时清除已显示报价，旧代次的响应保持隔离。创建请求在途时保留输入，报价与创建失败沿原消息提示反馈，页面保留原表单布局。

报价总额的原颜色、字号、字重和行高由[页面样式](RentalOrderCreatePage.module.css)随页面加载，引用同一公共 Token；独立 Rental、多 Core 与旧后台都不依赖旧宿主额外注入这段业务样式。

[客户委托面板](<EnterpriseMerchantOrderDelegationPanel.tsx>)与[原来源 hook](<enterprise-merchant-order-delegation.ts>)读取客户已签原 D，分别处理来源核对、明确执行和 Core 原结果读取。原企业管理及订单操作权限、浏览器引用协调、来源字段核验和历史存储键继续生效，单次传输使用上下文 `requestOriginal`。执行结果为 `unknown` 时保留同一 D，后续从原结果入口核对。

## 验证入口

复用[订单列表呈现](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/tests/rental-order-list-presentation.test.cjs>)、[订单命令边界](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/tests/rental-order-command-review.test.cjs>)、[日期时间消费者](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/tests/admin-datetime-range.test.cjs>)、[服务原引用](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/tests/rental-service-execution.test.cjs>)和[企业消费者](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/tests/enterprise-consumers.test.cjs>)的现有断言，类型检查消费正式包出口。列表语言呈现与原型同名文本的回退语义由[公共语言入口](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/packages/platform-admin/src/app/locale.tsx>)提供。

宿主验收分别核对浏览器、真实 HTTP／数据库、对象存储及完整标准 Core 装配。

## 续租费用与逐件归属

[续租归属面板](OrderExtensionRentAttributionPanel.tsx)在原订单「费用与资金」核对已生效续租。独立续租只采用原新增租期和冻结逐行金额；原版本整单重算采用完整计租期间，减去原报价及本次真正消费的前序追加、批准核减。批准核减来源用原收据里的引用核对，后来的审批不倒写此前依据。待补款、取消、过期、待审和驳回各自显示原状态。

租金、服务、履约费用分项勾稽到原费用账。整单重算的 fullChargeLines 只含完整租金行和本次新增服务；原服务及履约汇总、营销/券/会员评估沿原冻结来源读取，不能误把该数组当完整费用账或再扣一次优惠。缺少逐行净额、已闭合实际交接或完整资产权限时保持待归集。用量/套餐无法证明时长分摊时不提供确认。承运使用原签收起点核验，客户交寄终止计租，仓库实收单独保留。

正式入口为 `/api/rental/v1/orders/{id}/original-rent-attribution/extension-attributions`：`GET /sources` 读费用来源，`GET` 读确认记录，`GET /{extensionId}/preview` 准备，`POST /{extensionId}/confirm` 提交预览摘要、原操作号、原因及明确确认，`GET /operations/{operationId}` 只读本人原结果。一份续租只能确认一次；有权用户按原订单锁重新核价依据及当前资产范围，冻结原金额、区间、权重与尾差。同键不同内容拒绝，未知结果保留原键，页面不自动重发。

普通读取与确认需资产生命周期 Pro、订单查看、收益查看以及原资产权限；确认另需收益确认权。Pro 未开通默认拒绝；关闭 Pro 后本人原收据仍按当前原对象权限独立核对。原 Core 停用恢复集合未扩展。该动作只确认经营租金归属，不延长订单、收费或退款；已确认续租租金可在原现金归属面板选择，关期及总额汇总仍沿各自原权威接续。

现金正式入口继续使用原 /original-rent-attribution/cash、/commands 和 /operations/{operationId}。allocate 正文的 quoteLine 保持原报价行身份；可选 target 为 { kind: "exchange" | "extension", id }，绑定相应已确认来源，不传时沿原报价。追加撤销保留相同来源，旧正文和旧本人收据不改写。页面显示来源类别/原ID及服务端可归属余额；未决响应沿同一原键 GET 核对，不自动重发。普通读写核原财务权限、全部参与资产及 Pro；本人原收据仅核该原目标当前权限，Pro关闭不阻断恢复。

本次复用原JSON履历和确认来源，不新增SQL。服务器与页面应同版部署；存在后续来源的记录后，旧版只认识报价行的严格读取器无法解析这些记录，回退需保留支持该来源的读取版本，不删履历或重写成报价行。企业回款、保证金抵扣及缺原行级来源的资金仍按原资金可核状态处理；本片不把它们推定为资产租金。

# Rental 商业后台

定价分组、整体价格版本、调价计划、优惠、优惠券和服务容量共用包内页面与客户端。价格、预算、券状态和容量占用读取原服务端事实。[页面贡献](<index.tsx>) · [页面声明](<pages.ts>) · [请求工厂](<client.ts>)

多规则营销使用独立的[版本合同](../../src/contracts.ts)、[选择器](../../src/discount-selection.ts)及[草稿发布入口](../../src/marketing-plan.ts)。`single_rule_v1`只选一个方案的一条规则：规则只减免公共条件和规则条件共同命中的租金行，其他行保持基础价，按整单租金比较。例如A600+B400仅A九折，候选租金940。`fixed_price`表示每件标的完整请求租期的固定租金，只乘数量一次；必须有`rentalDuration`单位及至少一个时长界限，资格使用原基础计价的单位和计费数量，使用量行不能冒充时间单位。封顶按各行实际可减免金额分摊，固定租价高于行原价时不抬价。DTO、发布校验及OpenAPI共用这些语义。新页面提供完整规则草稿与发布历史，空间策略仍须显式切换。

客户端提供营销草稿/发布/历史、原操作收据，以及`marketingPricingPolicy`、`changeMarketingPricingPolicy`和`marketingPricingPolicyOperation`。策略切换需当前发布权、原修订、稳定操作号及原因；未知应答只核原收据。服务端新报价已按空间策略执行基础价→单规则营销→优惠券，原未切换空间继续旧模式，实际宿主验证单独核定。配置表及策略表必须按[数据说明](../../prisma/README.md#迁移与历史)就绪。

[营销页面](RentalMarketingPage.tsx)复用CorePage、公共表格/筛选/详情、UIArc抽屉及原Form驱动；列表、草稿、发布/暂停/结束与历史分开。读取接受营销读取/编辑/发布、原营销或价格管理权限，编辑沿原营销编辑权，发布和策略切换另需`marketing/publish`；服务端仍是唯一授权。旧`/discounts/legacy`保留原`price/manage`页面，默认关闭演示数据。

版本详情沿原条件展示履约方式和受信来源，复用编辑页的语言映射，不按当前客户资料补资格。操作记录按营业时区展示原时点；时区未取得时保留原带偏移时间，缺少有效原时点或关联发布版本时明确提示，不用浏览器时区或当前版本补历史。

[金额试算](MarketingQuotePreview.tsx)在方案详情中消费`POST /api/rental/v1/marketing-plans/preview`，输入商品、完整租期、原受权客户/企业员工身份、履约地点及可选优惠券，展示原候选条件、计算基数、公式与金额。服务端共用正式报价计算，但不保存报价、预留资源、初始化配置、维护容量或执行能力准入Hook；返回`rental_marketing_quote_preview`及`admission=not_checked`，没有可用于下单的报价ID。当前营销读取权与原报价权须同时满足，客户和地点继续经过原Guard。正式报价仍复核库存、容量、能力和配置。

[活动日历](MarketingCalendarPage.tsx)使用现有公共DatePicker、Table、筛选及详情组件，按营业日期范围和时间分组浏览真实规则区间；不依赖新的日历库或公共组件。`GET /api/rental/v1/marketing-plans/schedule`接受`from/to`营业日期、可选`status/dayType/windowKind`，最多93天/10,000条，按原营业时区处理跨日和夏令时。服务端投影发布状态、原版本、用租开始范围和当日日类型条件，页面不推算整段租期是否命中。活动有效期、下单窗、完整用租窗分视图展示；公共/规则时间条件取交集，跨午夜日内区间及夏令时按原营业时区切分。下单/活动视图不把当日日类型解释为用租资格。已发布正文与未发布草稿分开标识。区间跳回原方案详情，时间修改仍走原编辑与发布。

首次打开先通过原日程读口取得营业时区，再选择该时区的当前月份，初始观察不作为活动列表展示；跨月时不沿浏览器月份。读取失败保留原错误及重试，时区取得后用户选择的日期范围不会被刷新或筛选覆盖。

[原操作恢复](marketing-operation.ts)要求宿主提供已验证的`operationScope={tenantId,workspaceId,actorUserId}`。标准Rental宿主已接；其他宿主缺少该身份、持久存储或Web Locks时禁止配置写入。浏览器只保存原操作号、动作、对象及预期修订，不保存草稿正文或凭据。成功原收据清除引用；应答未知保留引用并禁止换键，用户可在当前读取权限下核对。服务端仅对原账已提交的业务拒绝标记`rental_marketing_write_rejected`及原操作号，页面保留输入并解除该次意图；普通409、提交失败和回放拒绝均不作此判断。

明确业务拒绝先回滚本命令保存点，再把`rejected`结论提交到原Rental幂等账。确认提交后才返回上述拒绝标记；应答丢失可按原键读回`committed/rejected/unknown`，当前本人、空间及读取权限仍须成立。普通409或查无收据不证明可以重做。

“从旧方案建立草稿”调用`POST /rental/v1/marketing-plans/import-legacy`，提交原方案标识/版本、操作号和原因。编辑权与原旧方案读取权同时需要；原配置锁内复核来源，并形成稳定的一份新方案及一条规则，保存完整旧版本来源。只接受原租金、不跨方案叠加且允许优惠券的配置；保留旧定价分组优先语义、金额、门槛与封顶，其他旧配置明确拒绝自动等价转换。原方案和历史不改，草稿需独立发布、空间需显式切换；重复来源明确拒绝新建，并提示沿既有方案继续编辑，原键恢复继续沿`save_draft`原收据。

方案和规则可共同限制领取/归还地点、原履约方式、原认证分面、提前预订小时及三类独立时间窗；原`effectiveFrom/effectiveTo`仍只约束起租时点。完整用租窗要求租期首尾均在范围内；下单与活动窗使用服务端本次报价时点，日内时段起含止不含，结束较早表示跨午夜。地点引用在原配置锁内核当前空间、启用状态与当前地点范围；未配置的条件不改变旧快照。网站/小程序尚无独立受信来源，只提供operator/staff/client，不能传入自报渠道取得优惠。

编辑/试算日期按营业时区读写，保留原毫秒；本地不存在或歧义时点明确拒绝，沿公共DatePicker的确认兼容分支。新报价将原时间、地点、来源冻结到`pricingContext.marketing.qualification`；原全租期动作保留当时活动/下单依据并复核本次用租期，换货继续原冻结依据。带条件却缺原快照时拒绝复算，不读当前配置补历史。DTO/OpenAPI及活动读模型共用版本，不新增SQL迁移。

## 宿主接入

宿主通过 createRentalCommercialPageContext 供给当前 AdminRuntime、原鉴权图片读取、包含租户与经营空间的 scopeKey 和当前身份读取函数，再将上下文交给 createRentalCommercialAdminContribution。JSON 与图片传输在请求前后复验同一身份，查询传递取消信号。[上下文](<page-context.ts>) · [旧宿主上下文](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/apps/admin/src/features/commercial/legacy-commercial-context.ts>) · [原图片传输](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/apps/admin/src/api/rentalCore.ts>)

统一 Rental 贡献合并商业页面。营销页沿上面的独立权限；增值服务使用由 rental-os:price:manage 投影的 page.services/view，其他页面使用原价格权限。版本详情参数由已匹配的宿主路由供给，正整数与安全整数检查沿原页面。页头主操作、价格版本入口与返回动作使用正式 CorePage 声明。“价格版本”沿原正文辅助操作区使用 tools 插槽，新增调价计划沿原顶部主操作区，返回沿 navigation 插槽，版本导航解析当前注册表。[商业页面](<RentalCommercialPage.tsx>) · [旧路由适配](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/apps/admin/src/features/commercial/legacy-commercial-page.tsx>) · [统一贡献](<../index.tsx>)

| 页面 | 声明路径 | 旧兼容路径 |
| --- | --- | --- |
| 定价分组 | /pricing-groups | /rental/pricing-groups |
| 价格与调价 | /pricing | /rental/pricing |
| 价格版本列表 | /pricing/versions | /rental/pricing/versions |
| 价格版本详情 | /pricing/versions/:sequence | /rental/pricing/versions/:sequence |
| 营销方案 | /discounts | /rental/discounts |
| 活动日历 | /discounts/calendar | — |
| 营销方案详情 | /discounts/plans/:planId | 无旧路径 |
| 旧优惠方案 | /discounts/legacy | 无旧路径 |
| 优惠券 | /coupons | /rental/coupons |
| 增值服务 | /services | /rental/services |

原英文词条由 rentalCommercialMessages 提供，宿主合并到公共 AdminUiProvider.messages。商业字段、枚举与品类导航术语继续通过同一语言 Context 呈现。[商业词典](<messages.ts>) · [公共语言 Provider](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/packages/platform-admin/src/AdminUiProvider.tsx>)

## 编辑与历史依据

九个保存型表单复用现有编辑驱动，保存按钮与回车共用打开代次的校验和真实请求 Promise。保存期间保留原编辑对象，关闭后再打开的默认值成为新的表单基线。[编辑驱动](<../orders/useOrderEditor.ts>)

保存期间的 Modal 通过 mask.closable 控制遮罩关闭。优惠编辑沿公共 Drawer 的 maskClosable 契约保护遮罩交互，关闭回调再复验提交代次。[弹窗适配](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/packages/platform-admin/src/components/ui/Modal.tsx>) · [抽屉适配](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/packages/platform-admin/src/components/ui/Drawer.tsx>)

定价组新增时沿原 initialRates 转换，时间费率和用量费率分别保留对应字段。资金费率保存使用原整体版本追加接口。[定价分组](<PricingGroupPage.tsx>) · [初始费率转换](<pricing-group-initial-rate.ts>)

定价分组主列表及原费率继续读取原价格权限释放的业务对象。型号目录按 catalog/view、catalog/manage、order/view 或 order/create 读取，经营术语按 order/view、catalog/view 或 asset/view 读取，两者均由当前已验证宿主核对，请求前后及手动刷新复验权限和页面身份。附属失败或受限独立呈现，旧型号图片树撤下，主记录已有的成员名称与数量保留；标题沿原静态默认，币种、计价单位和历史价格仍来自原业务设置与价格版本。编辑及资金费率保存继续要求原完整型号和必需查询，保存前核对当前查询状态，刷新保留原草稿代次。[定价查询与保存](<PricingGroupPage.tsx>) · [卡片型号状态](<commercialCards.tsx>) · [原服务端权限](<../../src/http-auth.ts>)

调价草稿冻结打开时的版本与费率，提交时只保留操作者改过的价格项。创建草稿后继续核对预览及确认，恢复历史版本使用原原因和追加接口。当前版本列表与详情复用同一查询键及生效时间判据。[商业页面](<RentalCommercialPage.tsx>) · [版本读取](<usePriceVersions.ts>)

券模板、发放和作废沿原订单台账请求。券门槛、预算、领用限制和日期绑定保留原载荷。增值服务条款、适用范围与容量时间窗口由同一商业客户端提交。[优惠券](<CouponPage.tsx>)

优惠券模板列表沿原 price/manage 权限读取。关联商品按原 catalog/view、catalog/manage、order/view 或 order/create 权限查询，由当前宿主、页面身份及经营空间在请求前后复验；缺权限时停止附属请求和旧引用展示。模板已有的适用商品数量、全部商品规则、优惠及领用事实保留，指定商品资料受限、失败和等待分别呈现。列表刷新仅读取当前有权资料，保留编辑草稿；创建和编辑仍要求原完整引用，打开和保存时复验当前权限及必需查询成功状态。发放、作废和预算台账继续使用原请求与业务规则。[优惠券查询与保存](<CouponPage.tsx>) · [卡片引用状态](<couponCards.tsx>) · [原服务端权限](<../../src/http-auth.ts>)

增值服务的读取、主按钮、访问驱动和容量操作消费正式 service/manage 权限，与价格角色的页面准入分开；页面准入不能授权服务读取或写入。其他商业页沿访问驱动默认的价格权限。经营资料、商品、业务设置和地点按原 HTTP 权限分别读取，请求前后及手动刷新复验当前身份；服务页沿自身主查询展示服务和原计费单位，附属受限或失败独立提示，未提供金额或币种明确显示，旧无权缓存退出展示。服务编辑继续要求原完整关联事实和币种，容量保存保留原地点、选定服务与容量查询前置，两类保存紧前均复验当前权限和必需查询状态。原载荷、日期转换、草稿代次和台账流程由现有客户端及表单驱动维护。[服务列表与保存](<RentalCommercialPage.tsx>) · [访问驱动](<page-context.ts>) · [页面声明](<pages.ts>) · [正式权限来源](<../../src/permissions.ts>)

已有读取权限但关联查询失败时，保留原“服务配置资料读取失败”和“服务列表仍可查看，重新载入关联资料后再编辑。”及其英文文案；缺权限、未提供完整资料各用对应提示。原服务列表和重试入口继续保留，不把读取失败解释为无数据。

优惠券适用商品数量和容量地点名称在资料齐全时保留原普通文本；只有对应资料受限或缺失时才增加辅助说明，避免正常列表的字体和布局随拆分改变。

原管理后台的商业薄适配将标准权限通过唯一原权限映射交给当前 Auth 检查，服务、价格以及商品、地点等附属权限均沿同一来源。范围变化、跨 Core 和未登记权限继续拒绝，主页面、查询及动作复用同一宿主检查。[原路由薄适配](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/apps/admin/src/features/commercial/legacy-commercial-page.tsx>) · [原权限映射](<../../src/permissions.ts>)

## 卡片与来源

定价组、优惠、服务和优惠券卡片保留原只读预览、关闭后操作与样式。头像缓存键绑定当前范围、型号和图片，渲染首帧复验对象 URL 对应的身份及 Blob，替换和卸载时释放 URL。[商业卡片](<commercialCards.tsx>) · [优惠券卡片](<couponCards.tsx>) · [头像与卡片呈现](<commercialCardParts.tsx>)

演示优惠由 DISCOUNT_PLAN_DEMO 控制，默认关闭；保留的演示材料不参与生产配置。Spotlight 编译预览的插槽、原样式和来源许可随同迁入。[演示页面](<DiscountPlanShowcase.tsx>) · [原演示数据](<discountPlanDemo.ts>) · [来源与许可](<archive/spotlight-grid/SOURCE.md>)

## 公共整合要求

- Rental 包提供 admin/commercial、admin/commercial/client、admin/commercial/context 和 admin/commercial/pages 的 exports 与 typesVersions，后台类型配置包含 commercial。
- 统一 Rental 上下文提供 useCommercialContext，统一贡献合并商业页；营销读取/编辑/发布按动作分开，价格与服务业务动作分别沿 price/manage 和 service/manage 映射。
- 公共 native-ui 提供 avatarGroupClasses，消费原 Avatar group CSS。公共 motion 提供 motionTokens 和 usePrefersReducedMotion，消费原 UIArc 动效参数与偏好。
- 公共 ui 提供卡片事实、原图标与列表宽度，shell 提供 SettingsWorkspace；页面使用正式出口，编译预览与外层适配从公共 motion 读取同一 motionTokens 和 usePrefersReducedMotion，原函数和 CSS 按来源说明维护。
- 宿主合并 rentalCommercialMessages，并将旧菜单、路由和面包屑绑定同一页面声明。

## 验证入口

现有交互用例读取 Core 调价正文，计价用例核初始费率转换和商业英文词条，品类、导航术语与列表呈现用例读取同一通用页面。类型检查同时覆盖 Core 页面和旧消费者。浏览器、真实 HTTP、对象传输与完整标准装配分别验收。[后台类型配置](<../tsconfig.json>) · [列表交互](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/tests/admin-list-interactions.test.cjs>) · [用量计价](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/tests/rental-usage-pricing-admin.test.cjs>) · [品类对齐](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/tests/rental-category-core-alignment.test.cjs>) · [导航术语](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/tests/admin-navigation-terminology.test.cjs>) · [列表呈现](<https://github.com/JinPen-G/Nativark/blob/1999dd8bb0cb84f07a6ef16935853aa895835ba0/tests/rental-order-list-presentation.test.cjs>)

方案可分别保存内部名称、客户展示名称与纯文本说明；留空展示名称沿原名称。文案随发布版本、报价及费用明细冻结，之后修改不改历史。官网和客户小程序直接消费原报价文案，不按当前方案补造。


本期规则的金额限制为单次减免封顶，优惠券继续各自原预算/次数及核销规则；没有新增方案累计预算或每客累计核销账。客群条件采用原可信个人/企业/会员资格，来源条件采用operator/staff/client分面；未提供无正式身份来源的细分会员等级或网站/小程序渠道条件。

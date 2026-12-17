# 《弥澜》开发指南

## 存档 v21 与联机协议 v26

- `SAVE_VERSION = 21`。游戏仍能读取 v1–v20 存档。迁移保留已解放村庄、玩家阵营归属、装备、经验和墨。旧颜料库存、笔刷、蜡笔、画室生产、涂鸦与墨潮抽色计时等状态不再写入新存档。
- `peaceful` 或 `completed` 为真时，村庄由明澜控制。`captureVillage` 使两项都变为假，村庄归入玄墨。`restoreAltar` 将 `completed` 设为真。旧档的归属与已有解放奖励记录保留，建筑材质和周围环境不参与判定。
- `PROTOCOL = 27`。客户端和 Go 服务需一起升级。修改共享规则后用 `go run ./cmd/build-rules` 更新服务端嵌入规则，核对 `internal/multiplayer/server.go` 的握手版本与 `internal/save/import.go` 的导入范围。Go 联机 JSON 导入从 v10 起支持，与游戏读档的版本范围分开。
- 验证时分别覆盖天然和平、尚未解放和已解放的村庄，比较升级前后的归属、装备、经验与墨，重复保存和读取后结果应一致。联机测试在独立测试库里运行 `TestLivePostgres`。

## PvE 阵营目标与反攻

`world/objectives.ts` 按玩家阵营和据点当前归属选择目标。`systems/combat/stronghold-threats.ts` 只统计同一物理场景、据点 40 米内仍存活的对立 NPC，排除玩家、投掷物与避难中的村民；没有敌人时提示继续探索。野外只查询已加载的墨泉，不在 HUD 更新中生成地形。

反攻试验复用袭村墨怪和村民出征。袭村和出征共用每座村庄的冷却：附近 `COUNTERATTACK.threatChunks`（4）个地块内没有未净化的渗墨墨泉时，等 3600 秒；每多一口墨泉冷却缩短，三口及以上为 900 秒（`villageCooldown`）。入场准备 180 秒，全世界出动间隔至少 900 秒，最长 360 秒。队伍人数按村里活着的居民数决定（`partySize`）：0.4 × √人数，取整后限制在 2 到 8 之间；30 人的小村 2 个，200 人约 6 个，大城 8 个。死去、被墨化且还没有人搬来补上的居民不算在内（`livingPopulation`）。袭村人数在 `startCounterattack` 时由世界算定，写进记录的 `size`（旧记录缺省为 3）；墨怪三个一排站在入口，每排第二个是鼬，其余是墨团。村里按每只来袭墨怪各召 3 到 5 人，所以来的墨怪越多，出来迎战的人也越多。出征队伍同样按 `partySize` 招人，凑不齐时至少要有 3 人（或者全额）才出发。村民使用现有人口并留下至少两人，不补员；来袭墨怪必须有可通行路径、无实体碰撞、距离所有玩家至少 60 米，且避开视野，不满足则等待。一支队伍结束不会立刻开启下一波，不另发奖励。`CitySave.counterattack`（JSON `ca`）记录最近一次的触发时间、方向、入口与结束状态，旧档缺省；只消耗过一次试验的旧存档，冷却到期后会再次触发。卸载或读档不重建已触发队伍。墨泉数量由客户端和服务端按种子与共享存档各自计算（`world/wilderness/ink-spread.ts`）。联机仍沿用现有客户端 NPC 模拟，服务端串行裁定出动、保存记录并复核所有玩家位置和朝向；不涉及 PvP 数值。

## 旧存档中的返乡记录（存档 v15，联机协议 v17）

`rescueHomes` 保留旧档中的身份、归属村庄和获救时间。住房位置由村庄布局和身份生成。原有 NPC 沿用感染记录，`returnedAt` 表示恢复日程的起点。读取这些记录是为了还原已有居民。当前击败普通墨怪按战斗规则结算，不能据此推断它原来是某个村民。

## 村庄易主与奖励

明澜玩家先清除原有驻街墨怪的至少一半（向上取整），击败祭坛的墨巨、墨团和墨吐，再站稳并长按 E 三秒修复祭坛。玄墨进攻时，`systems/combat/infection.ts` 检查附近是否还有明澜人员。形成墨域后，`captureVillage` 还要验证涉事居民、事发时间、祭坛位置和归属。仅凭目标提示中的敌人数降至零无法判定易主。

规则在 `world/city/liberation.ts` 和 `world/patch.ts`，表现与交互在 `systems/city/travel-altar.ts`，驻军在 `city-monsters.ts`。`CitySave.altarGuards` 用三位掩码保存祭坛守卫进度（JSON 的 `ag`），旧档默认 0。

`hunt`、`defeat` 和 `defeatAltarGuard` 分别结算野外、驻街和祭坛战斗。玩家击败墨怪时，直接增加 `ENEMIES[type].ink` 和 `XP.monster`。带 `npc` 标记的击败只更新世界记录。玄墨玩家亲自击败村民时更新墨身成长。`death` 按 `combat.deathInkShare` 向下取整生成个人掉落，`recover` 取回同一场景的墨并清空记录。泉心洗礼和岸边净化是两种交互，见[墨泉规则](world-generation.md#111-墨泉)。

按常见需求列出要动的文件。每一步之后跑 `npm run check`。

## 调数值

只改 [src/content/tuning.ts](../src/content/tuning.ts)。比如：

- `city.firstCityChunks` 设置首村规模，新村庄按 `city.settlements` 抽取规模。旧档中标为沿用旧布局的村庄取 `city.chunks`。
- 城市入口多密：`structures.cityGrid`
- `TUNING.influence.innerRadius` 和 `outerRadius` 控制玄墨村庄对周边的影响范围，从村庄边界起算。默认 40 米内影响最强，至 170 米衰减为零。计算见 [influence.ts](../src/world/wilderness/influence.ts) 的 `minglanInfluenceAt()`。
- 跳多高、跑多快：`player.*`

暂停菜单的“导出试玩报告”会下载一份 Markdown，可用于分析战斗和被拒绝的操作。记录按世界保存在当前浏览器里。

## 让试玩报告多记一样东西

记录在 [src/systems/playtest/playtest-system.ts](../src/systems/playtest/playtest-system.ts)：在构造函数里 `on('事件名', …)` 往日志里写。数据结构和报告格式在 [src/world/playtest.ts](../src/world/playtest.ts)（纯函数，有测试）：加字段时同时加到 `newLog` 的默认值里，旧日志读入时会自动补上；结构大改就升 `PLAYTEST_VERSION`，旧日志会重新开始。

## 添加调色板条目

在 [src/content/palette.ts](../src/content/palette.ts) 的 `PALETTE` 末尾追加一项。几何里存的是下标，已有项应保持原顺序。`solid: true` 表现为有少许反光的湿墨。

## 换一张手绘贴图

源图放在 `art/textures/`（PNG，不发布）。改完跑 `python3 tools/bake_textures.py`（需要 Pillow 和 numpy），它把表面贴图归一到中灰、统一强度，连同积云图集写到 `public/textures/`；游戏只读烘焙后的文件。表面贴图必须是四方连续的灰度图，不带颜色和光影：颜色由调色板给。加一种新的表面：烘焙脚本的 `SURFACES`、[painted-textures.ts](../src/engine/render/painted-textures.ts) 的 `SURFACE_LAYERS`，再在 [paint-shader.ts](../src/engine/render/paint-shader.ts) 里"The painted tiles"那一段决定哪种表面用它、怎么铺。

## 加一个群系

1. [src/content/biomes.ts](../src/content/biomes.ts)：`BIOMES` 加一项（地面色、崖面色、树密度…）
2. 同文件 `RULES`：在兜底规则（草原）**之前**加一条 `{ biome, when }`。`when` 拿到的是 `relief / moisture / water / wildness`
3. 如果新群系要新的地形起伏，在 [src/world/wilderness/generator.ts](../src/world/wilderness/generator.ts) 的 `rawHeightAt` 里加一项。改了这里，所有已有世界的地形都会变（种子相同，函数变了）

野外花田、浆果丛、矿脉和芦苇丛是景物，靠近时无采集操作，也没有物品掉落。[scenery.ts](../src/content/scenery.ts) 的 `SCENERY_TYPES` 定义分布和外观。[WildScenery](../src/systems/wilderness/wild-scenery.ts) 按 `TUNING.world.sceneryView` 控制可见距离，默认 140 米。几何入口是 [buildScenery](../src/systems/wilderness/build-scenery.ts)，对应的生成器分别为 `scenery-flowers.ts`、`scenery-berries.ts`、`scenery-ore.ts` 和 `scenery-reeds.ts`。

## 调整村庄与目标提示

- 调整布局后，核对旧存档的驻军记录与村庄归属。建筑表面列表变化时，[surfaces.ts](../src/world/city/surfaces.ts) 的 `surfaceFingerprint()` 用于识别布局变化，外观按村庄归属重建。
- 解放奖励分别取 `TUNING.city.completeReward.ink`、`XP.cityRestored` 和 `MILESTONES.cityRestored`。同一玩家按村庄 ID 记录里程碑，村庄再次易主不会重发。
- 目标提示的文字和顺序：[src/world/objectives.ts](../src/world/objectives.ts) 的 `objective()`，有测试

## 给"按 E"的东西加第二个动作

`Interactable` 可以带 `alt: { label, activate }`，玩家按 F 触发，提示显示在主提示下面；`label()` 返回 `null` 时隐藏。

## 加一种墨怪 / 调战斗

- 墨怪种类：[src/content/enemies.ts](../src/content/enemies.ts) 的 `ENEMIES` **末尾**追加（生命、速度、体型、发现距离、击败后直接入账的墨、攻击方式）。攻击方式 `melee`（近身咬）或 `spit`（远程吐墨）决定 AI 走哪一支；要新的行为，在 [src/systems/combat/monsters.ts](../src/systems/combat/monsters.ts) 的 `update` 里按 `attack.kind` 加一支
- 玩家生命、回血和倒下时的掉墨比例在 `tuning.ts` 的 `combat` 中调整。
- 墨怪的样子：[src/systems/combat/monster-figure.ts](../src/systems/combat/monster-figure.ts)。每种墨怪是一套关节（髋、躯干、头、上臂、前臂、大腿、小腿），零件只有"圆块"和"肢体"两种。新墨怪加一个 `buildXxx()`，在 `rig()` 里按种类选；动作（走、攻击、受击、跳、融化）都在 `pose()`。同一组的墨怪合成两次绘制。攻击的出手时机：`monsters.ts` 顶部的 `MELEE_LANDS` / `SPIT_LEAVES`
- 墨怪跳跃：`combat.monsterJump`（能跳上的最高台阶，比玩家的跳跃高一点）和 `combat.monsterDrop`（寻路时最多往下跳多高）。撞到台阶时先探测前方有没有能站上去的平台，太高的墙不会跳
- 武器数值在 [src/content/weapons.ts](../src/content/weapons.ts)（见下一节）。攻击都走 `ctx.combat.shoot()` / `strike()` / `blast()`，武器自己不需要知道有哪些墨怪
- 让新的东西能被打：实现 `TargetSource`，用 `ctx.combat.addTargets()` 注册（`MonsterGroup` 就是这样做的）
- 改据点数量或位置只会重置"已打败"标记
- `world/wilderness/wild-monsters.ts` 的 `chunkMinglanInfluence()` 计算区块中心的明澜影响值。`combat.wild` 按这个值分配常规野怪数量。`combat.wildRespawnSeconds` 只控制守泉墨怪的返回时间。普通野怪按 `combat.wildReturn` 回来：所在地块 2 个地块内还有未净化、正在渗墨的墨泉时，等 1200 秒，离最近的墨泉每远 1 米多等 2 秒；附近墨泉全部净化或被明澜压住后不再回来。被救回成人的墨怪永不再来。返回的墨怪和守泉墨怪一样，只在离所有玩家 60 米以外出现。服务端用同样的规则裁定 `hunt`。
- 寻路：通用 A* 在 [src/world/nav/path.ts](../src/world/nav/path.ts)，城市 / 野外的可走格子在 [src/world/nav/grids.ts](../src/world/nav/grids.ts)。新场景要让墨怪寻路，给它的 `MonsterGroup` 设一个 `nav`

## 加一种武器

[src/content/weapons.ts](../src/content/weapons.ts) 的 `WEAPONS` **末尾**追加：种类（`gun` 枪 / `melee` 近战 / `launcher` 炮）、伤害、射速、弹匣、范围、技能、解锁条件（开局 / 某个里程碑 / 等级 / 恢复几座城）、外观颜色。持枪模型和技能效果在 [src/systems/tools/weapons.ts](../src/systems/tools/weapons.ts) 按 `key` 加分支（`viewModel` 和 `skill`）。

开枪的手感在同一项的 `shot` 里，只管画面，不影响伤害和准度：

- `muzzle`：枪口在持枪模型里的位置，子弹和火光从这里出来；改了 `viewModel` 的枪管长度要跟着改
- `flash`：枪口火光大小（0 不要火光）；`recoil`：每枪后坐的力度（步枪为 1）
- `tracer`：飞出去的弹道，速度（米/秒）、长度、粗细、颜色。命中是瞬间判定的，弹道只是让眼睛跟得上，太慢会出现"数字先跳、子弹后到"
- 画法在 [src/systems/tools/shot-fx.ts](../src/systems/tools/shot-fx.ts)：弹道离枪口 0.35 米才开始画（不会和枪管粘在一起），远处自动加粗保持约 2 像素；打到墙时发 `shot:impact`，特效和声音在各自系统里响应

## 调成长

[src/content/progression.ts](../src/content/progression.ts)：每种行为给多少经验、每级要多少经验、每级自带的成长、每个属性点加多少、哪些里程碑给属性点。

## 调遗迹、标记、纸飞机

- 遗迹：`tuning.ts` 的 `structures.ruin*`，模板在 `content/templates.ts` 的 `RUINS`
- 墨迹标记：`tuning.ts` 的 `marks`；纸飞机：`player.glideFall` / `glideSpeed`

## 给某件事加声音或特效

声音和特效只听事件，不被任何玩法代码调用：

1. 在发生的地方发一个事件（事件名和载荷加在 [src/game/events.ts](../src/game/events.ts) 的 `GameEvents`，用 `ctx.events.emit`）
2. 声音：在 [src/systems/audio/audio-system.ts](../src/systems/audio/audio-system.ts) 的构造函数里 `on('事件名', …)`，用 `synth.tone` / `synth.noise` 拼一个音色（`pos` 传位置就有远近和左右）
3. 特效：在 [src/systems/effects/effects.ts](../src/systems/effects/effects.ts) 里 `on('事件名', …)`，用 `this.burst(位置, { 数量, 颜色, 速度, … })`
4. 音乐的调性、速度、密度在 [src/systems/audio/music.ts](../src/systems/audio/music.ts) 顶部
5. 屏幕上的数字、血条、来向箭头：[src/shell/combat-overlay.ts](../src/shell/combat-overlay.ts)。它听 `monster:hit` / `monster:died` / `player:hurt`；新的伤害来源只要照样发这几个事件（带上 `amount`，玩家受伤带上 `from`）就会自动显示。样式在 `style.css` 的 `.combat-overlay`

## 加一种建筑 / 地标模板

[src/content/templates.ts](../src/content/templates.ts) 的 `BUILDINGS` 或 `RUINS` 加一项。模板参数和选择方式见对应的生成器。

要新的**形状**（不只是参数），改构建器：建筑在 [src/systems/city/build-city.ts](../src/systems/city/build-city.ts)，地标在 [src/systems/wilderness/build-landmarks.ts](../src/systems/wilderness/build-landmarks.ts)。

## 扩展工具栏

1. 新建 `src/systems/tools/<名字>.ts`，实现 [`Tool`](../src/systems/tools/tool.ts) 接口：`update(dt)` 每帧在手里时运行，`hud()` 返回 HUD 文字
2. 在 [src/modes/open-world.ts](../src/modes/open-world.ts) 的 `new ToolBelt(ctx, [...])` 里注册。现有栏位包括角色攻击、武器和墨迹标记。滑翔由移动系统处理。
3. 工具通过 `shortcut` 和可选的 `secondShortcut` 指定动作。需要新按键时，在 [src/content/bindings.ts](../src/content/bindings.ts) 中配置绑定。

## 加一个"按 E"的东西（NPC、宝箱）

在创建它的场景里：

```ts
const release = ctx.interactions.add({
  scene: 'wild', // 或 `city:${cityId}`
  pos: new THREE.Vector3(x, y, z),
  radius: 4,
  label: () => 'E 打开',
  activate: () => {
    /* ... */
  },
});
// 场景销毁时调用 release()
```

## 加一种会存档的改变（新补丁）

1. [src/world/patch.ts](../src/world/patch.ts)：`Patch` 联合类型加一种 `kind`，`applyPatch` 里加一个分支，写清楚什么情况拒绝
2. 如果要存新字段：[src/world/state.ts](../src/world/state.ts) 加字段，`serializeWorld` / `deserializeWorld` 都要处理；旧存档读不到这个字段时给默认值
3. 在 `tests/patch.test.ts` 加测试
4. 想让别的系统知道：监听 `ctx.events.on('patch:applied', ...)`

## 加一个系统

1. 新建 `src/systems/<名字>/<名字>.ts`，实现 `System`（`id`、`update?(dt)`、`dispose?()`），构造函数拿 `ctx`
2. 在 [src/modes/open-world.ts](../src/modes/open-world.ts) 的 `systems` 数组里放到合适的位置（顺序就是每帧执行顺序）
3. 要让别的系统调用它：在 [src/game/types.ts](../src/game/types.ts) 的 `GameContext` 加一个接口字段，在模式里赋值。**不要**让别的系统直接 import 它

## 加一个事件

[src/game/events.ts](../src/game/events.ts) 的 `GameEvents` 加一个键和载荷类型。TypeScript 会检查所有 `emit` 和 `on`。

## 加一种场景（住宅室内、副本）

实现 [`GameScene`](../src/game/types.ts)：自己的 `root`、`physics`、`spawn()`、`update()`、`dispose()`。在 [src/systems/scenes/scene-manager.ts](../src/systems/scenes/scene-manager.ts) 加一个 `enterXxx()`，`SceneApi` 里声明它。不在大地图上的副本直接用 `enterInstance(scene)` / `leaveInstance()`：大世界隐藏并暂停，离开时回到原来的位置；例子是 [竞技场](../src/systems/arena/arena-scene.ts)。`SceneRef`（存档里记录玩家在哪）在 [src/world/state.ts](../src/world/state.ts)。

## 不确定的时候

- 想法还没定：先在 `tuning.ts` 里放一个开关或数值，系统读它；试玩后再决定删哪边
- 改动影响存档：改 `SAVE_VERSION`，在这份文档末尾记一笔
- 改动影响生成：同一种子会生成不同的世界，新开一个 `?world=` 测试

## 野外墨怪占领

`src/content/tuning.ts` 的 `occupation` 集中配置开关、数量（默认 3）、连续停留时间（60 秒）、区域半径（24 米）、过渡时间（20 秒）和恢复时间（8 秒）。人数必须持续达标，且至少同一只墨怪在整段时间内留在固定区域；数量不足或所有原驻留者离开都会重新计时。支持换班，但不能靠所有墨怪轮流路过凑时间。

达标后进入区域的野外墨怪也加入清除目标。只有这些墨怪全部被玩家或 NPC 击败才解除野外占领。离开视野、地块卸载和追击出圈不算击杀。该状态与村庄归属独立，城镇边界不建立野外占领区。

已触发区域和清除后的恢复过程进入存档；尚未触发的连续驻留计时在卸载/重进后重新开始。联机沿用现有客户端墨怪模拟：客户端观测驻留，服务端验证区域、真实墨怪身份和存活状态，并同步占领名单与击杀后的恢复时间。服务端不独立模拟怪物行走。

存档 v14（2026-11-29）新增 `wildOccupations`，旧档默认没有野外占领区，原有感染区域不变。联机协议升至 15，客户端和服务端需一起更新。

## 村民遇袭报信

`src/content/tuning.ts` 的 `villageAlarm` 统一配置：初次呼救 90 米、祭坛通知 260 米、随机 1–3 名报信员、报信奔跑速度 4.4 米/秒、支援速度 3.6 米/秒。村民遭到墨怪近战或墨弹攻击时触发，听到的村民前往战斗，报信员实际绕障碍跑到祭坛旁才召集第二批增援。村民较少时按可用人数分配，受袭者留守。

同一村庄同时只处理一场入侵，重复受击不会重复抽签或叠加喊声。入侵范围默认 90 米，敌人死亡、离开或连续 `searchSeconds` 秒无人看见后结束，村民恢复日常活动。两场入侵间首次呼喊冷却 20 秒，但支援始终有效。未分配模型的村民也会移动，到玩家附近才加载模型。村庄卸载时清除临时指令。

村民用哨声报警，祭坛用木击声召集增援。静音只影响玩家听音，村民仍会响应。

## 村民职业战斗

`src/content/npc-jobs.ts` 的 `NPC_JOBS` 统一配置血量、伤害、攻击间隔、射程、移动和辅助效果；`combatJobForModel` 按现有模型决定战斗职业，不改变旧世界的居民身份、模型分配和日常路线。村庄及农庄的 Residents 使用这些职业；旅行者仍沿用原有战斗配置。

| 职业 | 默认能力 |
| --- | --- |
| 盾卫（骑士） | 100 血，剑击 18；有明确攻击者的墨怪攻击减伤 60%，格挡有闪光和音效 |
| 剑士（战士、士兵、海盗） | 80 血，剑击 26，间隔 1.25 秒，显著高于普通村民的 8 |
| 弓手 | 弓箭伤害 18，射程 32 米，间隔 1.8 秒；敌人太近会退开 |
| 医师（医生、牧师） | 10 米内存活 NPC 每秒恢复 4 血；可接近 18 米内可见伤员，不复活死者或感染者 |
| 法师 | 24 米法术弹，伤害 20；命中后 3 米内至多 3 个额外敌人受到一半伤害 |
| 斧手（伐木工、维京人） | 斧击 28；2.6 米内至多 3 个额外敌人受到一半伤害 |
| 游侠（游荡者、忍者、武僧） | 快速近战，伤害 12，间隔 0.8 秒 |
| 厨师 | 8 米内战斗中的友军获得 20% 攻击加成 |
| 工匠 | 锤击 16；8 米内战斗中的友军获得 20% 减伤 |

厨师、工匠的同类加成不叠加，离开后约 1.2 秒失效；护甲与盾牌取更强的减伤值。医师各自治疗，不超出目标血量上限，墙壁隔绝治疗和支援。

箭矢与法术弹有真实飞行时间；墙体和地形会截断它们，移动目标可以躲开，不对友军造成伤害。攻击保留 NPC 击杀归属，不发玩家的个人击杀奖励。盾牌、近战、射箭与施法使用对应模型动作，缺少武器的角色会补上手骨绑定的剑盾、斧、杖或锤。治疗显示绿环和粒子，血条反映实际治疗/减伤后的数值。

报信期间优先赶往祭坛，支援期间按职业作战。投射物由每帧唯一的 `NpcBattles.update` 推进；角色卸载、死亡时停止其未命中的投射物。本功能沿用本地 NPC 模拟，未新增联机的职业行为同步协议。

### 怕死、还手与恢复

`NPC_JOBS` 中 `civilian` 标记的职业（村民、医师、厨师）血量降到一半就逃，其余职业降到四分之一才逃，恢复到六成后停止逃跑；阈值在 `NPC_NERVE`。逃跑时依次选择：比敌人更近的屋子、30 米内的医师、背离敌人的方向。无路可退且敌人在 3 米内会还手。有固定岗位的哨兵（`defends`）不逃。

强敌（`elite`）在敌我人数对比中按 3 人计，人手不足就后撤集结。报警优先征召战斗职业，强敌多召 2 人；负伤退出的人由其他人补位，伤愈后可再次应召，躲进屋里的人不再被征召。没被征召的居民离已报告的敌人 30 米以内时，平民躲进比敌人更近的屋子或走开，战斗职业停下手头的事朝敌人戒备；警报结束后恢复日常。敌人直接攻击到谁，谁就还手，无论是否被征召。

村民在村里的视距由 `villageAlarm.sight` 配置：白天 20 米、雨雪天 14 米、夜里 10 米，正面左右各 45°；战斗职业按自身 `notice` 同比缩放，但不少于平民。

墨泉守卫（`defends`）不逃跑。被泉眼范围外的敌人打中后，10 秒内会追出去还击，最远离泉 32 米（`sallies`），超出就回岗。

墨怪记住近 12 秒内每个攻击者造成的伤害，按 6 秒时间常数衰减。选目标时用“近期伤害点数减距离米数”比较，当前目标另加 3；没受过攻击、也不在警戒范围内的玩家只作兜底目标。被远处攻击时会一直追到攻击者，最远离家 150 米。脱离警戒且 8 秒未受击后，每秒恢复一成血量并走回原处。相关常量在 `npc-combat.ts`、`village-alarm.ts` 和 `monsters.ts` 顶部。

## 野生动物与旅行者作息

`systems/wilderness/wildlife-danger.ts` 每帧汇总惊动动物的来源：地面上或离地不到 `OVERHEAD`（8 米）的玩家、活着的墨怪，以及正在交战的 NPC。鹿群和小动物离最近的来源太近就逃，逃向远离它的方向。墨怪和奔跑的玩家算作“凶”，动物从更远处就会逃。高空飞过的玩家不再惊动它们。只在附近有动物时才做这项统计，不在空地上额外查询地形。

旅行者天黑后（按日历和当季昼长）或遇到让村民回屋的雨雪雷暴时停下休息，路程不前进（`TravellerRoutine.rest`）。离城镇 40 米以内时进城投宿，不再显示；玩家在 50 米内看着时不会当面消失。其余情况在路右侧 2.4 米处扎营，背包里的铺盖摊在地上，天亮后再上路。休息期间不向规划服务请求下一站。休息只影响本机显示的路程；读档或道路重新加载后，旅行者按世界时钟回到原定位置，服务端的路线规划不受影响。

## 死者不复生：新住户与换防

村民战死后，家里的空位（`fallenHuman`）在 `NPC_REPLENISH_SECONDS`（900 秒）后由新住户填上，原来的人不会回来。`replenishNpc` 把记录的 `generation` 加一并标上 `movedIn`。之后再次战死、感染时，这个计数会保留。住户的脸、名字和嗓音取自 `successorSeed(spot.seed, generation)`；这个种子保持职业家族不变，所以村里的岗位和作息不变。新住户可以带 `from`（村子边缘，离家不超过 `NEWCOMER_REACH` 米、同一场景），沿 `returnFrom` 从路上走进村。他们没有墨色褪去的效果。没人看着时，`NEWCOMER_SETTLE_SECONDS`（180 秒）后直接算到家。城内场景没有路可走，新住户直接出现在门口。玩家在 60 米内不补人，这条规则不变。

守泉人是明澜派来守住墨泉（`heldWells`）的人，倒下后不再爬起。`wellGuardFell` 把 `${well}:${guard}` 的倒下时间记进 `garrisonLosses`，尸体 6 秒后消失。`combat.wells.relief`（600 秒）后，由最近的村庄派人补岗：从那一侧 30 米外走到岗位。整队都倒下时，墨泉失守，`heldWells` 删除，守泉墨怪按原有计时回来。服务器按墨泉所在地块检查距离，通过 `Fix.heldWell` 和 `Fix.garrisonLosses` 同步。玩家击杀要带 `byPlayer`，旁观者（未选阵营）不能提交。

## 玩家墨怪攻击反馈

`TUNING.combat.feel.inkAttack` 控制玩家墨怪形态的攻击周期、动作时长、命中相位和命中停顿。默认攻击周期仍为 0.85 秒；墨团/墨巨在出手后 0.325 秒命中，墨鼬在 0.215 秒命中。目标距离、前方判定与视线在命中时重新检查，伤害继续使用当前形态的 `ENEMIES` 数值。

`ink:attack` 区分抬手和挥击，驱动蓄力音、挥空音和墨迹；`ink:impact` 只在本地 NPC 实际掉血后发出，区分命中、减伤格挡和击倒，驱动准星、提示、打击音、粒子和轻微镜头反馈。命中后只让攻击动作停顿 55 毫秒，不暂停世界或改变攻击周期；NPC 伤害数字仍由唯一的 `villager:hit` 事件负责。恢复人形、死亡或进入竞技场会清掉未完成的攻击。

联机协议 v16：抬手通过 `gesture` 广播，远端按墨怪动作时长绘制攻击，并在接触相位生成挥击墨迹。`inkTouch` 仍由服务端验证距离、朝向、身份和冷却；受击端按现有野外血量归属计算护盾/护甲后的实际扣血，再发送 `inkReceipt`。服务端校验真实攻击编号、归属、3 秒有效期与伤害上限，只接受一次，并广播 `inkResult`。攻击者、受击者及附近观察者据此播放命中、护盾格挡和击倒特效；仅攻击者显示命中准星。致命伤害数字不超过剩余血量，复活快照会清除远端击倒姿态。该回执保持原有客户端管理野外血量的规则，不是把野外血量迁移到服务端。客户端与服务器须一起更新至协议 v16。

## 开发者工具

开发模式下浏览器控制台有 `window.inkbloom`：`teleport(x, z)`、`look(yaw, pitch)`、`fly()`、`enterNearestCity()`、`exitCity()`、`step(帧数)`、`info()`、`save()`、`report()`（试玩报告的 Markdown）。不需要鼠标锁定，适合自动检查。

## 旧版存档记录

- 联机协议 27：袭村改为按村冷却，普通野怪会从附近的渗墨墨泉回来；袭村和出征人数随人口变化；战死的村民由新住户补上，守泉人战死后要等换防。存档只新增可选字段，版本号不变；客户端与服务端需一起更新。
- v20（联机协议 25）记录有限反攻，见上文。

- v19（联机协议 22）保存各世界的天然和平村庄概率。新世界从种子随机取 40%～60%，固定首村始终和平。v18 及以前的世界继续按 20% 生成未访问的村庄。

- v18（联机协议 21）保存墨迹的位置、消退计时和重生地点。旧存档从空墨迹集合开始。
- v17（联机协议 20）在个人存档的 `explored` 中保存已到访的球面区域编号。联机服务端按各玩家在世界中的位置记录足迹。v16 星球存档会用该玩家的上次位置和墨迹标记补回已知地点。
- v16（地形 7，联机协议 19）为新世界保存以米为单位的赤道周长 `circumference: 4000000`。地图、地面和联机定位共用球面坐标与海岸生成器。玩家位置仍保存为局部投影的米制坐标和海拔。地形 1 至 6 沿用原来的生成器。改变已经发布的星球形状或周长时，应增加地形版本。

- v13（2026-11-27）在感染居民记录中保存 `defeated`，防止击杀后的墨怪在重载或跨镇界时重生；保留感染身份和已有感染区。旧档缺省为未击败。联机协议升至 13，客户端与服务端需一起更新以同步击杀记录。
- v11（2026-11-25）保存玩家感染位置、已转化的居民和局部感染范围。旧存档载入后所有人默认健康。
- v10（2026-11-24）旅行者改道时保存旧路段的见闻，当前路段按世界时钟还原。旧档从升级时的世界时间开始记事。
- v9（2026-11-24）记录旅行者当前路段的出发时间、起点与目标里程。旧档继续沿原有路线行走，获得新决定后保存。
- v8（2026-11-24）记录村庄首次修复时的世界时钟 `restoredAt`。返乡家庭取自该村周边实际生成的民居。旧档中已修复的村庄从存档记录的世界时钟开始安排返乡。
- v7（2026-11-23）移除村民门牌和心愿交付。读取 v1–v6 时忽略旧的 `rf`、`rd`，保留既得奖励。

- v5（2026-11-18，时间流速）：新增 `calendarOffset` 保存单人环境时间的累计加速量，旧 v1–v4 存档默认取 0。设置提供 1×、10×、60×、240×、720×，只加快昼夜、天气和四季；战斗和资源刷新仍读取原有 `clock`。联机忽略本地倍率和偏移，跟随服务器日期。
- v6（2026-11-19，区域地貌）：独立保存 `terrainVersion`。旧 v1–v5 存档固定使用地形 1；新世界使用地形 2，加载不自动换地形，未知地形版本拒绝加载。主线程、城市 worker 和联机服务器必须传入同一个地形版本。地形 2 保留出生地附近的旧地形，700–1100 米逐渐接入 Simplex/fBm 域扭曲区域、连续山脊、低地河谷和湖盆；村庄在自身网格内寻找较平缓、少淹水的位置，道路沿既有坡度寻路与挖填逻辑适应新地形。当前仍使用统一水位与南北河道走廊，支谷高处为干沟，不是水文侵蚀或完整流域模拟。修改这套生成规则时须新增地形版本，不能重解释已保存的版本。

- v4（2026-11-18，聚落差异）：新聚落按独立种子生成小村（1–2 区）、中村（3 区）或村镇（4–5 区），这里区数指每边；外围分别有 85% 概率为木篱笆、灰泥围墙、砌石墙，其余在另外两种与无围挡间等概率选取。新增 `legacyTowns` 保存旧版已记录村庄编号，保留其原有占地和布局。主线程、城市 worker 和联机服务端共用该列表。
- v3（2026-11-18，正常村庄）：城市新增 `p`（天然正常）。出生点首村固定正常，其他村庄用独立种子以 20% 概率正常；不改变村庄位置或布局。v1/v2 已记录村庄保持原状态，新探索的村庄使用新规则。天然正常不计作玩家修复，不发修复奖励。
- v1（2026-11-02）：初版
- v2（2026-11-02）：每座城的状态附带布局指纹（`surfaceFingerprint`）。v1 存档读入时，表面数量一致就沿用，否则该城重置
- v2 补充（2026-11-02）保存成长、探索、标记、装备、墨、世界时钟、死亡掉落，以及村庄的解放与据点记录。

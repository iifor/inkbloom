# 架构

## 分层

依赖只能向下。下层不知道上层存在。

```text
src/
  main.ts          页面入口：读档 / 建档、启动模式、开始遮罩
  shell/           HUD、样式、开发者工具（window.inkbloom）
  modes/           组合根：一个模式 = 一组系统 + 顺序。open-world.ts 是唯一知道所有系统的文件
  systems/         每帧运行的功能模块：player / scenes / wilderness / city / interaction / tools / save / debug
  game/            契约：types.ts（System、GameScene、GameContext…）、events.ts、loop.ts
  engine/          与玩法无关：render（手绘材质、昼夜光影、几何构建）、physics（盒子 + 平滑地面）、input
  world/           纯数据与纯函数：数学、野外生成、城市生成、表面状态、补丁、存档。无 Three.js，Node 可测
  content/         设计数据：调色板、群系、模板、数值、按键、名字。改设计主要改这里
tests/             world/ 和 physics 的单元测试，村庄归属、墨怪和战斗的无头模拟（support/headless.ts，vitest）
```

| 层      | 可以依赖                  | 不可以                       |
| ------- | ------------------------- | ---------------------------- |
| content | 无（只引用 content 内部） | 任何代码层                   |
| world   | content                   | three、DOM、engine、systems  |
| engine  | content、three            | world 的玩法概念、systems    |
| game    | 以上全部的类型            | 具体系统实现                 |
| systems | 以上全部                  | 其他系统的实现（只通过 ctx） |
| modes   | 全部                      | —                            |

## 核心约定

**1. 世界是种子的函数。** 地形、群系、树、城市入口、城市骨架都由 `(seed, 坐标/ID)` 算出来，任何顺序生成结果都一样。所以只存档玩家造成的改变，不存生成内容。`world/` 里禁止 `Math.random`，用 `Rng` 或 `hashAt`。

**2. 改存档只走补丁。** `world/patch.ts` 的 `applyPatch` 是唯一写 `WorldState` 的地方；系统调 `ctx.apply(patch)`，成功会广播 `patch:applied`。联机时（`server/`）：客户端本地先生效并把补丁发给世界服务器，服务器把发送者自己的那份存档换进来再跑同一个 `applyPatch` 校验（`world/net/slices.ts`），改到共享世界的补丁再广播给其他人，回复和广播里都带着服务器处理后的值（`world/net/fix.ts`），客户端照着纠正；没有房主。

**3. 先判定归属，再更新外观。** `peaceful` 或 `completed` 为真时村庄属明澜，否则属玄墨。`restoreAltar` 和 `captureVillage` 分别处理明澜解放与玄墨占领。[建筑表面](../src/world/city/surfaces.ts)用每个表面一个字节映射当前归属。[野外影响范围](../src/world/wilderness/influence.ts)由村庄位置、范围与归属派生。两者都不能反向修改据点进度。

**3a. 升级要保留解放结果。** 村庄由种子和布局数据生成。调整生成器或模板时，需要测试旧存档中的村庄身份、驻军和解放记录能否正确关联到新布局。版本与迁移说明见 [开发指南](EXTENDING.md)。

**4. 系统之间不 import。** 需要别的系统的能力，通过 `GameContext`（`ctx.player`、`ctx.scenes`、`ctx.interactions`…）或事件（`ctx.events`）。

**5. 数值集中在 `content/tuning.ts`。** 系统里不写魔法数字。

**6. 声音、特效和氛围只是听众。** `AudioSystem`、`EffectsSystem` 和 `AtmosphereSystem`（天空颜色、环境光照）只监听事件，玩法代码从不调用它们；删掉这些系统游戏照样能玩。屏幕上的伤害数字和血条（`shell/combat-overlay.ts`）同理。

**7. 场景可以组合共享的玩法组件。** 村庄场景包含祭坛、居民和驻军。墨怪组（`systems/combat/monsters.ts`）通过 `ctx.combat` 注册为战斗目标。

## 一帧

```text
input.update()
player      读输入 → 移动 → 相机
scenes      当前场景 update：野外流式加载区块、更新周围村庄和墨泉的环境影响
interaction 找最近的可交互物，处理 E
tools       根据当前身份和装备处理技能、攻击及标记
hud         读状态，更新 DOM
save        防抖存档
debug       F3 面板
renderer.render()
```

## 场景

`GameScene` 有自己的 `root`（Three.js 组）和 `physics`。`SceneManager` 负责切换：野外常驻缓存，城市进入时创建、离开时销毁（状态在存档里，不在场景里）。第三种是副本（现在有竞技场）：`enterInstance` 进入时隐藏并暂停大世界，只更新副本，离开时回到原位；副本的坐标不进存档。

## 渲染

`GeometryBuilder` 将静态几何按区块或村庄合批。`aColor` 保存材质的调色板索引，`aSurface` 标识建筑表面。村庄易主时更新表面状态，墙面和屋顶仍保留原有材质细节。

`ink-material.ts` 写入 G-buffer，`renderer.ts` 安排着色、阴影和后处理。`paint-shader.ts` 与 `paint-pass.ts` 处理光照和材质，天空与水面分别由 `sky-paint.ts`、`water-paint.ts` 绘制。`brush-pass.ts` 是画面笔触滤镜。暖色日光、偏冷的阴影、远雾与建筑和草木的笔触形成手绘质感。

一帧三遍：太阳阴影图（玩家前方 140 米见方，按纹素对齐，草不投影）→ G-buffer → 着色 + FXAA。光照随一天的时间变化（`daylight.ts`：太阳位置、日光 / 阴影 / 天空颜色按时刻插值，夜里出星星、街道的窗户亮灯），时刻由 `AtmosphereSystem` 从世界时钟算出，`TUNING.day` 调一天多长。

## 物理

AABB 盒子 + 空间哈希，自动上 0.55 米台阶；野外另有平滑地面（`physics.ground` 高度函数：站立、下坡贴地、坡度上限、射线命中）。碰撞体按组添加删除（每个野外区块一组）。射线按网格 DDA 走，命中的盒子带 `faces` / `decals` 映射到表面编号。

盒子可以带 `yaw` 绕竖轴转：哈希格和粗测用它转后的 AABB，再在盒子自己的坐标系里精测（身体用分离轴、射线用 slab），身体沿斜墙的法线推出、贴墙滑；`yaw` 为 0 的盒子走原来的轴对齐路径，开销不变；转整数个直角的盒子就是它的 AABB，也走这条路。斜放的东西只有这一种做法：野外遗迹的石头、镇上的房子（连同台阶、篱笆）、桥、河边台阶和竞技场的墙都是带 `yaw` 的盒子，一件一个。带表面编号的盒子（房子的墙和屋顶）的面和贴花（门）按盒子转之前的样子记，`surfaceAt` 先把命中点和法线转回盒子自己的坐标系再查，所以表面编号和转不转无关。城市道路仍只做直角转弯。

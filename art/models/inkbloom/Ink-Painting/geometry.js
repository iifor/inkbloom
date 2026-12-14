"use strict";
var InkPage = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
  var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);

  // src/content/ink-pattern.ts
  var ink_pattern_exports = {};
  __export(ink_pattern_exports, {
    INK_ART: () => INK_ART,
    INK_GAP: () => INK_GAP,
    INK_LIFE: () => INK_LIFE,
    INK_MAX: () => INK_MAX,
    INK_RECAST: () => INK_RECAST,
    INK_TARGETS: () => INK_TARGETS,
    INK_WINDUP: () => INK_WINDUP,
    InkPattern: () => InkPattern,
    garden: () => garden,
    inkDistance: () => inkDistance,
    inkMultiplier: () => inkMultiplier,
    inkTiming: () => inkTiming,
    insideInk: () => insideInk,
    isSpirit: () => isSpirit
  });
  var INK_LIFE = 9;
  var INK_WINDUP = 0.55;
  var INK_RECAST = 6;
  var INK_MAX = 3;
  var INK_TARGETS = 5;
  var INK_GAP = 1.5;
  var INK_ART = {
    yongchao: {
      name: "\u767E\u5DDD\u5F52\u6D77",
      mark: "\u6CC9\u773C",
      radius: 1.55,
      reach: 14,
      lore: "\u6CB3\u9053\u51E0\u7ECF\u6539\u6613\uFF0C\u6D8C\u6F6E\u4ECD\u8BB0\u5F97\u6BCF\u6761\u652F\u6D41\u56DE\u5BB6\u7684\u8DEF\u3002",
      place: "\u6BCF\u6B21\u51FA\u624B\u90FD\u4F1A\u5728\u811A\u4E0B\u7559\u4E0B\u6CC9\u773C\uFF0C\u5373\u4F7F\u6CA1\u6709\u547D\u4E2D\u3002",
      cast: "\u6309 G \u8BA9\u6C34\u6D6A\u4F9D\u6B21\u6D41\u8FC7\u6CC9\u773C\uFF0C\u6700\u540E\u56DE\u5230\u4F60\u6309\u952E\u65F6\u7684\u4F4D\u7F6E\u3002",
      tip: "\u8FB9\u9000\u8FB9\u7559\u4E0B\u6CC9\u773C\uFF0C\u628A\u8FFD\u5175\u5F15\u5230\u6C34\u6D6A\u7ECF\u8FC7\u7684\u8DEF\u4E0A\u3002"
    },
    feiling: {
      name: "\u82B1\u5F00\u6EE1\u5EAD",
      mark: "\u82B1\u5370",
      radius: 2,
      reach: 18,
      lore: "\u82B1\u671F\u4E00\u8FC7\uFF0C\u7EEF\u7FCE\u5C31\u628A\u843D\u82B1\u7684\u989C\u8272\u85CF\u8FDB\u5C3E\u7FBD\uFF0C\u7B49\u4E0B\u4E00\u573A\u6625\u96E8\u3002",
      place: "\u51FB\u4E2D\u654C\u4EBA\u6216\u5730\u9762\u4F1A\u7559\u4E0B\u82B1\u5370\uFF0C\u5C04\u5411\u5929\u7A7A\u6216\u5899\u9762\u5219\u4E0D\u4F1A\u3002",
      cast: "\u6309 G \u8BA9\u82B1\u5370\u540C\u65F6\u7EFD\u653E\u3002\u4E09\u679A\u82B1\u5370\u56F4\u51FA\u8DB3\u591F\u5927\u7684\u4E09\u89D2\u5F62\u65F6\uFF0C\u533A\u57DF\u5185\u4E5F\u4F1A\u5F00\u82B1\u3002",
      tip: "\u5148\u5411\u7A7A\u5730\u5E03\u70B9\uFF0C\u518D\u7528\u7B2C\u4E09\u679A\u82B1\u5370\u5408\u56F4\u3002"
    }
  };
  function isSpirit(model) {
    return model === "yongchao" || model === "feiling";
  }
  var inkMultiplier = (marks) => 1 + 0.4 * (Math.min(INK_MAX, Math.max(1, marks)) - 1);
  var inkTiming = `\u6807\u8BB0\u4FDD\u7559 ${INK_LIFE} \u79D2\uFF0C\u6700\u591A ${INK_MAX} \u5904\u3002\u7AD9\u5728\u5730\u9762\u4E0A\u91CA\u653E\uFF0C\u51B7\u5374 ${INK_RECAST} \u79D2\u3002`;
  var inkDistance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  var cross = (a, b, p) => (b[0] - a[0]) * (p[2] - a[2]) - (b[2] - a[2]) * (p[0] - a[0]);
  function garden(marks) {
    return marks.length === INK_MAX && Math.abs(cross(marks[0], marks[1], marks[2])) >= 4;
  }
  function onReach(p, a, b, radius) {
    const x = b[0] - a[0], z = b[2] - a[2], length2 = x * x + z * z;
    const t = length2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[2] - a[2]) * z) / length2)) : 0;
    return Math.abs(p[1] - a[1] - t * (b[1] - a[1])) <= 1.8 && Math.hypot(p[0] - a[0] - x * t, p[2] - a[2] - z * t) <= radius;
  }
  function insideInk(field, p) {
    const { marks, origin, model } = field;
    const { reach, radius } = INK_ART[model];
    if (inkDistance(origin, p) > reach + radius) return false;
    if (model === "yongchao")
      return marks.some((a2, i) => {
        var _a;
        return onReach(p, a2, (_a = marks[i + 1]) != null ? _a : origin, radius);
      });
    if (marks.some((a2) => onReach(p, a2, a2, radius))) return true;
    if (!garden(marks)) return false;
    const a = marks[0], b = marks[1], c = marks[2];
    const area = cross(a, b, c), u = cross(b, c, p) / area, v = cross(c, a, p) / area, w = 1 - u - v;
    return Math.min(u, v, w) >= -1e-6 && Math.abs(p[1] - u * a[1] - v * b[1] - w * c[1]) <= 1.8;
  }
  var InkPattern = class {
    constructor() {
      __publicField(this, "marks", []);
      __publicField(this, "pending");
      __publicField(this, "readyAt", 0);
      __publicField(this, "castAt", -Infinity);
    }
    prune(model, now, origin) {
      for (let i = this.marks.length - 1; i >= 0; i--) {
        const mark = this.marks[i];
        if (mark.until <= now || inkDistance(mark.at, origin) > INK_ART[model].reach)
          this.marks.splice(i, 1);
      }
    }
    place(at, now) {
      for (let i = this.marks.length - 1; i >= 0; i--) {
        const p = this.marks[i].at;
        if (Math.hypot(at[0] - p[0], at[2] - p[2]) < INK_GAP) this.marks.splice(i, 1);
      }
      if (this.marks.length === INK_MAX) this.marks.shift();
      this.marks.push({ at: [...at], until: now + INK_LIFE });
    }
    cast(model, now, origin) {
      this.prune(model, now, origin);
      if (this.pending || this.readyAt > now || !this.marks.length) return;
      const field = { model, marks: this.marks.map((m) => m.at), origin: [...origin] };
      this.marks.length = 0;
      this.pending = { field, due: now + INK_WINDUP };
      this.readyAt = now + INK_RECAST;
      this.castAt = now;
      return field;
    }
    resolve(now) {
      if (!this.pending || now < this.pending.due) return;
      const { field } = this.pending;
      this.pending = void 0;
      return field;
    }
    interrupt() {
      this.pending = void 0;
      this.castAt = -Infinity;
    }
    clear() {
      this.marks.length = 0;
      this.interrupt();
    }
  };
  return __toCommonJS(ink_pattern_exports);
})();

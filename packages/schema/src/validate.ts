// 零依赖运行时校验。设计说明书允许「Zod 或同等」；这里手写是为了让 schema 包
// 不装任何依赖也能在 Node 里直接测试。导入非法文件时返回带路径的错误列表。

import {
  MODULE_TYPES,
  PAGE_MODES,
  TEMPLATE_IDS,
  THEME_IDS,
  type Module,
  type ModuleType,
  type RuyeDocument,
} from "./types.ts";

export interface ValidationIssue {
  path: string;
  message: string;
}

export type ValidationResult =
  | { ok: true; doc: RuyeDocument }
  | { ok: false; issues: ValidationIssue[] };

const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?$/;
export const PRESENT = "至今";

/** 日期允许：空字符串（未填）、YYYY-MM、YYYY-MM-DD、「至今」 */
export function isValidDate(v: string): boolean {
  return v === "" || v === PRESENT || DATE_RE.test(v);
}

/** 把常见写法（2024.09、2024/9、2024年9月、现在）归一成 YYYY-MM 或「至今」。无法识别时原样返回。 */
export function normalizeDate(raw: string): string {
  const s = raw.trim();
  if (s === "") return "";
  if (/^(至今|现在|今|present|now)$/i.test(s)) return PRESENT;
  const m = s.match(/^(\d{4})\s*[-./年]\s*(\d{1,2})\s*(?:月|(?:[-./月]\s*(\d{1,2})\s*日?))?$/);
  if (!m) return s;
  const month = m[2].padStart(2, "0");
  if (Number(month) < 1 || Number(month) > 12) return s;
  if (m[3] !== undefined) return `${m[1]}-${month}-${m[3].padStart(2, "0")}`;
  return `${m[1]}-${month}`;
}

class Ctx {
  issues: ValidationIssue[] = [];
  fail(path: string, message: string): void {
    this.issues.push({ path, message });
  }
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function reqString(ctx: Ctx, o: Record<string, unknown>, key: string, path: string): void {
  if (typeof o[key] !== "string") ctx.fail(`${path}.${key}`, "必须是字符串");
}

function optString(ctx: Ctx, o: Record<string, unknown>, key: string, path: string): void {
  if (o[key] !== undefined && typeof o[key] !== "string") ctx.fail(`${path}.${key}`, "必须是字符串或省略");
}

const SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const SAFE_SCHEME_RE = /^(https?:\/\/|mailto:)/i;

/** 链接只允许 http、https、mailto；不写协议（github.com/xx）也可以，排版时会补 https:// */
export function isSafeUrl(v: string): boolean {
  const s = v.trim();
  return s === "" || SAFE_SCHEME_RE.test(s) || !SCHEME_RE.test(s);
}

function urlField(ctx: Ctx, o: Record<string, unknown>, key: string, path: string): void {
  const v = o[key];
  if (typeof v === "string" && !isSafeUrl(v)) ctx.fail(`${path}.${key}`, "链接只支持 http、https 或 mailto 开头");
}

function reqDate(ctx: Ctx, o: Record<string, unknown>, key: string, path: string, optional: boolean): void {
  const v = o[key];
  if (v === undefined && optional) return;
  if (typeof v !== "string") {
    ctx.fail(`${path}.${key}`, "日期必须是字符串");
    return;
  }
  if (!isValidDate(v)) ctx.fail(`${path}.${key}`, `日期格式应为 YYYY-MM、YYYY-MM-DD 或「至今」，实际是「${v}」`);
}

function stringArray(ctx: Ctx, v: unknown, path: string, optional: boolean): void {
  if (v === undefined && optional) return;
  if (!Array.isArray(v)) {
    ctx.fail(path, "必须是字符串数组");
    return;
  }
  v.forEach((s, i) => {
    if (typeof s !== "string") ctx.fail(`${path}[${i}]`, "必须是字符串");
  });
}

function items(ctx: Ctx, data: Record<string, unknown>, path: string, check: (item: Record<string, unknown>, p: string) => void, key = "items"): void {
  const arr = data[key];
  if (!Array.isArray(arr)) {
    ctx.fail(`${path}.${key}`, "必须是数组");
    return;
  }
  const seen = new Set<string>();
  arr.forEach((item, i) => {
    const p = `${path}.${key}[${i}]`;
    if (!isObj(item)) {
      ctx.fail(p, "必须是对象");
      return;
    }
    if (typeof item.id !== "string" || item.id === "") ctx.fail(`${p}.id`, "必须是非空字符串");
    else if (seen.has(item.id)) ctx.fail(`${p}.id`, `条目 id 重复：${item.id}`);
    else seen.add(item.id);
    check(item, p);
  });
}

function checkExperience(ctx: Ctx, it: Record<string, unknown>, p: string): void {
  reqString(ctx, it, "org", p);
  reqString(ctx, it, "title", p);
  reqDate(ctx, it, "start", p, false);
  reqDate(ctx, it, "end", p, false);
  for (const k of ["department", "project", "summary"]) optString(ctx, it, k, p);
  stringArray(ctx, it.techStack, `${p}.techStack`, true);
  stringArray(ctx, it.bullets, `${p}.bullets`, false);
}

function checkModuleData(ctx: Ctx, type: ModuleType, data: Record<string, unknown>, p: string): void {
  switch (type) {
    case "basic_info": {
      reqString(ctx, data, "name", p);
      for (const k of ["photoDataUrl", "gender", "birthday", "phone", "email", "location", "website", "github", "blog"]) {
        optString(ctx, data, k, p);
      }
      for (const k of ["website", "github", "blog"]) urlField(ctx, data, k, p);
      if (data.birthdayAs !== undefined && data.birthdayAs !== "date" && data.birthdayAs !== "age") ctx.fail(`${p}.birthdayAs`, "只能是 date 或 age");
      if (typeof data.photoDataUrl === "string" && data.photoDataUrl !== "" && !data.photoDataUrl.startsWith("data:image/")) {
        ctx.fail(`${p}.photoDataUrl`, "照片只支持本地 data URL（data:image/...）");
      }
      if (data.customLinks !== undefined) {
        if (!Array.isArray(data.customLinks)) ctx.fail(`${p}.customLinks`, "必须是数组");
        else
          data.customLinks.forEach((l, i) => {
            if (!isObj(l) || typeof l.label !== "string" || typeof l.url !== "string") {
              ctx.fail(`${p}.customLinks[${i}]`, "需要 { label, url } 两个字符串字段");
            } else urlField(ctx, l, "url", `${p}.customLinks[${i}]`);
          });
      }
      return;
    }
    case "job_intention":
      for (const k of ["role", "city", "availability", "salary"]) optString(ctx, data, k, p);
      return;
    case "education":
      items(ctx, data, p, (it, ip) => {
        reqString(ctx, it, "school", ip);
        optString(ctx, it, "degree", ip);
        optString(ctx, it, "major", ip);
        reqDate(ctx, it, "start", ip, false);
        reqDate(ctx, it, "end", ip, false);
        stringArray(ctx, it.highlights, `${ip}.highlights`, false);
      });
      return;
    case "work":
    case "internship":
    case "campus":
      items(ctx, data, p, (it, ip) => checkExperience(ctx, it, ip));
      return;
    case "project":
      items(ctx, data, p, (it, ip) => {
        reqString(ctx, it, "name", ip);
        for (const k of ["role", "url", "summary"]) optString(ctx, it, k, ip);
        urlField(ctx, it, "url", ip);
        reqDate(ctx, it, "start", ip, true);
        reqDate(ctx, it, "end", ip, true);
        stringArray(ctx, it.techStack, `${ip}.techStack`, true);
        stringArray(ctx, it.bullets, `${ip}.bullets`, false);
      });
      return;
    case "skills":
      items(
        ctx,
        data,
        p,
        (it, ip) => {
          reqString(ctx, it, "name", ip);
          stringArray(ctx, it.items, `${ip}.items`, false);
        },
        "categories",
      );
      stringArray(ctx, data.notes, `${p}.notes`, true);
      return;
    case "research":
      items(ctx, data, p, (it, ip) => {
        reqString(ctx, it, "name", ip);
        optString(ctx, it, "org", ip);
        reqDate(ctx, it, "start", ip, true);
        reqDate(ctx, it, "end", ip, true);
        stringArray(ctx, it.bullets, `${ip}.bullets`, false);
      });
      return;
    case "paper":
      items(ctx, data, p, (it, ip) => {
        reqString(ctx, it, "title", ip);
        for (const k of ["venue", "authors", "url"]) optString(ctx, it, k, ip);
        urlField(ctx, it, "url", ip);
        reqDate(ctx, it, "date", ip, true);
      });
      return;
    case "summary":
      if (typeof data.text !== "string") ctx.fail(`${p}.text`, "必须是字符串");
      return;
    case "award":
      items(ctx, data, p, (it, ip) => {
        reqString(ctx, it, "name", ip);
        for (const k of ["issuer", "description"]) optString(ctx, it, k, ip);
        reqDate(ctx, it, "date", ip, true);
      });
      return;
  }
}

export function validateDocument(input: unknown): ValidationResult {
  const ctx = new Ctx();
  if (!isObj(input)) return { ok: false, issues: [{ path: "$", message: "根节点必须是对象" }] };

  if (input.version !== 1) ctx.fail("$.version", "只支持 version: 1");

  if (!isObj(input.meta)) ctx.fail("$.meta", "缺少 meta 对象");
  else {
    reqString(ctx, input.meta, "title", "$.meta");
    if (input.meta.locale !== "zh-CN") ctx.fail("$.meta.locale", "只支持 zh-CN");
    reqString(ctx, input.meta, "updatedAt", "$.meta");
    optString(ctx, input.meta, "alias", "$.meta");
  }

  if (!isObj(input.layout)) ctx.fail("$.layout", "缺少 layout 对象");
  else {
    if (!TEMPLATE_IDS.includes(input.layout.templateId as never)) {
      ctx.fail("$.layout.templateId", `未知模板：${String(input.layout.templateId)}`);
    }
    if (!PAGE_MODES.includes(input.layout.pageMode as never)) {
      ctx.fail("$.layout.pageMode", `未知页面模式：${String(input.layout.pageMode)}`);
    }
    if (input.layout.theme !== undefined && !THEME_IDS.includes(input.layout.theme as never)) {
      ctx.fail("$.layout.theme", `未知主题色：${String(input.layout.theme)}`);
    }
  }

  if (!Array.isArray(input.modules)) ctx.fail("$.modules", "必须是数组");
  else {
    const seenIds = new Set<string>();
    const seenTypes = new Set<string>();
    input.modules.forEach((m, i) => {
      const p = `$.modules[${i}]`;
      if (!isObj(m)) {
        ctx.fail(p, "必须是对象");
        return;
      }
      if (typeof m.id !== "string" || m.id === "") ctx.fail(`${p}.id`, "必须是非空字符串");
      else if (seenIds.has(m.id)) ctx.fail(`${p}.id`, `模块 id 重复：${m.id}`);
      else seenIds.add(m.id);
      if (typeof m.visible !== "boolean") ctx.fail(`${p}.visible`, "必须是布尔值");
      if (!MODULE_TYPES.includes(m.type as ModuleType)) {
        ctx.fail(`${p}.type`, `未知模块类型：${String(m.type)}`);
        return;
      }
      // v1：每种模块最多一个（多个项目放进同一个模块的 items）
      if (seenTypes.has(m.type as string)) ctx.fail(`${p}.type`, `同一文档只能有一个「${String(m.type)}」模块`);
      seenTypes.add(m.type as string);
      if (!isObj(m.data)) {
        ctx.fail(`${p}.data`, "必须是对象");
        return;
      }
      checkModuleData(ctx, m.type as ModuleType, m.data, `${p}.data`);
    });
  }

  if (input.extensions !== undefined && !isObj(input.extensions)) ctx.fail("$.extensions", "必须是对象或省略");

  if (ctx.issues.length > 0) return { ok: false, issues: ctx.issues };
  return { ok: true, doc: input as unknown as RuyeDocument };
}

/**
 * 字段不合法时仍拿回文档，供编辑器修正。
 * 只接受界面会直接读取的形状：文本是字符串（因此「2024年秋」这种非法日期仍可恢复），
 * 列表必须是数组。缺数组、姓名/条目字段是对象等情况返回 null，避免 map / trim 崩溃。
 * 不改写原值。合法文档 issues 为空。
 */
export function recoverDocument(input: unknown): { doc: RuyeDocument; issues: ValidationIssue[] } | null {
  const result = validateDocument(input);
  if (result.ok) return { doc: result.doc, issues: [] };
  if (!isRecoverableDraft(input)) return null;
  // 备注名只是列表里的显示名：类型不对时丢掉它，不连累整份简历
  if (input.meta.alias !== undefined && typeof input.meta.alias !== "string") {
    const { alias: _bad, ...meta } = input.meta;
    const doc = { ...input, meta };
    const again = validateDocument(doc);
    return { doc, issues: again.ok ? [] : again.issues };
  }
  return { doc: input, issues: result.issues };
}

/** 缺省或字符串。null、对象、数组都会在 trim 或输入框里出问题。 */
function isText(v: unknown): boolean {
  return v === undefined || typeof v === "string";
}

/** 缺省、null，或字符串数组。表单用 `?? []` 消化 null；字符串本身会被当成可 map 的列表。 */
function isTextList(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

function isId(v: unknown): boolean {
  return typeof v === "string" && v !== "";
}

function isRecoverableDraft(input: unknown): input is RuyeDocument {
  if (!isObj(input)) return false;
  if (!isObj(input.meta) || typeof input.meta.title !== "string") return false;
  if (!isObj(input.layout)) return false;
  if (!Array.isArray(input.modules)) return false;
  return input.modules.every(isRecoverableModule);
}

function isRecoverableModule(m: unknown): boolean {
  if (!isObj(m) || !isId(m.id) || typeof m.visible !== "boolean") return false;
  if (!MODULE_TYPES.includes(m.type as ModuleType) || !isObj(m.data)) return false;
  const d = m.data;
  switch (m.type) {
    case "basic_info":
      return (
        isText(d.name) &&
        ["photoDataUrl", "gender", "birthday", "phone", "email", "location", "website", "github", "blog"].every((k) => isText(d[k])) &&
        (d.birthdayAs === undefined || d.birthdayAs === "date" || d.birthdayAs === "age") &&
        isLinkList(d.customLinks)
      );
    case "job_intention":
      return ["role", "city", "availability", "salary"].every((k) => isText(d[k]));
    case "education":
      return isItemList(d.items, (it) => isText(it.school) && isText(it.major) && isText(it.degree) && isText(it.start) && isText(it.end) && isTextList(it.highlights));
    case "work":
    case "internship":
    case "campus":
      return isItemList(d.items, (it) => isText(it.org) && isText(it.department) && isText(it.title) && isText(it.project) && isText(it.start) && isText(it.end) && isText(it.summary) && isTextList(it.techStack) && isTextList(it.bullets));
    case "project":
      return isItemList(
        d.items,
        (it) => isText(it.name) && isText(it.role) && isText(it.start) && isText(it.end) && isText(it.url) && isText(it.summary) && isTextList(it.techStack) && isTextList(it.bullets),
      );
    case "skills":
      return (
        Array.isArray(d.categories) &&
        d.categories.every((c) => isObj(c) && isId(c.id) && isText(c.name) && isTextList(c.items)) &&
        isTextList(d.notes)
      );
    case "research":
      return isItemList(d.items, (it) => isText(it.name) && isText(it.org) && isText(it.start) && isText(it.end) && isTextList(it.bullets));
    case "paper":
      return isItemList(d.items, (it) => isText(it.title) && isText(it.venue) && isText(it.date) && isText(it.authors) && isText(it.url));
    case "summary":
      return typeof d.text === "string";
    case "award":
      return isItemList(d.items, (it) => isText(it.name) && isText(it.issuer) && isText(it.date) && isText(it.description));
    default:
      return false;
  }
}

function isItemList(v: unknown, itemOk: (it: Record<string, unknown>) => boolean): boolean {
  return Array.isArray(v) && v.every((it) => isObj(it) && isId(it.id) && itemOk(it));
}

function isLinkList(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  return Array.isArray(v) && v.every((l) => isObj(l) && typeof l.label === "string" && typeof l.url === "string");
}

const nonEmpty = (s: string | undefined): boolean => s !== undefined && s.trim() !== "";

/** 模块是否「内容全空」：全空的模块不渲染，也不参与高度计算 */
export function isModuleEmpty(m: Module): boolean {
  switch (m.type) {
    case "basic_info":
      return !nonEmpty(m.data.name);
    case "job_intention":
      return ![m.data.role, m.data.city, m.data.availability, m.data.salary].some(nonEmpty);
    case "skills":
      return !m.data.categories.some((c) => c.items.some(nonEmpty)) && !(m.data.notes ?? []).some(nonEmpty);
    case "summary":
      return !nonEmpty(m.data.text);
    default:
      return m.data.items.length === 0;
  }
}

/** 实际参与排版的模块：可见且非空，保持原顺序 */
export function renderableModules(doc: RuyeDocument, today = new Date()): Module[] {
  return doc.modules
    .filter((m) => m.visible && !isModuleEmpty(m))
    .map((m) => {
      // 选了「显示年龄」：排版前把出生年月换成「19 岁」，模板不用知道今天是哪天
      if (m.type !== "basic_info" || m.data.birthdayAs !== "age") return m;
      const age = ageFrom(m.data.birthday, today);
      return age === null ? m : { ...m, data: { ...m.data, birthday: `${age} 岁` } };
    });
}

/** 由 YYYY-MM 算周岁；没填或格式不对返回 null */
export function ageFrom(birthday: string | undefined, today = new Date()): number | null {
  const m = /^(\d{4})-(\d{2})/.exec(birthday ?? "");
  if (!m) return null;
  const months = (today.getFullYear() - Number(m[1])) * 12 + (today.getMonth() + 1 - Number(m[2]));
  return months < 0 ? null : Math.floor(months / 12);
}

export function getBasicInfo(doc: RuyeDocument) {
  const m = doc.modules.find((x) => x.type === "basic_info");
  return m && m.type === "basic_info" ? m.data : undefined;
}

/** 导出 PDF 前的检查：姓名必填 */
export function checkExportable(doc: RuyeDocument): { ok: true } | { ok: false; message: string } {
  const info = getBasicInfo(doc);
  if (!info || info.name.trim() === "") return { ok: false, message: "未填写姓名，无法导出 PDF。" };
  return { ok: true };
}

/** 文件名：{姓名}-{求职意向}，非法字符去掉，缺省为「简历」 */
export function exportBaseName(doc: RuyeDocument): string {
  const info = getBasicInfo(doc);
  const intent = doc.modules.find((x) => x.type === "job_intention");
  const role = intent && intent.type === "job_intention" ? intent.data.role ?? "" : "";
  const parts = [info?.name ?? "", role].map((s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim()).filter(Boolean);
  return parts.length > 0 ? parts.join("-") : "简历";
}

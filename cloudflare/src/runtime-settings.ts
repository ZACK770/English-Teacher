import { z } from "zod";
import { normalizePhone } from "./callbacks";
import { SCHOOL_TEACHER_SPEED, type Env } from "./env";

const phoneList = z.array(z.string().trim().regex(/^\+?[\d -]+$/).refine(phone => normalizePhone(phone) !== null)).max(100);
const definitions = {
  SALES_OFFER_MODE: { schema: z.enum(["off", "allowlist", "on"]), fallback: "off" },
  SALES_OFFER_EXTENSION_ID: { schema: z.string().regex(/^[1-9]\d{0,11}$/), fallback: null },
  SALES_OFFER_ALLOWLIST: { schema: phoneList, fallback: [] },
  SALES_OFFER_EXCLUDE_PHONES: { schema: phoneList, fallback: [] },
  SALES_OFFER_PRACTICE_MINUTES: { schema: z.number().int().min(1).max(30), fallback: 4 },
  PHONE_PROMOTIONS: { schema: z.enum(["off", "on"]), fallback: "off" },
  LESSON_COACH_MODE: { schema: z.enum(["shadow", "active"]), fallback: null },
  LESSON_COACH_SEMANTIC_MODE: { schema: z.enum(["off", "shadow", "active"]), fallback: "off" },
  SCHOOL_TEACHER_SPEED: { schema: z.number().min(0.5).max(1.5), fallback: SCHOOL_TEACHER_SPEED },
} as const;

type SettingKey = keyof typeof definitions;
type SettingValue = string | number | readonly string[];
type Overrides = Partial<Record<SettingKey, SettingValue>>;
const keys = Object.keys(definitions) as SettingKey[];
const cache = new WeakMap<D1Database, { expires: number; values: Overrides }>();

export function isRuntimeSetting(key: string): key is SettingKey {
  return Object.hasOwn(definitions, key);
}

export function parseRuntimeValue(key: SettingKey, value: unknown) {
  return definitions[key].schema.safeParse(value);
}

async function readOverrides(db: D1Database) {
  const { results } = await db.prepare("SELECT key, value_json FROM ops_runtime_settings").all<{ key: string; value_json: string }>();
  const values: Overrides = {};
  for (const row of results) {
    if (!isRuntimeSetting(row.key)) continue;
    try {
      const parsed = parseRuntimeValue(row.key, JSON.parse(row.value_json));
      if (parsed.success) values[row.key] = parsed.data;
    } catch { /* Ignore invalid stored overrides. */ }
  }
  return values;
}

export async function runtimeSettings(env: Env) {
  const values = await readOverrides(env.DB);
  return keys.map(key => {
    const override = values[key];
    const configured = env[key];
    let value: SettingValue | null = definitions[key].fallback;
    if (override !== undefined) return { key, value: override, source: "override" };
    if (configured !== undefined) {
      if (key === "SALES_OFFER_ALLOWLIST" || key === "SALES_OFFER_EXCLUDE_PHONES") {
        value = configured.split(",").map(phone => phone.trim()).filter(Boolean);
      } else if (key === "SALES_OFFER_PRACTICE_MINUTES" || key === "SCHOOL_TEACHER_SPEED") {
        const number = Number(configured);
        value = Number.isFinite(number) && number > 0 ? number : value;
      } else {
        value = configured;
      }
      return { key, value, source: "env" };
    }
    return { key, value, source: "default" };
  });
}

export async function writeRuntimeSetting(db: D1Database, key: SettingKey, value?: SettingValue) {
  if (value === undefined) await db.prepare("DELETE FROM ops_runtime_settings WHERE key = ?").bind(key).run();
  else await db.prepare("INSERT INTO ops_runtime_settings (key, value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json")
    .bind(key, JSON.stringify(value)).run();
  cache.delete(db);
}

export async function withRuntimeSettings(env: Env): Promise<Env> {
  const cached = cache.get(env.DB);
  const now = Date.now();
  let overrides: Overrides;
  if (cached && cached.expires > now) overrides = cached.values;
  else {
    try { overrides = await readOverrides(env.DB); }
    catch { return env; }
    cache.set(env.DB, { values: overrides, expires: now + 30_000 });
  }
  if (!Object.keys(overrides).length) return env;
  const effective = { ...env };
  for (const key of keys) {
    const value = overrides[key];
    if (value !== undefined) Object.assign(effective, { [key]: Array.isArray(value) ? value.join(",") : String(value) });
  }
  return effective;
}

/**
 * 余额查询入口：/balance 主动刷新并返回成品快照。
 *
 * 不实现各服务商的取数协议（归 ./balance/providers）。
 * `pet` 缺省 = 全局刷新，所有开了余额的宠物照常显示（第三方与斜杠命令走这条）；
 * 给了就只让该宠物显示，并依次过显示端与占用锁门禁（睡觉由分发器统一挡）。
 * 依赖（PetRouteDeps）显式传入，模块内不读全局、不建状态。
 * @module dsh-pet/src/host/routes/balance
 */
import { readAllConfig } from '../config.ts';
import type { BalanceSuccess, CustomTag } from '../balance/types.ts';
import type { PetRouteDeps, RouteInput } from './types.ts';
import type { RouteResult } from '../http.ts';
import { failResult, invalidJson, methodNotAllowed, okResult, payloadTooLarge } from './result.ts';

const MAX_PUSH_BYTES = 32 * 1024;
const VALID_CUSTOM_TAGS: readonly CustomTag[] = ['div', 'span', 'i', 'b', 'strong', 'em', 'img'];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isBasicCustomNode(raw: unknown, depth = 0): boolean {
  if (!isPlainObject(raw) || depth > 8) return false;
  const tag = raw.tag;
  if (typeof tag !== 'string' || !(VALID_CUSTOM_TAGS as readonly string[]).includes(tag)) return false;
  if (raw.text !== undefined && typeof raw.text !== 'string') return false;
  if (raw.src !== undefined && typeof raw.src !== 'string') return false;
  if (raw.style !== undefined && !isPlainObject(raw.style)) return false;
  if (raw.children !== undefined) {
    if (!Array.isArray(raw.children) || raw.children.length > 32) return false;
    return raw.children.every((child) => isBasicCustomNode(child, depth + 1));
  }
  return true;
}

/** 校验外部推送的余额/配额快照，拒绝畸形输入；合法时返回收窄后的 BalanceSuccess。 */
function validatePushedBalance(raw: unknown): BalanceSuccess | null {
  if (!isPlainObject(raw) || raw.ok !== true) return null;
  const provider = typeof raw.provider === 'string' ? raw.provider.trim() : '';
  if (provider.length === 0 || provider.length > 64) return null;
  const shape = raw.shape;
  const data = raw.data;
  if (!isPlainObject(data)) return null;

  if (shape === 'windows') {
    if (typeof data.monthly !== 'number' || !Number.isFinite(data.monthly)) return null;
    return { ok: true, provider, shape: 'windows', data: data as unknown as BalanceSuccess['data'] } as BalanceSuccess;
  }
  if (shape === 'money') {
    if (!Array.isArray(data.wallets) || data.wallets.length === 0) return null;
    return { ok: true, provider, shape: 'money', data: data as unknown as BalanceSuccess['data'] } as BalanceSuccess;
  }
  if (shape === 'points') {
    if (typeof data.unit !== 'string' || data.unit.length === 0) return null;
    if (typeof data.total !== 'string' || data.total.length === 0) return null;
    return { ok: true, provider, shape: 'points', data: data as unknown as BalanceSuccess['data'] } as BalanceSuccess;
  }
  if (shape === 'custom') {
    if (data.views !== undefined) {
      if (!Array.isArray(data.views) || data.views.length < 1 || data.views.length > 4) return null;
      if (!(data.views as unknown[]).every((page) => isBasicCustomNode(page))) return null;
    } else if (!isBasicCustomNode(data.rows)) {
      return null;
    } else if (data.detailRows !== undefined && !isBasicCustomNode(data.detailRows)) {
      return null;
    }
    if (data.percent !== undefined && (typeof data.percent !== 'number' || !Number.isFinite(data.percent))) {
      return null;
    }
    return { ok: true, provider, shape: 'custom', data: data as unknown as BalanceSuccess['data'] } as BalanceSuccess;
  }
  return null;
}

/** 余额领域：未命中返回 undefined，命中返回应答。 */
export async function handleBalanceRoutes(deps: PetRouteDeps, input: RouteInput): Promise<RouteResult | undefined> {
  const { configPaths, lockBlocked, pushBalance, refreshBalance, requirePet, surfaceBlocked } = deps;
  const { body, method, rest, url } = input;

  // 外部推送余额/配额：POST /balance/push 写入缓存并在不支持原生余额时作为重放源。
  if (rest === 'balance/push') {
    if (method !== 'POST') return methodNotAllowed();
    if (Buffer.byteLength(body ?? '', 'utf8') > MAX_PUSH_BYTES) return payloadTooLarge('body too large');
    let parsed: unknown;
    try {
      parsed = JSON.parse(body ?? '');
    } catch {
      return invalidJson();
    }
    const validated = validatePushedBalance(parsed);
    if (!validated) return failResult('bad-request', 'invalid balance snapshot');

    const requested = String(url.searchParams.get('pet') ?? '').trim();
    const manual = url.searchParams.get('manual') === '1';
    if (requested !== '') {
      const cfg = readAllConfig(configPaths);
      const who = requirePet(url.searchParams, () => cfg, { surface: true });
      if (!who.ok) return who.res;
      const noSurface = surfaceBlocked(cfg, who.petId, url.searchParams);
      if (noSurface) return noSurface;
      const blocked = lockBlocked(who.petId, url.searchParams);
      if (blocked) return blocked;
      pushBalance?.(validated, { manual, petId: who.petId });
      return okResult({ ok: true });
    }
    pushBalance?.(validated, { manual });
    return okResult({ ok: true });
  }

  // 余额：POST /balance 立即刷新一次并写入 S，返回 {ok}——不返回余额数据，数据只有 /state 一个出口。
  // 前端已不再各自定时查余额，也没有计数轮询中转端点。
  if (rest !== 'balance') return undefined;
  if (method !== 'POST') return methodNotAllowed();

  const requested = String(url.searchParams.get('pet') ?? '').trim();
  if (requested === '') {
    // 不带 pet：老调用方与 /balance 命令的路，不写归属 → 所有开了余额的宠物都照常显示
    await refreshBalance(true);
    return okResult({ ok: true });
  }
  try {
    const cfg = readAllConfig(configPaths);
    const who = requirePet(url.searchParams, () => cfg, { surface: true });
    if (!who.ok) return who.res;
    // 与 /broadcast、/environment 同一套门禁顺序：先看能不能显示，再看有没有被占用
    const noSurface = surfaceBlocked(cfg, who.petId, url.searchParams);
    if (noSurface) return noSurface;
    const blocked = lockBlocked(who.petId, url.searchParams);
    if (blocked) return blocked;
    await refreshBalance(true, who.petId);
    return okResult({ ok: true });
  } catch (e) {
    // 配置读取失败等（安装损坏）→ 显式失败，不静默（与其它动作端点同一口径）
    return failResult('generate-error', e instanceof Error ? e.message : String(e));
  }
}

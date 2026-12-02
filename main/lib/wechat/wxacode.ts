import { getMiniprogramConfig, MiniprogramApp } from "@/lib/wechat/miniprogram-apps";

/**
 * Per-app WeChat server credentials and unlimited miniprogram codes
 * (`wxa/getwxacodeunlimit`). Uses `stable_token`, so it never invalidates an
 * access_token another service is using.
 */
export const WXA_CODE_ENVIRONMENTS = ["release", "trial", "develop"] as const;
export type WxaCodeEnvironment = (typeof WXA_CODE_ENVIRONMENTS)[number];

export class WxaCodeError extends Error {
  constructor(
    message: string,
    /** WeChat errcode, or "NOT_CONFIGURED" / "TOKEN_FAILED" / "HTTP_<status>". */
    readonly code: number | string,
  ) {
    super(message);
    this.name = "WxaCodeError";
  }
}

export function miniprogramCredentials(app: MiniprogramApp) {
  const { appId, appSecret } = getMiniprogramConfig(app);
  if (!appId || !appSecret) throw new WxaCodeError(`小程序 ${app} 尚未配置凭证`, "NOT_CONFIGURED");
  return { appId, secret: appSecret };
}

const tokens = new Map<MiniprogramApp, { appId: string; secret: string; token: string; expires: number }>();

export async function stableAccessToken(app: MiniprogramApp, forceRefresh = false) {
  const { appId, secret } = miniprogramCredentials(app);
  const cached = tokens.get(app);
  if (!forceRefresh && cached?.appId === appId && cached.secret === secret && cached.expires > Date.now()) return cached.token;
  const response = await fetch("https://api.weixin.qq.com/cgi-bin/stable_token", {
    method: "POST", cache: "no-store", signal: AbortSignal.timeout(10000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ grant_type: "client_credential", appid: appId, secret, force_refresh: forceRefresh }),
  });
  const data = await response.json();
  if (!response.ok || !data.access_token) {
    throw new WxaCodeError(`获取微信接口凭证失败（${data.errcode ?? response.status}），请检查小程序配置及服务器 IP 白名单`, data.errcode ?? "TOKEN_FAILED");
  }
  tokens.set(app, { appId, secret, token: data.access_token, expires: Date.now() + (Number(data.expires_in || 7200) - 120) * 1000 });
  return data.access_token as string;
}

export type UnlimitedCodeRequest = {
  /** At most 32 visible characters. */
  scene: string;
  /** Page path without leading slash or query; must be published when env is release. */
  page: string;
  env: WxaCodeEnvironment;
  width?: number;
};

/** Generates an unlimited miniprogram code; retries once with a fresh token when WeChat rejects it. */
export async function generateUnlimitedCode(
  app: MiniprogramApp,
  { scene, page, env, width = 430 }: UnlimitedCodeRequest,
  retry = true,
): Promise<{ bytes: Buffer; contentType: string }> {
  const token = await stableAccessToken(app, !retry);
  const response = await fetch(`https://api.weixin.qq.com/wxa/getwxacodeunlimit?access_token=${encodeURIComponent(token)}`, {
    method: "POST", cache: "no-store", signal: AbortSignal.timeout(10000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scene, page, env_version: env, check_path: env === "release", width }),
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  const contentType = response.headers.get("content-type")?.split(";")[0];
  if (response.ok && (contentType === "image/png" || contentType === "image/jpeg")) return { bytes, contentType };
  let code: number | undefined;
  try { code = JSON.parse(bytes.toString()).errcode; } catch { /* upstream non-JSON failure */ }
  if (retry && (code === 40001 || code === 40014 || code === 42001)) return generateUnlimitedCode(app, { scene, page, env, width }, false);
  if (code === 41030) throw new WxaCodeError("扫码页面尚未发布，请先发布小程序，或选择已上传的体验版联调", code);
  throw new WxaCodeError(`生成小程序码失败（${code ?? response.status}），请稍后重试`, code ?? `HTTP_${response.status}`);
}

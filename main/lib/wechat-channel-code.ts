import { MiniprogramApp } from "@/lib/wechat/miniprogram-apps";
import { generateUnlimitedCode, miniprogramCredentials, WXA_CODE_ENVIRONMENTS, type WxaCodeEnvironment } from "@/lib/wechat/wxacode";

export const CHANNEL_SCAN_PAGE = "pages/channel-view/channel-view";
export const CHANNEL_CODE_ENVIRONMENTS = WXA_CODE_ENVIRONMENTS;
export type ChannelCodeEnvironment = WxaCodeEnvironment;

export function channelWechatConfig() {
  try {
    return miniprogramCredentials(MiniprogramApp.CorpusCollectionApp);
  } catch {
    throw new Error("视频号扫码功能尚未配置小程序凭证");
  }
}

export async function generateChannelCode(scene: string, environment: ChannelCodeEnvironment): Promise<{ bytes: Buffer; contentType: string }> {
  channelWechatConfig();
  return generateUnlimitedCode(MiniprogramApp.CorpusCollectionApp, { scene, page: CHANNEL_SCAN_PAGE, env: environment });
}

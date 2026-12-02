/**
 * WeChat miniprogram sub-apps and their credentials. Shared by miniprogram login
 * and server-side WeChat API calls (e.g. miniprogram codes), so each sub-app's
 * appid/secret is configured in one place.
 */
export enum MiniprogramApp {
  ReviewApp = "review-app",
  SearchApp = "search-app",
  YueCubeGame = "yue-cube-game",
  CorpusCollectionApp = "corpus-collection-app",
}

/** Environment variables holding each sub-app's appid/secret; read at call time. */
export const MINIPROGRAM_CONFIGS: Record<
  MiniprogramApp,
  { appIdEnv: string; appSecretEnv: string }
> = {
  [MiniprogramApp.SearchApp]: {
    appIdEnv: "WECHAT_MINIPROGRAM_SEARCH_APPID",
    appSecretEnv: "WECHAT_MINIPROGRAM_SEARCH_SECRET",
  },
  [MiniprogramApp.ReviewApp]: {
    appIdEnv: "WECHAT_MINIPROGRAM_APPID",
    appSecretEnv: "WECHAT_MINIPROGRAM_SECRET",
  },
  [MiniprogramApp.YueCubeGame]: {
    appIdEnv: "WECHAT_MINIPROGRAM_YUE_CUBE_GAME_APPID",
    appSecretEnv: "WECHAT_MINIPROGRAM_YUE_CUBE_GAME_SECRET",
  },
  [MiniprogramApp.CorpusCollectionApp]: {
    appIdEnv: "WECHAT_MINIPROGRAM_CORPUS_COLLECTION_APPID",
    appSecretEnv: "WECHAT_MINIPROGRAM_CORPUS_COLLECTION_SECRET",
  },
};

export function isMiniprogramApp(value: unknown): value is MiniprogramApp {
  return (
    typeof value === "string" &&
    Object.values(MiniprogramApp).includes(value as MiniprogramApp)
  );
}

export function getMiniprogramConfig(miniprogramApp: MiniprogramApp): {
  appId: string | undefined;
  appSecret: string | undefined;
} {
  const { appIdEnv, appSecretEnv } = MINIPROGRAM_CONFIGS[miniprogramApp];
  return { appId: process.env[appIdEnv], appSecret: process.env[appSecretEnv] };
}

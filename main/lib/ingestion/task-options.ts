/** 入库任务的语料集配置；表单页也会引用，不能依赖 node 模块 */

/** 与 ingestion_leads.target_ingestion_type 同值；任务上只有这两种 */
export const INGESTION_TYPES = ["supplement_existing", "new_dataset"] as const;
export type IngestionType = (typeof INGESTION_TYPES)[number];

/** 新建语料集的类型，对应 cantonese_categories.content_attribute */
export const CONTENT_ATTRIBUTES = ["oral", "cultural_knowledge"] as const;
export type ContentAttribute = (typeof CONTENT_ATTRIBUTES)[number];

/** 取自 CONTRIBUTION_MODALITIES；文字必选 */
export const TASK_MODALITIES = ["text", "audio", "video", "image"] as const;
export type TaskModality = (typeof TASK_MODALITIES)[number];

/** 按固定顺序去重，并补上必选的文字 */
export function normalizeModalities(values: readonly string[]): TaskModality[] {
  return TASK_MODALITIES.filter((m) => m === "text" || values.includes(m));
}

/**
 * 已有语料集公开资料的即时预填（overview 尚未返回或语料集尚无记录时）。
 * 公开资料里的 image_video 无法区分纯图片与纯视频，不能据此猜测勾选视频或图片。
 */
export function modalitiesFromProfile(profileModalities: readonly string[]): TaskModality[] {
  return normalizeModalities(profileModalities);
}

/**
 * 已有语料集真实媒体组成（overview）返回后的预填：
 * 有历史记录时以真实 media_types 为准；空语料集回退到公开资料里的明确模态。
 */
export function modalitiesFromOverview(
  overview: { count: number; mediaTypes: readonly string[] },
  profileModalities: readonly string[] = [],
): TaskModality[] {
  return overview.count > 0
    ? normalizeModalities(overview.mediaTypes)
    : modalitiesFromProfile(profileModalities);
}

/** 关联媒体上传到 input/media/ 下，与文本主文件分开 */
export const MEDIA_DIR = "media";
export const isMediaPath = (path: string) => path.startsWith(`input/${MEDIA_DIR}/`);

/** 草稿：还没开始对话的待开始任务，可以继续修改配置 */
export const isDraft = (taskStatus: string, hasRun: boolean) => taskStatus === "PENDING" && !hasRun;

/** 默认任务标题：语料集名 · 上海日期 */
export function defaultTaskTitle(datasetName: string, now = new Date()) {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(now);
  return `${datasetName.trim()} · ${day}`;
}

/** 上海当天零点；上海不用夏令时，固定 +08:00 */
export function shanghaiDayStart(now = new Date()) {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(now);
  return new Date(`${day}T00:00:00+08:00`);
}

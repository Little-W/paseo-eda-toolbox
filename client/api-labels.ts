import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";
import { useCallback } from "react";

const translations = {
  title: ["OpenAI-compatible API sources", "OpenAI 兼容 API 来源"],
  description: ["Manage model sources on this host.", "管理此主机上的模型来源。"],
  active: ["Active source", "当前使用的来源"],
  currentModel: ["Active model", "当前使用的模型"],
  defaultValue: ["Default", "默认"],
  empty: ["No API sources configured.", "尚未配置 API 来源。"],
  add: ["Add source", "添加来源"],
  edit: ["Edit", "编辑"],
  remove: ["Delete", "删除"],
  confirmRemove: ["Confirm deletion", "确认删除"],
  cancel: ["Cancel", "取消"],
  newSource: ["New API source", "新建 API 来源"],
  editSource: ["Edit API source", "编辑 API 来源"],
  id: ["Provider ID", "来源标识"],
  idHint: ["Use letters, numbers, underscores or hyphens.", "使用字母、数字、下划线或连字符。"],
  name: ["Display name", "显示名称"],
  baseUrl: ["Base URL", "基础 URL"],
  model: ["Model ID", "模型标识"],
  envKey: ["API key environment variable", "API 密钥环境变量"],
  apiKey: ["API key", "API 密钥"],
  keyStored: ["A key is stored. Leave blank to retain it.", "已保存密钥，留空可保留。"],
  keyNew: ["Enter a key if required by the API.", "如 API 需要密钥，请在此输入。"],
  clearKey: ["Remove stored API key", "删除已保存的 API 密钥"],
  wireApi: ["API protocol", "API 协议"],
  contextWindow: ["Context window in tokens", "上下文窗口长度，单位为 token"],
  activeOnly: [
    "Save and activate to apply the model and context window.",
    "保存并启用后应用模型和上下文窗口设置。",
  ],
  numberError: ["Enter a positive whole number or leave blank.", "请输入正整数，或留空。"],
  idError: ["Enter a valid provider ID.", "请输入有效的来源标识。"],
  idTaken: ["This provider ID already exists.", "该来源标识已存在。"],
  urlError: ["Enter an HTTP or HTTPS URL.", "请输入 HTTP 或 HTTPS 地址。"],
  save: ["Save source", "保存来源"],
  saveActive: ["Save and activate", "保存并启用"],
  saved: ["Source saved.", "来源已保存。"],
  deleted: ["Source deleted.", "来源已删除。"],
  loadError: ["Unable to load API sources.", "无法读取 API 来源。"],
  saveError: ["Unable to save the API source.", "无法保存 API 来源。"],
  deleteError: ["Unable to delete the API source.", "无法删除 API 来源。"],
  refreshError: [
    "Saved changes, but could not refresh the source list.",
    "更改已保存，但无法刷新来源列表。",
  ],
  retry: ["Retry", "重试"],
} as const;

type Key = keyof typeof translations;
const en = Object.fromEntries(
  Object.entries(translations).map(([key, values]) => [key, values[0]]),
);
const zh = Object.fromEntries(
  Object.entries(translations).map(([key, values]) => [key, values[1]]),
);
const messages = defineTranslations({ resources: { en, "zh-CN": zh } });

export function useApiLabels() {
  const { t } = useTranslation(messages);
  return useCallback((key: Key) => t(key, { count: 1 }), [t]);
}

import { mkdir, readFile, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { withFileLock, writeFileAtomic } from "./atomic.js";

const PROVIDER_ID = /^[a-zA-Z0-9_-]{1,64}$/;
const BUILTIN_PROVIDERS = new Set([
  "openai",
  "ollama",
  "lmstudio",
  "amazon-bedrock",
  "amazon-bedrock-runtime",
  "gcp",
]);
const SECTION_HEADER = /^\s*\[\[?([^\]]+)\]\]?\s*(?:#.*)?$/;
const PROVIDER_SECTION = /^model_providers\s*\.\s*(?:"([\w-]+)"|'([\w-]+)'|([\w-]+))\s*(\.|$)/;
const ASSIGNMENT = /^\s*(?:"([\w-]+)"|'([\w-]+)'|([\w-]+))\s*=\s*(.+)$/;

export async function resolveCodexConfigPath({
  env = process.env,
  home = os.homedir(),
  paseoHome = path.resolve(env.PASEO_HOME || path.join(home, ".paseo")),
} = {}) {
  const raw = await readText(path.join(paseoHome, "config.json"));
  const override = raw ? JSON.parse(raw).agents?.providers?.codex?.env?.CODEX_HOME : undefined;
  const codexHome =
    (typeof override === "string" && override) || env.CODEX_HOME || path.join(home, ".codex");
  return path.resolve(codexHome, "config.toml");
}

export function maskApiKey(raw) {
  if (!raw || typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length <= 8) return "•".repeat(trimmed.length);
  return `${trimmed.slice(0, Math.min(4, trimmed.length - 4))}••••${trimmed.slice(-4)}`;
}

function stripInlineComment(rawValue) {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < rawValue.length; i += 1) {
    const ch = rawValue[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && inDouble) {
      escaped = true;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === "#" && !inDouble && !inSingle) {
      return rawValue.slice(0, i).trim();
    }
  }
  return rawValue.trim();
}

function parseTomlScalar(rawValue) {
  const value = stripInlineComment(rawValue);
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    const inner = value.slice(1, -1);
    return value.startsWith('"')
      ? inner
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, "\\")
          .replace(/\\n/g, "\n")
          .replace(/\\t/g, "\t")
      : inner;
  }
  if (value === "true") return true;
  if (value === "false") return false;
  const normalizedNum = value.replace(/_/g, "");
  if (/^-?\d+$/.test(normalizedNum)) {
    const parsed = Number.parseInt(normalizedNum, 10);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return value;
}

function formatTomlString(value) {
  return `"${String(value)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")}"`;
}

function parsePositiveInt(value) {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

function splitConfig(text) {
  const sections = [{ lines: [] }];
  let section = sections[0];
  for (const line of text ? text.split(/\r?\n/) : []) {
    const header = SECTION_HEADER.exec(line)?.[1];
    if (header) {
      const provider = PROVIDER_SECTION.exec(header.trim());
      section = {
        id: provider?.[1] ?? provider?.[2] ?? provider?.[3],
        nested: provider?.[4] === ".",
        lines: [],
      };
      sections.push(section);
    }
    section.lines.push(line);
  }
  return sections;
}

function properties(section) {
  const result = Object.create(null);
  for (const line of section.lines) {
    const match = ASSIGNMENT.exec(line);
    if (match) result[match[1] ?? match[2] ?? match[3]] = parseTomlScalar(match[4]);
  }
  return result;
}

function updateKeys(section, changes) {
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) continue;
    const index = section.lines.findIndex((line) => {
      const match = ASSIGNMENT.exec(line);
      return (match?.[1] ?? match?.[2] ?? match?.[3]) === key;
    });
    if (value === null) {
      if (index !== -1) section.lines.splice(index, 1);
      continue;
    }
    const rendered = key + " = " + (typeof value === "string" ? formatTomlString(value) : value);
    if (index !== -1) section.lines[index] = rendered;
    else {
      let end = section.lines.length;
      while (end > 0 && section.lines[end - 1].trim() === "") end--;
      section.lines.splice(end, 0, rendered);
    }
  }
}

async function readText(filename) {
  try {
    return await readFile(filename, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return "";
    throw error;
  }
}

async function editConfig(configPath, update) {
  const target = await realpath(configPath).catch((error) => {
    if (error.code === "ENOENT") return configPath;
    throw error;
  });
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  await withFileLock(target, async () => {
    const existing = await readText(target);
    const sections = splitConfig(existing);
    if (!update(sections)) return;
    const newline = existing.includes("\r\n") ? "\r\n" : "\n";
    const next = sections.flatMap((section) => section.lines).join(newline);
    if (next !== existing) {
      await writeFileAtomic(target, next && !next.endsWith(newline) ? next + newline : next, {
        mode: 0o600,
        dirMode: 0o700,
      });
    }
  });
  return readOpenAiConfig(configPath);
}

export async function readOpenAiConfig(configPath) {
  const [top, ...sections] = splitConfig(await readText(configPath));
  const root = properties(top);
  return {
    configPath,
    activeProvider: typeof root.model_provider === "string" ? root.model_provider : null,
    activeModel: typeof root.model === "string" ? root.model : null,
    supportedWireApis: ["responses"],
    supportsMaxOutputTokens: false,
    providers: sections
      .filter(({ id, nested }) => id && !nested)
      .map((section) => {
        const fields = properties(section);
        const active = root.model_provider === section.id;
        const maskedApiKey = maskApiKey(fields.experimental_bearer_token);
        return {
          id: section.id,
          name: typeof fields.name === "string" && fields.name.trim() ? fields.name : section.id,
          baseUrl: typeof fields.base_url === "string" ? fields.base_url : "",
          envKey:
            typeof fields.env_key === "string" && fields.env_key.trim()
              ? fields.env_key
              : undefined,
          hasApiKey: Boolean(maskedApiKey),
          maskedApiKey,
          model: active && typeof root.model === "string" ? root.model : undefined,
          wireApi: fields.wire_api === "chat" ? "chat" : "responses",
          contextWindow: active ? parsePositiveInt(root.model_context_window) : undefined,
        };
      }),
  };
}

function requireCustomId(id) {
  if (!PROVIDER_ID.test(id) || BUILTIN_PROVIDERS.has(id)) {
    throw new Error("Choose a valid custom Codex provider ID");
  }
}

export async function saveOpenAiProvider(input, configPath) {
  requireCustomId(input.id);
  if (input.wireApi && input.wireApi !== "responses") {
    throw new Error("Paseo Codex custom providers require the Responses API");
  }
  if (input.maxOutputTokens !== undefined) {
    throw new Error("Codex does not accept a per-provider maximum output token count");
  }
  const baseUrl = input.baseUrl.trim();
  const url = new URL(baseUrl);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("Use an HTTP(S) base URL without credentials, query parameters or fragments");
  }
  return editConfig(configPath, (sections) => {
    const root = sections[0];
    const active = input.setAsActive || properties(root).model_provider === input.id;
    if (!active && (input.model?.trim() || input.contextWindow !== undefined)) {
      throw new Error("Set the provider as active to configure its model or context window");
    }
    const envKey = input.envKey === undefined ? undefined : input.envKey.trim() || null;
    const apiKey = input.clearApiKey ? null : input.apiKey?.trim() || undefined;
    let section = sections.find(({ id, nested }) => id === input.id && !nested);
    if (!section) {
      section = { id: input.id, lines: ["", "[model_providers." + input.id + "]"] };
      sections.push(section);
    }
    if (
      (envKey || apiKey) &&
      (sections.some(({ id, nested }) => id === input.id && nested) ||
        ["auth", "gateway_oauth"].some((key) => Object.hasOwn(properties(section), key)))
    ) {
      throw new Error("Edit authentication for this Codex provider in config.toml");
    }
    updateKeys(root, {
      model_provider: input.setAsActive ? input.id : undefined,
      model: active ? input.model?.trim() || undefined : undefined,
      model_context_window: active ? parsePositiveInt(input.contextWindow) : undefined,
    });
    updateKeys(section, {
      name: input.name?.trim() || properties(section).name || input.id,
      base_url: baseUrl,
      wire_api: "responses",
      env_key: envKey,
      experimental_bearer_token: apiKey,
      requires_openai_auth: envKey || apiKey ? false : undefined,
    });
    return true;
  });
}

export async function deleteOpenAiProvider(id, configPath) {
  requireCustomId(id);
  if (!(await readText(configPath))) return readOpenAiConfig(configPath);
  return editConfig(configPath, (sections) => {
    const root = sections[0];
    let removed = false;
    for (let index = sections.length - 1; index > 0; index--) {
      if (sections[index].id === id) {
        sections.splice(index, 1);
        removed = true;
      }
    }
    if (removed && properties(root).model_provider === id)
      updateKeys(root, { model_provider: null });
    return removed;
  });
}

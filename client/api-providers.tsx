import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { edaOpenAiConfigDelete, edaOpenAiConfigGet, edaOpenAiConfigSave } from "../shared/eda";
import { useApiLabels } from "./api-labels";

interface Provider {
  id: string;
  name: string;
  baseUrl: string;
  envKey?: string;
  hasApiKey?: boolean;
  model?: string;
  contextWindow?: number;
}

interface Snapshot {
  activeProvider?: string | null;
  activeModel?: string | null;
  providers?: Provider[];
}

interface Form {
  id: string;
  name: string;
  baseUrl: string;
  envKey: string;
  apiKey: string;
  model: string;
  contextWindow: string;
  clearApiKey: boolean;
}

const emptyForm: Form = {
  id: "",
  name: "",
  baseUrl: "https://api.openai.com/v1",
  envKey: "",
  apiKey: "",
  model: "",
  contextWindow: "",
  clearApiKey: false,
};
const formLayout = { gap: 20 } as const;

function validNumber(value: string) {
  return (
    value.trim() === "" ||
    (/^[0-9]+$/.test(value.trim()) && Number.isSafeInteger(Number(value)) && Number(value) > 0)
  );
}

function validUrl(value: string) {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

function validForm(form: Form | null, duplicateId: boolean): form is Form {
  return Boolean(
    form &&
    !duplicateId &&
    /^[a-zA-Z0-9_-]{1,64}$/.test(form.id.trim()) &&
    validUrl(form.baseUrl.trim()) &&
    validNumber(form.contextWindow) &&
    !(form.clearApiKey && form.apiKey.trim()),
  );
}

function saveInput(form: Form, activate: boolean, active: boolean) {
  return {
    id: form.id.trim(),
    name: form.name.trim() || undefined,
    baseUrl: form.baseUrl.trim(),
    envKey: form.envKey.trim(),
    apiKey: form.apiKey.trim() || undefined,
    clearApiKey: form.clearApiKey || undefined,
    model: active ? form.model.trim() || undefined : undefined,
    wireApi: "responses" as const,
    contextWindow: active && form.contextWindow.trim() ? Number(form.contextWindow) : undefined,
    setAsActive: activate,
  };
}

function editForm(provider: Provider): Form {
  return {
    id: provider.id,
    name: provider.name,
    baseUrl: provider.baseUrl,
    envKey: provider.envKey ?? "",
    apiKey: "",
    model: provider.model ?? "",
    contextWindow: provider.contextWindow?.toString() ?? "",
    clearApiKey: false,
  };
}

export function ApiProviders({ hostId }: { hostId: string }) {
  const tr = useApiLabels();
  const get = useRpc(edaOpenAiConfigGet);
  const save = useRpc(edaOpenAiConfigSave);
  const remove = useRpc(edaOpenAiConfigDelete);
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => ["eda-toolbox", hostId, "openai-config"], [hostId]);
  const query = useQuery({
    queryKey,
    queryFn: async () => (await get({})) as Snapshot,
  });
  const [form, setForm] = useState<Form | null>(null);
  const [selected, setSelected] = useState<Provider | null>(null);
  const [revision, setRevision] = useState(0);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ message: string; error: boolean } | null>(null);

  const beginAdd = useCallback(() => {
    setSelected(null);
    setForm({ ...emptyForm });
    setRevision((current) => current + 1);
    setDeletingId(null);
    setNotice(null);
  }, []);

  const beginEdit = useCallback((provider: Provider) => {
    setSelected(provider);
    setForm(editForm(provider));
    setRevision((current) => current + 1);
    setDeletingId(null);
    setNotice(null);
  }, []);

  const dismiss = useCallback(() => {
    setForm(null);
    setSelected(null);
  }, []);

  const change = useCallback(<K extends keyof Form>(key: K, value: Form[K]) => {
    setForm((current) => (current ? { ...current, [key]: value } : current));
  }, []);

  const submit = useCallback(
    async (activate: boolean) => {
      if (!form || busy) return;
      const duplicateId =
        !selected && query.data?.providers?.some((provider) => provider.id === form.id.trim());
      if (!validForm(form, Boolean(duplicateId))) return;
      setBusy(true);
      setNotice(null);
      const active = activate || query.data?.activeProvider === form.id.trim();
      try {
        const result = await save(saveInput(form, activate, active));
        queryClient.setQueryData(queryKey, result as Snapshot);
        setForm(null);
        setSelected(null);
        setNotice({ message: tr("saved"), error: false });
        try {
          const refreshed = await query.refetch({ throwOnError: true });
          if (refreshed.isError) throw refreshed.error;
        } catch {
          setNotice({ message: tr("refreshError"), error: true });
        }
      } catch {
        setNotice({ message: tr("saveError"), error: true });
      } finally {
        setBusy(false);
      }
    },
    [form, busy, save, queryClient, queryKey, query, selected, tr],
  );

  const deleteProvider = useCallback(
    async (id: string) => {
      if (busy) return;
      setBusy(true);
      setNotice(null);
      try {
        const result = await remove({ id });
        queryClient.setQueryData(queryKey, result as Snapshot);
        setDeletingId(null);
        if (selected?.id === id) dismiss();
        setNotice({ message: tr("deleted"), error: false });
        try {
          const refreshed = await query.refetch({ throwOnError: true });
          if (refreshed.isError) throw refreshed.error;
        } catch {
          setNotice({ message: tr("refreshError"), error: true });
        }
      } catch {
        setNotice({ message: tr("deleteError"), error: true });
      } finally {
        setBusy(false);
      }
    },
    [busy, remove, queryClient, queryKey, selected, dismiss, query, tr],
  );

  const beginDelete = useCallback((id: string) => {
    setDeletingId(id);
    setNotice(null);
  }, []);
  const cancelDelete = useCallback(() => setDeletingId(null), []);
  const retry = useCallback(() => void query.refetch(), [query]);
  const saveOnly = useCallback(() => void submit(false), [submit]);
  const saveActive = useCallback(() => void submit(true), [submit]);

  if (query.isLoading)
    return (
      <SettingsSection title={tr("title")}>
        <Loading />
      </SettingsSection>
    );
  if (query.isError && !query.data)
    return (
      <SettingsSection title={tr("title")}>
        <SettingsCard>
          <SettingsAction label={tr("loadError")} actionLabel={tr("retry")} onPress={retry} />
        </SettingsCard>
      </SettingsSection>
    );

  const providers = Array.isArray(query.data?.providers) ? query.data.providers : [];
  const duplicateId = Boolean(
    form && !selected && providers.some((provider) => provider.id === form.id.trim()),
  );
  const canSave = validForm(form, duplicateId);

  return (
    <View style={formLayout}>
      <SettingsSection title={tr("title")} info={tr("description")}>
        <SettingsCard>
          <SettingsRow
            label={tr("active")}
            hint={query.data?.activeProvider ?? tr("defaultValue")}
          />
          <SettingsRow
            label={tr("currentModel")}
            hint={query.data?.activeModel ?? tr("defaultValue")}
          />
          {providers.length === 0 ? <SettingsRow label={tr("empty")} /> : null}
          {providers.map((provider) => (
            <ProviderRow
              key={provider.id}
              provider={provider}
              busy={busy}
              deleting={deletingId === provider.id}
              onEdit={beginEdit}
              onDelete={beginDelete}
              onConfirm={deleteProvider}
              onCancel={cancelDelete}
            />
          ))}
          <SettingsAction
            label={tr("newSource")}
            actionLabel={tr("add")}
            onPress={beginAdd}
            disabled={busy}
          />
        </SettingsCard>
      </SettingsSection>
      {form ? (
        <ProviderForm
          key={revision}
          form={form}
          existing={Boolean(selected)}
          duplicateId={duplicateId}
          hasApiKey={Boolean(selected?.hasApiKey)}
          busy={busy}
          canSave={canSave}
          change={change}
          onSave={saveOnly}
          onActivate={saveActive}
          onCancel={dismiss}
        />
      ) : null}
      {notice ? (
        <SettingsCard>
          {notice.error ? (
            <SettingsRow label={tr("title")} error={notice.message} />
          ) : (
            <SettingsRow label={notice.message} />
          )}
        </SettingsCard>
      ) : null}
    </View>
  );
}

function ProviderRow({
  provider,
  busy,
  deleting,
  onEdit,
  onDelete,
  onConfirm,
  onCancel,
}: {
  provider: Provider;
  busy: boolean;
  deleting: boolean;
  onEdit(provider: Provider): void;
  onDelete(id: string): void;
  onConfirm(id: string): Promise<void>;
  onCancel(): void;
}) {
  const tr = useApiLabels();
  const edit = useCallback(() => onEdit(provider), [onEdit, provider]);
  const remove = useCallback(() => onDelete(provider.id), [onDelete, provider.id]);
  const confirm = useCallback(() => void onConfirm(provider.id), [onConfirm, provider.id]);
  return (
    <>
      <SettingsAction
        label={provider.name || provider.id}
        hint={`${provider.id} · ${provider.baseUrl}`}
        actionLabel={tr("edit")}
        onPress={edit}
        disabled={busy}
      />
      <SettingsAction
        label={provider.id}
        actionLabel={deleting ? tr("confirmRemove") : tr("remove")}
        onPress={deleting ? confirm : remove}
        disabled={busy}
      />
      {deleting ? (
        <SettingsAction
          label={provider.id}
          actionLabel={tr("cancel")}
          onPress={onCancel}
          disabled={busy}
        />
      ) : null}
    </>
  );
}

function ProviderForm({
  form,
  existing,
  duplicateId,
  hasApiKey,
  busy,
  canSave,
  change,
  onSave,
  onActivate,
  onCancel,
}: {
  form: Form;
  existing: boolean;
  duplicateId: boolean;
  hasApiKey: boolean;
  busy: boolean;
  canSave: boolean;
  change<K extends keyof Form>(key: K, value: Form[K]): void;
  onSave(): void;
  onActivate(): void;
  onCancel(): void;
}) {
  const tr = useApiLabels();
  const changeId = useCallback((value: string) => change("id", value), [change]);
  const changeName = useCallback((value: string) => change("name", value), [change]);
  const changeUrl = useCallback((value: string) => change("baseUrl", value), [change]);
  const changeModel = useCallback((value: string) => change("model", value), [change]);
  const changeEnv = useCallback((value: string) => change("envKey", value), [change]);
  const changeKey = useCallback((value: string) => change("apiKey", value), [change]);
  const changeContext = useCallback((value: string) => change("contextWindow", value), [change]);
  const changeClear = useCallback((value: boolean) => change("clearApiKey", value), [change]);
  let idError: string | null = null;
  if (duplicateId) idError = tr("idTaken");
  else if (form.id && !/^[a-zA-Z0-9_-]{1,64}$/.test(form.id.trim())) idError = tr("idError");
  return (
    <SettingsSection title={existing ? tr("editSource") : tr("newSource")}>
      <SettingsCard>
        <SettingsInput
          label={tr("id")}
          hint={tr("idHint")}
          initialValue={form.id}
          onChangeText={changeId}
          disabled={busy || existing}
          error={idError}
        />
        <SettingsInput
          label={tr("name")}
          initialValue={form.name}
          onChangeText={changeName}
          disabled={busy}
        />
        <SettingsInput
          label={tr("baseUrl")}
          initialValue={form.baseUrl}
          onChangeText={changeUrl}
          disabled={busy}
          error={validUrl(form.baseUrl.trim()) ? null : tr("urlError")}
        />
        <SettingsInput
          label={tr("model")}
          hint={tr("activeOnly")}
          initialValue={form.model}
          onChangeText={changeModel}
          disabled={busy}
        />
        <SettingsInput
          label={tr("envKey")}
          initialValue={form.envKey}
          onChangeText={changeEnv}
          disabled={busy}
        />
        <SettingsInput
          label={tr("apiKey")}
          hint={hasApiKey ? tr("keyStored") : tr("keyNew")}
          initialValue=""
          onChangeText={changeKey}
          secureTextEntry
          disabled={busy || form.clearApiKey}
        />
        {hasApiKey ? (
          <SettingsSwitch
            label={tr("clearKey")}
            value={form.clearApiKey}
            onValueChange={changeClear}
            disabled={busy || Boolean(form.apiKey.trim())}
          />
        ) : null}
        <SettingsRow label={tr("wireApi")} hint="Responses" />
        <SettingsInput
          label={tr("contextWindow")}
          hint={tr("activeOnly")}
          initialValue={form.contextWindow}
          onChangeText={changeContext}
          disabled={busy}
          error={validNumber(form.contextWindow) ? null : tr("numberError")}
        />
        <SettingsAction
          label={tr("save")}
          actionLabel={tr("save")}
          onPress={onSave}
          disabled={busy || !canSave}
        />
        <SettingsAction
          label={tr("saveActive")}
          actionLabel={tr("saveActive")}
          onPress={onActivate}
          disabled={busy || !canSave}
        />
        <SettingsAction
          label={tr("cancel")}
          actionLabel={tr("cancel")}
          onPress={onCancel}
          disabled={busy}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

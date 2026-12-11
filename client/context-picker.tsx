import { Modal } from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import { View } from "react-native";
import { useLabels } from "./labels";
import { Button, Copy, Field, FormCaption, Item, rail, type Colors } from "./ui";

export interface ContextChoice {
  value: string;
  label: string;
  detail?: string;
}

const pickerStyle = {
  ...rail,
  flexWrap: "nowrap",
  minWidth: 0,
  maxWidth: "100%",
  flexShrink: 1,
} as const;
const listStyle = { gap: 4 } as const;
const formStyle = { gap: 5, minWidth: 0 } as const;

export function ContextPicker({
  colors,
  compact,
  label,
  value,
  options,
  onChange,
  disabled,
  testID,
  formControl,
  alignCaption,
}: {
  colors: Colors;
  compact: boolean;
  label: string;
  value: string;
  options: readonly ContextChoice[];
  onChange(value: string): void;
  disabled?: boolean;
  testID?: string;
  formControl?: boolean;
  alignCaption?: boolean;
}) {
  const tr = useLabels();
  const [open, setOpen] = useState(false);
  const [query, search] = useState("");
  const show = useCallback(() => {
    search("");
    setOpen(true);
  }, []);
  const selected = options.find((entry) => entry.value === value);
  const term = query.trim().toLowerCase();
  const visible = term
    ? options.filter(
        (entry) =>
          entry.label.toLowerCase().includes(term) || entry.detail?.toLowerCase().includes(term),
      )
    : options;

  return (
    <View testID={testID} style={formControl ? formStyle : pickerStyle}>
      <FormCaption colors={colors} label={label} align={alignCaption} />
      <Button
        colors={colors}
        label={selected?.label || value || label}
        accessibleLabel={label + " · " + (selected?.label || value || label)}
        trailingIcon="ChevronDown"
        singleLine
        compact={compact}
        formControl={formControl}
        disabled={disabled}
        onPress={show}
      />
      {open && (
        <Modal title={label} open={open} onOpenChange={setOpen}>
          <Modal.Content>
            {options.length > 7 && (
              <Field colors={colors} label={tr("Search options")} value={query} onChange={search} />
            )}
            <View style={listStyle}>
              {visible.length === 0 && (
                <Copy colors={colors} quiet>
                  {tr("No matching options.")}
                </Copy>
              )}
              {visible.map((entry) => (
                <Choice
                  key={entry.value}
                  colors={colors}
                  entry={entry}
                  selected={entry.value === value}
                  choose={onChange}
                  close={setOpen}
                />
              ))}
            </View>
          </Modal.Content>
        </Modal>
      )}
    </View>
  );
}

function Choice({
  colors,
  entry,
  selected,
  choose,
  close,
}: {
  colors: Colors;
  entry: ContextChoice;
  selected: boolean;
  choose(value: string): void;
  close(value: boolean): void;
}) {
  const activate = useCallback(() => {
    choose(entry.value);
    close(false);
  }, [choose, close, entry.value]);
  return (
    <Item
      colors={colors}
      title={entry.label}
      detail={entry.detail}
      selected={selected}
      onPress={activate}
    />
  );
}

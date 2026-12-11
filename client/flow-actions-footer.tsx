import { useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { FlowActions } from "./flow-configuration";
import type { SharedProps } from "./model";
import { Button, rail, width } from "./ui";

const idle = () => {};
const base = StyleSheet.create({
  footer: { flexShrink: 0, borderTopWidth: 1 },
  inner: { ...width, paddingHorizontal: 16, paddingVertical: 8, gap: 6 },
  wide: { ...rail, flexWrap: "nowrap", gap: 14 },
  group: { ...rail, flexWrap: "nowrap", gap: 8, flexShrink: 0 },
  cell: { flex: 1, minWidth: 0 },
  status: { minWidth: 0, minHeight: 34, justifyContent: "center" },
  statusWide: { flex: 1 },
  note: { fontSize: 12, lineHeight: 17 },
});

export function FlowActionsFooter({
  colors,
  compact,
  tr,
  actions,
}: Pick<SharedProps, "colors" | "compact" | "tr"> & { actions?: FlowActions }) {
  const [barWidth, measure] = useState<number>();
  const stacked = compact || (barWidth !== undefined && barWidth < 860);
  const styles = useMemo(
    () =>
      StyleSheet.create({
        footer: { ...base.footer, backgroundColor: colors.surface0, borderTopColor: colors.border },
        note: { ...base.note, color: colors.foregroundMuted },
      }),
    [colors],
  );

  const secondary = (
    <View style={base.group}>
      <View style={stacked && base.cell}>
        <Button
          colors={colors}
          compact={stacked}
          stretch={stacked}
          icon="CheckCircle2"
          singleLine
          label={tr(stacked ? "Validate" : "Validate settings")}
          accessibleLabel={tr("Validate settings")}
          disabled={actions?.validateDisabled ?? true}
          onPress={actions?.validate ?? idle}
        />
      </View>
      <View style={stacked && base.cell}>
        <Button
          colors={colors}
          compact={stacked}
          stretch={stacked}
          icon="RotateCcw"
          singleLine
          label={tr(stacked ? "Discard" : "Discard draft")}
          accessibleLabel={tr("Discard draft")}
          disabled={actions?.discardDisabled ?? true}
          onPress={actions?.discard ?? idle}
        />
      </View>
    </View>
  );

  const primary = (
    <View style={base.group}>
      <View style={stacked && base.cell}>
        <Button
          colors={colors}
          compact={stacked}
          stretch={stacked}
          icon="ListPlus"
          singleLine
          label={tr(stacked ? "Fill defaults" : "Fill standard defaults")}
          accessibleLabel={tr("Fill standard defaults")}
          disabled={actions?.defaultsDisabled ?? true}
          onPress={actions?.fillDefaults ?? idle}
        />
      </View>
      <View style={stacked && base.cell}>
        <Button
          colors={colors}
          compact={stacked}
          stretch={stacked}
          icon="Save"
          primary
          singleLine
          label={tr(stacked ? "Save" : "Save flow settings")}
          accessibleLabel={tr("Save flow settings")}
          disabled={actions?.saveDisabled ?? true}
          onPress={actions?.save ?? idle}
        />
      </View>
    </View>
  );

  const feedback = (
    <View style={[base.status, !stacked && base.statusWide]}>
      <Text accessibilityLiveRegion="polite" numberOfLines={2} style={styles.note}>
        {actions?.note || (actions && tr("Defaults fill empty fields. Review before saving."))}
      </Text>
    </View>
  );

  return (
    <View
      testID="eda-flow-actions"
      style={styles.footer}
      onLayout={(event) => measure(Math.round(event.nativeEvent.layout.width))}
    >
      <View style={[base.inner, !stacked && base.wide]}>
        {stacked ? (
          <>
            {primary}
            {secondary}
            {feedback}
          </>
        ) : (
          <>
            {secondary}
            {feedback}
            {primary}
          </>
        )}
      </View>
    </View>
  );
}

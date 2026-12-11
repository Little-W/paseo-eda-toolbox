import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, type ReactNode } from "react";
import {
  Platform,
  Pressable,
  Text,
  View,
  type PressableStateCallbackType,
  type TextStyle,
  type ViewStyle,
} from "react-native";

export type Colors = PluginSurfaceProps["theme"]["colors"];
export const rail = {
  flexDirection: "row",
  flexWrap: "wrap",
  alignItems: "center",
  gap: 8,
} as const;
export const column = { gap: 8, flexGrow: 1, flexBasis: 200, minWidth: 0 } as const;
export const width = { width: "100%", maxWidth: 1056, alignSelf: "center" } as const;
const mono = Platform.select({ ios: "Menlo", default: "monospace" });
const styles = {
  stack: { gap: 12 },
  between: { ...rail, justifyContent: "space-between" },
  heading: { gap: 2, flexBasis: 190, flexGrow: 1, minWidth: 0 },
  tabs: { ...rail, gap: 4 },
  field: { gap: 5, minWidth: 0 },
  itemText: { flex: 1, gap: 2 },
} satisfies Record<string, ViewStyle>;

function highlighted(state: PressableStateCallbackType) {
  return state.pressed || ("hovered" in state && state.hovered === true);
}

export function formControlHeight(compact?: boolean) {
  return compact ? 46 : 40;
}

const alignedCaption = { minHeight: 36, justifyContent: "flex-end" } as const;

export function FormCaption({
  colors,
  label,
  align,
}: {
  colors: Colors;
  label: string;
  align?: boolean;
}) {
  const style = useMemo<TextStyle>(
    () => ({ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }),
    [colors.foregroundMuted],
  );
  const caption = (
    <Text style={style} numberOfLines={align ? 2 : undefined}>
      {label}
    </Text>
  );
  return align ? <View style={alignedCaption}>{caption}</View> : caption;
}

export function Copy({
  colors,
  children,
  quiet,
  strong,
}: {
  colors: Colors;
  children: ReactNode;
  quiet?: boolean;
  strong?: boolean;
}) {
  const style = useMemo<TextStyle>(
    () => ({
      color: quiet ? colors.foregroundMuted : colors.foreground,
      fontSize: quiet ? 12 : 14,
      lineHeight: quiet ? 18 : 20,
      fontWeight: strong ? "600" : "400",
    }),
    [colors, quiet, strong],
  );
  return <Text style={style}>{children}</Text>;
}

export function Button({
  colors,
  label,
  onPress,
  icon,
  trailingIcon,
  accessibleLabel,
  singleLine,
  primary,
  disabled,
  compact,
  formControl,
  stretch,
}: {
  colors: Colors;
  label: string;
  onPress(): void;
  icon?: string;
  trailingIcon?: string;
  accessibleLabel?: string;
  singleLine?: boolean;
  primary?: boolean;
  disabled?: boolean;
  compact?: boolean;
  formControl?: boolean;
  stretch?: boolean;
}) {
  const color = primary ? colors.accentForeground : colors.foreground;
  const labelStyle = useMemo<TextStyle>(
    () => ({
      color,
      fontSize: formControl ? (compact ? 16 : 14) : 13,
      fontWeight: formControl ? "400" : "500",
      flexShrink: 1,
    }),
    [color, compact, formControl],
  );
  const accessibilityState = useMemo(() => ({ disabled }), [disabled]);
  const style = useCallback(
    (state: PressableStateCallbackType): ViewStyle => {
      let backgroundColor = highlighted(state) ? colors.surface2 : colors.surface0;
      if (primary) backgroundColor = colors.accent;
      let opacity = state.pressed ? 0.8 : 1;
      if (disabled) opacity = 0.5;
      return {
        ...rail,
        flexWrap: "nowrap",
        alignSelf: formControl || stretch ? "stretch" : "flex-start",
        justifyContent: formControl ? "space-between" : stretch ? "center" : undefined,
        maxWidth: "100%",
        minWidth: 0,
        flexShrink: 1,
        minHeight: formControl ? formControlHeight(compact) : compact ? 44 : 32,
        paddingHorizontal: 10,
        borderRadius: 7,
        borderWidth: 1,
        borderColor: primary ? colors.accent : colors.border,
        backgroundColor,
        opacity,
      };
    },
    [colors, primary, disabled, compact, formControl, stretch],
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      accessibilityLabel={accessibleLabel}
      disabled={disabled}
      onPress={onPress}
      style={style}
    >
      {icon && <Icon name={icon} size={15} color={color} />}
      <Text style={labelStyle} numberOfLines={singleLine ? 1 : undefined}>
        {label}
      </Text>
      {trailingIcon && <Icon name={trailingIcon} size={14} color={color} />}
    </Pressable>
  );
}

interface TabItem<Key extends string> {
  key: Key;
  label: string;
  icon?: string;
}

function TabButton<Key extends string>({
  colors,
  item,
  selected,
  onChange,
  compact,
}: {
  colors: Colors;
  item: TabItem<Key>;
  selected: boolean;
  onChange(value: Key): void;
  compact: boolean;
}) {
  const color = selected ? colors.foreground : colors.foregroundMuted;
  const { key, label, icon } = item;
  const onPress = useCallback(() => onChange(key), [onChange, key]);
  const accessibilityState = useMemo(() => ({ selected }), [selected]);
  const labelStyle = useMemo<TextStyle>(
    () => ({ color, fontSize: 13, fontWeight: selected ? "600" : "400" }),
    [color, selected],
  );
  const style = useCallback(
    (state: PressableStateCallbackType): ViewStyle => {
      const idle = highlighted(state) ? colors.surface1 : "transparent";
      return {
        ...rail,
        flexWrap: "nowrap",
        gap: 6,
        minHeight: compact ? 44 : 33,
        paddingHorizontal: 10,
        borderRadius: 7,
        backgroundColor: selected ? colors.surface2 : idle,
      };
    },
    [colors, selected, compact],
  );
  return (
    <Pressable
      accessibilityRole="tab"
      aria-selected={selected}
      accessibilityState={accessibilityState}
      onPress={onPress}
      style={style}
    >
      {icon && <Icon name={icon} color={selected ? colors.accent : color} size={15} />}
      <Text style={labelStyle}>{label}</Text>
    </Pressable>
  );
}

export function Tabs<Key extends string>({
  colors,
  label,
  items,
  value,
  onChange,
  compact,
  testID,
}: {
  colors: Colors;
  label: string;
  items: readonly TabItem<Key>[];
  value: Key;
  onChange(value: Key): void;
  compact: boolean;
  testID?: string;
}) {
  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={label}
      testID={testID}
      style={styles.tabs}
    >
      {items.map((item) => (
        <TabButton
          key={item.key}
          colors={colors}
          compact={compact}
          item={item}
          onChange={onChange}
          selected={item.key === value}
        />
      ))}
    </View>
  );
}

export function Section({
  colors,
  label,
  hint,
  actions,
  children,
}: {
  colors: Colors;
  label: string;
  hint?: string;
  actions?: () => ReactNode;
  children: ReactNode;
}) {
  const heading = useMemo<TextStyle>(
    () => ({ color: colors.foreground, fontSize: 15, fontWeight: "600" }),
    [colors.foreground],
  );
  return (
    <View style={styles.stack}>
      <View style={styles.between}>
        <View style={styles.heading}>
          <Text accessibilityRole="header" style={heading}>
            {label}
          </Text>
          {Boolean(hint) && (
            <Copy colors={colors} quiet>
              {hint}
            </Copy>
          )}
        </View>
        {actions?.()}
      </View>
      {children}
    </View>
  );
}

export function Card({ colors, children }: { colors: Colors; children: ReactNode }) {
  const style = useMemo<ViewStyle>(
    () => ({
      ...styles.stack,
      padding: 14,
      backgroundColor: colors.surface1,
      borderColor: colors.border,
      borderWidth: 1,
      borderRadius: 10,
    }),
    [colors],
  );
  return <View style={style}>{children}</View>;
}

export function Field({
  colors,
  label,
  value,
  onChange,
  placeholder,
  code,
  multiline,
  numeric,
  compact,
  alignCaption,
}: {
  colors: Colors;
  label: string;
  value: string;
  onChange(value: string): void;
  placeholder?: string;
  code?: boolean;
  multiline?: boolean;
  numeric?: boolean;
  compact?: boolean;
  alignCaption?: boolean;
}) {
  const style = useMemo<TextStyle>(
    () => ({
      paddingHorizontal: 10,
      paddingVertical: 8,
      minHeight: multiline ? 104 : formControlHeight(compact),
      borderRadius: 7,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface0,
      color: colors.foreground,
      fontSize: compact ? 16 : 14,
      lineHeight: 19,
      ...(code ? { fontFamily: mono } : {}),
      ...(multiline ? { textAlignVertical: "top", maxHeight: 300 } : {}),
    }),
    [colors, code, multiline, compact],
  );
  return (
    <View style={styles.field}>
      <FormCaption colors={colors} label={label} align={alignCaption} />
      <TextInput
        accessibilityLabel={label}
        value={value}
        placeholder={placeholder}
        placeholderTextColor={colors.foregroundMuted}
        onChangeText={onChange}
        multiline={multiline}
        inputMode={numeric ? "decimal" : undefined}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        style={style}
      />
    </View>
  );
}

export function Code({ colors, children }: { colors: Colors; children: string }) {
  const style = useMemo<TextStyle>(
    () => ({
      color: colors.foreground,
      backgroundColor: colors.surface0,
      borderColor: colors.border,
      borderWidth: 1,
      borderRadius: 7,
      padding: 10,
      fontSize: 12,
      lineHeight: 18,
      fontFamily: mono,
    }),
    [colors],
  );
  return (
    <Text selectable style={style}>
      {children}
    </Text>
  );
}

export function Notice({
  colors,
  children,
  error,
}: {
  colors: Colors;
  children: ReactNode;
  error?: boolean;
}) {
  const style = useMemo<ViewStyle>(
    () => ({
      ...rail,
      flexWrap: "nowrap",
      alignItems: "flex-start",
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface1,
      padding: 11,
      borderRadius: 8,
    }),
    [colors],
  );
  const color = error ? colors.statusDanger : colors.foregroundMuted;
  const text = useMemo<TextStyle>(
    () => ({ flex: 1, fontSize: 13, lineHeight: 19, color }),
    [color],
  );
  return (
    <View accessibilityRole={error ? "alert" : undefined} style={style}>
      <Icon name={error ? "CircleAlert" : "Info"} size={16} color={color} />
      <Text selectable style={text}>
        {children}
      </Text>
    </View>
  );
}

export function Item({
  colors,
  title,
  detail,
  status,
  statusColor,
  selected,
  onPress,
}: {
  colors: Colors;
  title: string;
  detail?: string;
  status?: string;
  statusColor?: string;
  selected?: boolean;
  onPress(): void;
}) {
  const style = useCallback(
    (state: PressableStateCallbackType): ViewStyle => ({
      ...styles.between,
      flexWrap: "nowrap",
      minHeight: 46,
      paddingHorizontal: 9,
      paddingVertical: 5,
      borderRadius: 7,
      backgroundColor: selected || highlighted(state) ? colors.surface2 : "transparent",
    }),
    [colors, selected],
  );
  const titleStyle = useMemo<TextStyle>(
    () => ({
      color: colors.foreground,
      fontSize: 13,
      fontWeight: selected ? "600" : "400",
    }),
    [colors.foreground, selected],
  );
  const detailStyle = useMemo<TextStyle>(
    () => ({ color: colors.foregroundMuted, fontSize: 12 }),
    [colors.foregroundMuted],
  );
  const statusStyle = useMemo<TextStyle>(
    () => ({
      color: statusColor ?? colors.foregroundMuted,
      fontWeight: "500",
      fontSize: 12,
    }),
    [colors.foregroundMuted, statusColor],
  );
  const accessibilityState = useMemo(() => ({ selected }), [selected]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      onPress={onPress}
      style={style}
    >
      <View style={styles.itemText}>
        <Text numberOfLines={1} style={titleStyle}>
          {title}
        </Text>
        {Boolean(detail) && (
          <Text numberOfLines={1} style={detailStyle}>
            {detail}
          </Text>
        )}
      </View>
      {status ? (
        <Text style={statusStyle}>{status}</Text>
      ) : (
        <Icon name="ChevronRight" size={15} color={colors.foregroundMuted} />
      )}
    </Pressable>
  );
}

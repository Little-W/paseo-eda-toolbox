import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, Animated, Easing, Platform, type ViewStyle } from "react-native";

export function useMotion() {
  const [reduced, setReduced] = useState(
    () =>
      Platform.OS === "web" &&
      globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true,
  );
  useEffect(() => {
    if (Platform.OS === "web") {
      const preference = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
      if (!preference) return;
      const refresh = () => setReduced(preference.matches);
      refresh();
      preference.addEventListener?.("change", refresh);
      return () => preference.removeEventListener?.("change", refresh);
    }
    let active = true;
    const refresh = async () => {
      const value = await AccessibilityInfo.isReduceMotionEnabled().catch(() => false);
      if (active) setReduced(value);
    };
    void refresh();
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);
  return !reduced;
}

const motions = {
  page: { duration: 265, distance: 23, startOpacity: 0.4, vertical: false },
  reveal: { duration: 205, distance: 12, startOpacity: 0.4, vertical: true },
  result: { duration: 330, distance: 32, startOpacity: 0.4, vertical: false },
  section: { duration: 165, distance: 6, startOpacity: 0.74, vertical: true },
} as const;

export function SlideIn({
  children,
  style,
  direction = "forward",
  variant = "page",
  testID,
}: {
  children: ReactNode;
  style?: ViewStyle;
  direction?: "forward" | "back";
  variant?: keyof typeof motions;
  testID?: string;
}) {
  const enabled = useMotion();
  const progress = useRef(new Animated.Value(0)).current;
  const motion = motions[variant];
  useEffect(() => {
    if (!enabled) {
      progress.setValue(1);
      return;
    }
    progress.setValue(0);
    const transition = Animated.timing(progress, {
      toValue: 1,
      duration: motion.duration,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: Platform.OS !== "web",
    });
    transition.start();
    return () => transition.stop();
  }, [enabled, motion, progress]);

  const animatedStyle = useMemo(() => {
    if (!enabled) return style;
    const delta = direction === "back" ? -1 : 1;
    const translate = progress.interpolate({
      inputRange: [0, 1],
      outputRange: [motion.distance * delta, 0],
    });
    return [
      style,
      {
        opacity: progress.interpolate({
          inputRange: [0, 1],
          outputRange: [motion.startOpacity, 1],
        }),
        transform: motion.vertical ? [{ translateY: translate }] : [{ translateX: translate }],
      },
    ];
  }, [direction, enabled, motion, progress, style]);
  return (
    <Animated.View testID={testID} style={animatedStyle}>
      {children}
    </Animated.View>
  );
}

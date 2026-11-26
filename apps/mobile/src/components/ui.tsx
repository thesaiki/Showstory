import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useColorScheme, type TextInputProps, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/** Design tokens, light and dark. */
const light = {
  bg: "#F6F5F2",
  card: "#FFFFFF",
  text: "#1B1F24",
  muted: "#5E6670",
  border: "#E1DED7",
  brand: "#1F5E4B",
  brandText: "#FFFFFF",
  danger: "#B3261E",
  dangerBg: "#FBEAE9",
  warn: "#8A5A00",
  warnBg: "#FFF4DB",
  ok: "#1F6B3A",
  okBg: "#E5F3EA",
  chip: "#EFEDE8",
};
const dark: typeof light = {
  bg: "#111416",
  card: "#1A1F23",
  text: "#ECEFF1",
  muted: "#A3ADB5",
  border: "#2C3338",
  brand: "#5FB89B",
  brandText: "#0C1A15",
  danger: "#FF8A80",
  dangerBg: "#3A1E1C",
  warn: "#F6C66B",
  warnBg: "#3A2E14",
  ok: "#8BD3A5",
  okBg: "#183224",
  chip: "#252B30",
};
export type Theme = typeof light;
export const useTheme = (): Theme => (useColorScheme() === "dark" ? dark : light);

export function Screen({ children, scroll = true }: { children: ReactNode; scroll?: boolean }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const inner = <View style={{ width: "100%", maxWidth: 960, alignSelf: "center", padding: 16, paddingBottom: 16 + insets.bottom, gap: 12 }}>{children}</View>;
  return scroll ? (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} keyboardShouldPersistTaps="handled">
      {inner}
    </ScrollView>
  ) : (
    <View style={{ flex: 1, backgroundColor: t.bg }}>{inner}</View>
  );
}

export function H1({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <Text style={{ fontSize: 24, fontWeight: "700", color: t.text }} accessibilityRole="header">{children}</Text>;
}
export function H2({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <Text style={{ fontSize: 17, fontWeight: "600", color: t.text, marginTop: 8 }} accessibilityRole="header">{children}</Text>;
}
export function P({ children, muted, style }: { children: ReactNode; muted?: boolean; style?: object }) {
  const t = useTheme();
  return <Text style={[{ fontSize: 15, lineHeight: 21, color: muted ? t.muted : t.text }, style]}>{children}</Text>;
}

export function Card({ children, style, onPress, label }: { children: ReactNode; style?: ViewStyle; onPress?: () => void; label?: string }) {
  const t = useTheme();
  const s = [{ backgroundColor: t.card, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border, padding: 14, gap: 6 }, style];
  return onPress ? (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => [s, pressed && { opacity: 0.85 }]}>
      {children}
    </Pressable>
  ) : (
    <View style={s}>{children}</View>
  );
}

export function Button({ title, onPress, kind = "primary", busy, disabled, compact }: { title: string; onPress: () => void; kind?: "primary" | "secondary" | "danger"; busy?: boolean; disabled?: boolean; compact?: boolean }) {
  const t = useTheme();
  const bg = kind === "primary" ? t.brand : kind === "danger" ? t.dangerBg : t.chip;
  const fg = kind === "primary" ? t.brandText : kind === "danger" ? t.danger : t.text;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy, busy }}
      style={({ pressed }) => ({ backgroundColor: bg, minHeight: compact ? 36 : 48, paddingHorizontal: 16, borderRadius: 10, alignItems: "center", justifyContent: "center", opacity: disabled ? 0.5 : pressed ? 0.85 : 1 })}
    >
      {busy ? <ActivityIndicator color={fg} /> : <Text style={{ color: fg, fontSize: 16, fontWeight: "600" }}>{title}</Text>}
    </Pressable>
  );
}

export function Field(props: TextInputProps & { label: string }) {
  const t = useTheme();
  const { label, style, ...rest } = props;
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: t.muted, fontSize: 13, fontWeight: "600" }}>{label}</Text>
      <TextInput
        placeholderTextColor={t.muted}
        accessibilityLabel={label}
        style={[{ backgroundColor: t.card, color: t.text, borderColor: t.border, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, minHeight: 46 }, style]}
        {...rest}
      />
    </View>
  );
}

export function Chip({ label, selected, onPress, tone }: { label: string; selected?: boolean; onPress?: () => void; tone?: "ok" | "danger" | "warn" }) {
  const t = useTheme();
  const toneBg = tone === "ok" ? t.okBg : tone === "danger" ? t.dangerBg : tone === "warn" ? t.warnBg : t.chip;
  const toneFg = tone === "ok" ? t.ok : tone === "danger" ? t.danger : tone === "warn" ? t.warn : t.text;
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? "button" : "text"}
      accessibilityState={{ selected }}
      style={{ backgroundColor: selected ? t.brand : toneBg, borderRadius: 999, paddingHorizontal: 12, minHeight: onPress ? 40 : 26, justifyContent: "center" }}
    >
      <Text style={{ color: selected ? t.brandText : toneFg, fontSize: 14, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

export function Row({ children, wrap, gap = 8 }: { children: ReactNode; wrap?: boolean; gap?: number }) {
  return <View style={{ flexDirection: "row", alignItems: "center", flexWrap: wrap ? "wrap" : "nowrap", gap }}>{children}</View>;
}

export function Banner({ text, tone = "warn", onDismiss }: { text: string; tone?: "warn" | "danger" | "ok"; onDismiss?: () => void }) {
  const t = useTheme();
  const bg = tone === "ok" ? t.okBg : tone === "danger" ? t.dangerBg : t.warnBg;
  const fg = tone === "ok" ? t.ok : tone === "danger" ? t.danger : t.warn;
  return (
    <Pressable onPress={onDismiss} disabled={!onDismiss} style={{ backgroundColor: bg, borderRadius: 10, padding: 12 }} accessibilityRole="alert">
      <Text style={{ color: fg, fontSize: 14 }}>{text}</Text>
    </Pressable>
  );
}

export function SyncStatus({ online, pending }: { online: boolean | null; pending: number }) {
  if (online === null) return null;
  if (!online) return <Banner text={pending ? `Offline. ${pending} change(s) saved on this device and will send when you're back in signal.` : "Offline. Showing saved data."} />;
  if (pending) return <Banner text={`Sending ${pending} change(s)…`} tone="ok" />;
  return null;
}

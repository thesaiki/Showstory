import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { ActivityIndicator, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AuthProvider, useAuth } from "../lib/auth";
import { useTheme } from "../components/ui";

function Nav() {
  const { ready, userId } = useAuth();
  const t = useTheme();
  if (!ready)
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: t.bg }}>
        <ActivityIndicator color={t.brand} />
      </View>
    );
  return (
    <Stack screenOptions={{ headerStyle: { backgroundColor: t.card }, headerTintColor: t.text, contentStyle: { backgroundColor: t.bg } }}>
      <Stack.Protected guard={!!userId} redirectTo="/sign-in">
        <Stack.Screen name="index" options={{ title: "Stories" }} />
        <Stack.Screen name="story/[id]/index" options={{ title: "Story" }} />
        <Stack.Screen name="story/[id]/add-listing" options={{ title: "Add a listing" }} />
        <Stack.Screen name="story/[id]/criteria" options={{ title: "Must-haves & good-to-haves" }} />
        <Stack.Screen name="story/[id]/ranking" options={{ title: "Ranking" }} />
        <Stack.Screen name="story/[id]/day" options={{ title: "Showing day" }} />
        <Stack.Screen name="capture/[showingId]" options={{ title: "Capture" }} />
        <Stack.Screen name="invite/[token]" options={{ title: "Join story" }} />
      </Stack.Protected>
      <Stack.Screen name="sign-in" options={{ title: "Sign in", headerShown: false }} />
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <StatusBar style="auto" />
        <Nav />
      </AuthProvider>
    </SafeAreaProvider>
  );
}

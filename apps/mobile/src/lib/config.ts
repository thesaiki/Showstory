/** API base URL. Set EXPO_PUBLIC_API_URL per build channel (staging / production). */
export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:3000").replace(/\/$/, "");

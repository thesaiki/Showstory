/**
 * API base URL. Set EXPO_PUBLIC_API_URL per build channel (staging / production).
 * "same-origin" means the web app is served by the API itself (staging), so calls use
 * relative paths like /v1/stories.
 */
const raw = process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:3000";
export const API_URL = raw === "same-origin" ? "" : raw.replace(/\/$/, "");

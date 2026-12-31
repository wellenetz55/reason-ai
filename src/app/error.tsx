"use client";
import { ErrorScreen } from "@/components/ErrorScreen";

/** サインイン画面・管理画面などのエラー表示（お客様の画面は (app)/error.tsx） */
export default function RootError({ error }: { error: unknown }) {
  return <main className="flex-1 px-6 py-14"><ErrorScreen error={error} /></main>;
}

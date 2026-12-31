"use client";
import { ErrorScreen } from "@/components/ErrorScreen";

/** お客様の画面のエラー表示。左メニューは残り、本文の場所にだけ出る */
export default function AppError({ error }: { error: unknown }) {
  return <ErrorScreen error={error} />;
}

"use client";
import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { prepareUpload, finishUpload } from "@/app/(app)/step0/actions";
import { FilePicker } from "@/components/FilePicker";
import { q } from "@/lib/limits";

class Known extends Error {}

/** STEP 0 の資料アップロード。ブラウザから保管場所へ直接送る（25MBまで） */
export function DirectUploadForm({ disabled, kindSelect, accept }: { disabled: boolean; kindSelect: ReactNode; accept: string }) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "sending" | "done">("idle");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(""); // 登録できた資料の名前
  const [resetKey, setResetKey] = useState(0);
  return (
    <form
      data-no-busy="1"
      className="space-y-3"
      // 次のファイルを選んだら、前の結果の文を消す（残すと、選んだだけのファイルが「登録しました」と見える）
      onChange={() => { setError(""); setState((v) => (v === "done" ? "idle" : v)); }}
      onSubmit={async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const form = e.currentTarget;
        const fd = new FormData(form);
        const file = fd.get("file");
        if (!(file instanceof File) || !file.name) { setError("ファイルを選んでください。"); return; }
        if (file.size === 0) { setError("選んだファイルの中身が空でした。ファイルを開いて中身があるか確かめてから、もう一度選んでください。"); return; }
        setError("");
        setState("sending");
        try {
          const prep = await prepareUpload({ name: file.name, size: file.size, type: file.type });
          if (!prep?.ok) throw new Known(prep?.error ?? "登録できませんでした。");
          const { error: upErr } = await createClient().storage.from("company-docs").uploadToSignedUrl(prep.path, prep.token, file, { contentType: file.type });
          if (upErr) throw new Known("送れませんでした。通信を確かめて、もう一度お試しください。");
          const done = new FormData();
          done.set("path", prep.path);
          done.set("title", String(fd.get("title") || ""));
          done.set("kind", String(fd.get("kind") || "other"));
          done.set("file_name", file.name);
          done.set("file_type", file.type);
          done.set("file_size", String(file.size));
          const fin = await finishUpload(done);
          if (!fin?.ok) throw new Known(fin?.error ?? "登録できませんでした。");
          const name = String(fd.get("title") || "").trim() || file.name;
          setSaved(name.length > 40 ? `${q(name, 40)}…` : name);
          form.reset();
          setResetKey((k) => k + 1);
          setState("done");
          router.refresh();
        } catch (err) {
          setError(err instanceof Known ? err.message : "登録できませんでした。通信を確かめて、もう一度お試しください。");
          setState("idle");
        }
      }}
    >
      <FilePicker key={resetKey} name="file" accept={accept} hint="PDF・画像（PNG/JPG）・テキスト。1ファイル25MBまで。Word・Excel・PowerPoint は、PDFにしてから上げてください。画像は保管のみで、AIは文字を読みません" />
      <input name="title" placeholder="名前（空ならファイル名）" className="block w-full border-b hairline py-2 text-sm" />
      {kindSelect}
      <button className="btn-primary block" type="submit" disabled={disabled || state === "sending"}>{state === "sending" ? "送っています…" : "上げる"}</button>
      {error && <p role="alert" className="rounded-[var(--radius)] border border-warm bg-warm-soft px-4 py-3 text-[13px] leading-relaxed break-words">{error}</p>}
      {state === "done" && !error && <p role="status" className="rounded-[var(--radius)] bg-navy-soft px-4 py-3 text-[13px] leading-relaxed break-words">ファイルを登録しました：{saved}<a href="#docs" className="ml-2 underline underline-offset-4 whitespace-nowrap">登録した資料を見る</a></p>}
    </form>
  );
}

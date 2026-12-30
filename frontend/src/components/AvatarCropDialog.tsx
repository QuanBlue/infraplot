import { type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent, useEffect, useRef, useState } from "react";
import { api, flushDeletes } from "../api/client";
import type { AvatarCrop, AvatarMeta } from "../api/types";
import { useT } from "../lib/i18n";
import { toast } from "./toast";
import { Button, Dialog, ErrorMessage } from "./ui";

const VIEW = 240;
const OUT = 256;
const MAX_BYTES = 5 * 1024 * 1024;

function clampOffset(offset: number, displaySize: number) {
  const max = Math.max(0, (displaySize - VIEW) / 2);
  return Math.min(max, Math.max(-max, offset));
}

export function AvatarCropDialog({
  basePath = "/auth/avatar",
  onClose,
  onSaved,
}: {
  basePath?: string;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const t = useT();
  const [src, setSrc] = useState<string | null>(null);
  const [newFile, setNewFile] = useState<File | null>(null);
  const [hasExisting, setHasExisting] = useState(false);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [crop, setCrop] = useState<AvatarCrop>({ zoom: 1, x: 0, y: 0 });
  const [originalCrop, setOriginalCrop] = useState(crop);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const drag = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const blobUrl = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    void api<AvatarMeta>("GET", `${basePath}/meta`)
      .then((meta) => {
        if (!active) return;
        if (meta.has_avatar) {
          setHasExisting(true);
          setSrc(`/api/v1${basePath}/original?t=${Date.now()}`);
          if (meta.crop) { setCrop(meta.crop); setOriginalCrop(meta.crop); }
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (blobUrl.current) URL.revokeObjectURL(blobUrl.current);
    };
  }, [basePath]);

  const baseScale = natural ? Math.max(VIEW / natural.w, VIEW / natural.h) : 1;
  const dispW = natural ? natural.w * baseScale * crop.zoom : VIEW;
  const dispH = natural ? natural.h * baseScale * crop.zoom : VIEW;

  const setZoom = (nextZoom: number) => {
    const z = Math.min(4, Math.max(1, Number(nextZoom.toFixed(2))));
    const w = natural ? natural.w * baseScale * z : VIEW;
    const h = natural ? natural.h * baseScale * z : VIEW;
    setCrop((prev) => ({ zoom: z, x: clampOffset(prev.x, w), y: clampOffset(prev.y, h) }));
  };

  const onFile = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (file.size > MAX_BYTES) {
      setError(t("Ảnh tối đa 5 MB.", "Image must be 5 MB or smaller."));
      return;
    }
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      setError(t("Chỉ hỗ trợ ảnh PNG, JPG, WebP hoặc GIF.", "Only PNG, JPG, WebP, or GIF images are supported."));
      return;
    }
    if (blobUrl.current) URL.revokeObjectURL(blobUrl.current);
    const url = URL.createObjectURL(file);
    blobUrl.current = url;
    setNewFile(file);
    setNatural(null);
    setCrop({ zoom: 1, x: 0, y: 0 });
    setSrc(url);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!natural) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { startX: event.clientX, startY: event.clientY, origX: crop.x, origY: crop.y };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (!active || !natural) return;
    const dx = event.clientX - active.startX;
    const dy = event.clientY - active.startY;
    const nextX = clampOffset(active.origX + dx, dispW);
    const nextY = clampOffset(active.origY + dy, dispH);
    setCrop((prev) => ({ ...prev, x: nextX, y: nextY }));
  };

  const onPointerUp = () => {
    drag.current = null;
  };

  const onWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (!natural) return;
    event.preventDefault();
    setZoom(crop.zoom + (event.deltaY < 0 ? 0.12 : -0.12));
  };

  const save = async () => {
    const img = imgRef.current;
    if (!img || !natural) return;
    setBusy(true);
    setError(null);
    try {
      if (newFile) {
        await flushDeletes();
        const res = await fetch(`/api/v1${basePath}/original`, {
          method: "PUT",
          credentials: "same-origin",
          body: newFile,
        });
        if (!res.ok) {
          const msg = await res.text().catch(() => "");
          throw new Error(msg || t("Không tải được ảnh gốc (tối đa 5 MB).", "Could not upload original image (max 5 MB)."));
        }
      }
      const canvas = document.createElement("canvas");
      canvas.width = OUT;
      canvas.height = OUT;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error(t("Trình duyệt không hỗ trợ cắt ảnh.", "Browser does not support image cropping."));
      const ratio = OUT / VIEW;
      const drawW = dispW * ratio;
      const drawH = dispH * ratio;
      const drawX = (OUT - drawW) / 2 + crop.x * ratio;
      const drawY = (OUT - drawH) / 2 + crop.y * ratio;
      ctx.drawImage(img, drawX, drawY, drawW, drawH);

      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error(t("Không tạo được ảnh cắt.", "Could not create cropped image."));
      const qs = new URLSearchParams({
        zoom: String(crop.zoom),
        x: String(Math.round(crop.x * 10) / 10),
        y: String(Math.round(crop.y * 10) / 10),
      });
      await flushDeletes();
      const res = await fetch(`/api/v1${basePath}/cropped?${qs}`, {
        method: "PUT",
        credentials: "same-origin",
        body: blob,
      });
      if (!res.ok) {
        const msg = await res.text().catch(() => "");
        throw new Error(msg || t("Không lưu được ảnh đại diện.", "Could not save avatar."));
      }
      await onSaved();
      toast(t("Đã cập nhật ảnh đại diện", "Avatar updated"));
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("Đã có lỗi xảy ra.", "Something went wrong."));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await api("DELETE", basePath);
      await onSaved();
      toast(t("Đã xóa ảnh đại diện", "Avatar removed"));
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("Không xóa được ảnh.", "Could not remove avatar."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog dirty={!!newFile || JSON.stringify(crop) !== JSON.stringify(originalCrop)} title={t("Ảnh đại diện", "Avatar")} onClose={onClose}>
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="sr-only"
        onChange={(event) => {
          onFile(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      <p className="text-muted">
        {t(
          "Tải ảnh tối đa 5 MB (PNG, JPG, WebP). Kéo để chọn vị trí và dùng thanh trượt để phóng to.",
          "Upload an image up to 5 MB (PNG, JPG, WebP). Drag to reposition and use the slider to zoom.",
        )}
      </p>
      {error && <ErrorMessage error={new Error(error)} />}

      <div className="flex flex-col items-center gap-3 py-1">
        {src ? (
          <>
            <div
              className="avatar-crop-stage"
              style={{ width: VIEW, height: VIEW }}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onWheel={onWheel}
            >
              <img
                ref={imgRef}
                src={src}
                alt={t("Xem trước ảnh đại diện", "Avatar preview")}
                draggable={false}
                onLoad={(event) => {
                  const { naturalWidth: w, naturalHeight: h } = event.currentTarget;
                  setNatural({ w, h });
                }}
                style={{
                  width: dispW,
                  height: dispH,
                  transform: `translate(${crop.x}px, ${crop.y}px)`,
                }}
              />
              <div className="avatar-crop-ring" aria-hidden="true" />
            </div>
            <label className="flex w-[240px] items-center gap-3 text-[12px] text-muted">
              <span>{t("Thu phóng", "Zoom")}</span>
              <input
                type="range"
                min={1}
                max={4}
                step={0.05}
                value={crop.zoom}
                onChange={(event) => setZoom(Number(event.target.value))}
                className="flex-1"
              />
              <span className="mono w-9 text-right">{crop.zoom.toFixed(1)}×</span>
            </label>
          </>
        ) : (
          <button type="button" className="avatar-dropzone" onClick={() => fileRef.current?.click()}>
            <b>{t("Chọn ảnh từ máy", "Choose image from device")}</b>
            <span className="text-muted">{t("PNG, JPG, WebP hoặc GIF · tối đa 5 MB", "PNG, JPG, WebP, or GIF · max 5 MB")}</span>
          </button>
        )}
      </div>

      <div className="cluster">
        <Button onClick={() => fileRef.current?.click()} disabled={busy}>
          {src ? t("Tải ảnh mới", "Upload new") : t("Chọn ảnh", "Choose image")}
        </Button>
        {hasExisting && (
          <Button variant="danger" onClick={remove} disabled={busy}>
            {t("Xóa ảnh", "Remove")}
          </Button>
        )}
        <div className="flex-1" />
        <Button onClick={onClose} disabled={busy}>
          {t("Hủy", "Cancel")}
        </Button>
        <Button variant="primary" onClick={save} disabled={busy || !natural}>
          {busy ? t("Đang lưu…", "Saving…") : t("Lưu ảnh", "Save")}
        </Button>
      </div>
    </Dialog>
  );
}

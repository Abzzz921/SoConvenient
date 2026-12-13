// R2 uploads. Public media (catalogue, listing and profile images) is served from /media/*.
// Everything else is private and served from /files/* only after an access check.
import { fileUrl } from "~/shared/format";
import { AppError, all, audit, bad, can, forbidden, notFound, one, randomToken, rateLimit, run, type Ctx } from "./core";

type Kind = "image" | "image_or_pdf";
const PURPOSES: Record<string, { visibility: "public" | "private"; kind: Kind; staffOnly?: boolean }> = {
  avatar: { visibility: "public", kind: "image" },
  listing: { visibility: "public", kind: "image" },
  product: { visibility: "public", kind: "image", staffOnly: true },
  document: { visibility: "private", kind: "image_or_pdf" },
  booking_photo: { visibility: "private", kind: "image" },
  evidence: { visibility: "private", kind: "image" },
  receipt: { visibility: "private", kind: "image_or_pdf" },
  proof: { visibility: "private", kind: "image" },
  substitution: { visibility: "private", kind: "image" },
  request: { visibility: "private", kind: "image_or_pdf" },
};
const MAX_BYTES = 8 * 1024 * 1024;

/** The R2 bucket, or null where file storage hasn't been connected to this deployment yet. */
export function storage(ctx: Ctx): R2Bucket | null {
  return (ctx.env as { BUCKET?: R2Bucket }).BUCKET ?? null;
}

/** File storage, failing closed with a truthful message when it isn't connected. */
export function requireStorage(ctx: Ctx): R2Bucket {
  const bucket = storage(ctx);
  if (!bucket) throw new AppError(503, "File uploads aren't available yet. Please try again later or contact support.");
  return bucket;
}

/** Identify the file from its leading bytes — the client-supplied type and name are never trusted. */
function sniff(bytes: Uint8Array): { type: string; ext: string } | null {
  const b = bytes;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: "image/jpeg", ext: "jpg" };
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { type: "image/png", ext: "png" };
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return { type: "image/webp", ext: "webp" };
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return { type: "application/pdf", ext: "pdf" };
  return null;
}

export async function handleUpload(ctx: Ctx, request: Request): Promise<{ key: string; url: string; filename: string }> {
  const user = ctx.user;
  if (!user) throw new AppError(401, "Please sign in to continue.");
  const bucket = requireStorage(ctx);
  await rateLimit(ctx, `upload:${user.id}`, 60, 3600);
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BYTES + 100_000) throw new AppError(413, "Files can be up to 8 MB.");
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw bad("The upload couldn't be read.");
  }
  const purpose = String(form.get("purpose") ?? "");
  const spec = PURPOSES[purpose];
  const file = form.get("file");
  if (!spec || !(file instanceof File)) throw bad("Choose a file to upload.");
  if (spec.staffOnly && !can(user, "catalogue")) throw forbidden();
  if (file.size === 0) throw bad("That file is empty.");
  if (file.size > MAX_BYTES) throw new AppError(413, "Files can be up to 8 MB.");
  const buffer = await file.arrayBuffer();
  const detected = sniff(new Uint8Array(buffer.slice(0, 16)));
  if (!detected || (spec.kind === "image" && detected.type === "application/pdf")) {
    throw bad(spec.kind === "image" ? "Upload a JPEG, PNG or WebP image." : "Upload a JPEG, PNG, WebP image or a PDF.");
  }
  const key = `${spec.visibility}/${purpose}/${user.id}/${randomToken(18)}.${detected.ext}`;
  await bucket.put(key, buffer, { httpMetadata: { contentType: detected.type } });
  const filename = file.name.replace(/[^\w.\- ]+/g, "_").slice(0, 100) || `upload.${detected.ext}`;
  await run(ctx.db, "INSERT INTO uploads (key, user_id, purpose, visibility, content_type, size, filename, created_at) VALUES (?,?,?,?,?,?,?,?)", key, user.id, purpose, spec.visibility, detected.type, file.size, filename, ctx.now);
  return { key, url: fileUrl(key), filename };
}

export { fileUrl };

interface UploadRow { key: string; user_id: string; purpose: string; visibility: string; content_type: string; filename: string | null; entity_type: string | null; entity_id: string | null }

async function mayRead(ctx: Ctx, up: UploadRow): Promise<boolean> {
  const user = ctx.user;
  if (!user) return false;
  if (up.user_id === user.id) return true;
  if (up.purpose === "document") return can(user, "applications");
  if (up.entity_type === "booking" && up.entity_id) {
    if (can(user, "bookings.view")) return true;
    if (await one(ctx.db, "SELECT 1 FROM bookings WHERE id = ? AND (customer_id = ? OR provider_id = ?)", up.entity_id, user.id, user.id)) return true;
    // Providers asked to quote or confirm need to see the job first. Evidence of finished work is never part of that.
    return up.purpose === "booking_photo" && Boolean(await one(ctx.db,
      `SELECT 1 FROM booking_offers o JOIN bookings b ON b.id = o.booking_id WHERE b.id = ? AND o.provider_id = ? AND b.provider_id IS NULL
       AND b.status IN ('matching','quote_requested','quoted') AND (o.status = 'accepted' OR (o.status = 'pending' AND o.expires_at > ?))`, up.entity_id, user.id, ctx.now));
  }
  if (up.entity_type === "order" && up.entity_id) {
    if (can(user, "orders.view")) return true;
    const o = await one<{ customer_id: string; driver_id: string | null }>(ctx.db, "SELECT customer_id, driver_id FROM orders WHERE id = ?", up.entity_id);
    if (!o) return false;
    if (o.driver_id === user.id) return true;
    return o.customer_id === user.id && up.purpose !== "receipt"; // the till receipt is an internal purchasing record
  }
  if (up.entity_type === "request" && up.entity_id) {
    if (can(user, "requests")) return true;
    return Boolean(await one(ctx.db, "SELECT 1 FROM custom_requests WHERE id = ? AND user_id = ?", up.entity_id, user.id));
  }
  return false;
}

export async function serveFile(ctx: Ctx, key: string): Promise<Response> {
  const up = await one<UploadRow>(ctx.db, "SELECT * FROM uploads WHERE key = ?", key);
  if (!up) throw notFound();
  const isPublic = up.visibility === "public";
  if (!isPublic && !(await mayRead(ctx, up))) throw notFound(); // 404, not 403: never confirm a private file exists
  const object = await storage(ctx)?.get(key);
  if (!object) throw notFound();
  await recordStaffView(ctx, up);
  return new Response(object.body, {
    headers: {
      "Content-Type": up.content_type,
      "Content-Length": String(object.size),
      // The original filename can name its owner, so only they and staff are given it.
      "Content-Disposition": `inline; filename="${(!isPublic && ctx.user && (up.user_id === ctx.user.id || can(ctx.user, "staff")) ? (up.filename ?? "file") : "file").replace(/"/g, "")}"`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "Cache-Control": isPublic ? "public, max-age=31536000, immutable" : "private, no-store",
      ...(isPublic ? {} : { "X-Robots-Tag": "noindex" }),
    },
  });
}

/**
 * Verification documents and till receipts are sensitive: when staff open one that isn't their own upload, the audit
 * log records who and which file. At most one entry per person and file each hour, so reloading an image doesn't flood it.
 */
async function recordStaffView(ctx: Ctx, up: UploadRow): Promise<void> {
  const user = ctx.user;
  if (!user || user.id === up.user_id || !can(user, "staff") || (up.purpose !== "document" && up.purpose !== "receipt")) return;
  const action = up.purpose === "document" ? "document.view" : "receipt.view";
  const recent = await one(ctx.db, "SELECT 1 FROM audit_log WHERE entity_type = 'file' AND entity_id = ? AND action = ? AND actor_id = ? AND created_at > ?", up.key, action, user.id, ctx.now - 3_600_000);
  if (recent) return;
  await audit(ctx, action, "file", up.key, null, { owner: up.user_id, [up.entity_type ?? "record"]: up.entity_id });
}

/**
 * Delete a file nothing points at any more. The row is detached first, so if the object delete fails
 * the scheduled orphan purge removes it later instead of leaving a file that is never cleaned up.
 */
export async function discardUpload(ctx: Ctx, key: string): Promise<void> {
  await run(ctx.db, "UPDATE uploads SET entity_type = NULL, entity_id = NULL WHERE key = ?", key);
  try {
    await requireStorage(ctx).delete(key);
    await run(ctx.db, "DELETE FROM uploads WHERE key = ? AND entity_id IS NULL", key);
  } catch (e) {
    console.error("upload discard deferred to the orphan purge", key, e instanceof Error ? e.message : e);
  }
}

/** Housekeeping: remove files that were uploaded but never attached to anything. */
export async function purgeOrphanUploads(ctx: Ctx): Promise<void> {
  const bucket = storage(ctx);
  if (!bucket) return;
  const stale = await all<{ key: string }>(ctx.db, "SELECT key FROM uploads WHERE entity_id IS NULL AND created_at < ? LIMIT 50", ctx.now - 86_400_000);
  for (const s of stale) {
    await bucket.delete(s.key);
    await run(ctx.db, "DELETE FROM uploads WHERE key = ? AND entity_id IS NULL", s.key);
  }
}

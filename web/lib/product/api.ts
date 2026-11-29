import {
  configured,
  publicConfig,
  db,
  identity,
  setting,
  storePhoto,
  deletePhoto,
  readPhoto,
} from "./backend";
import {
  observationInput,
  reviewInput,
  canReview,
  validObservationDate,
  photoMime,
  sanitizePhoto,
} from "./policy";
import { analyze } from "./vision";
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function fail(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}
function json(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
async function limited(id: string, action: string, max: number) {
  const hour = Math.floor(Date.now() / 3600000);
  const okay = await db("rpc/bc_rate_limit", "POST", {
    bucket: `${action}:${id}:${hour}`,
    maximum: max,
    expiry: new Date((hour + 2) * 3600000).toISOString(),
  });
  if (!okay) fail("Hourly limit reached. Please try again later.", 429);
}
async function readBoundedBytes(
  req: Request,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  if (Number(req.headers.get("content-length")) > maxBytes)
    fail("Request too large.", 413);
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  let bytes = new Uint8Array(Math.min(maxBytes, 8192));
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const nextLength = length + value.byteLength;
      if (nextLength > maxBytes) {
        void reader.cancel().catch(() => {});
        fail("Request too large.", 413);
      }
      if (nextLength > bytes.length) {
        const expanded = new Uint8Array(
          Math.min(maxBytes, Math.max(nextLength, bytes.length * 2)),
        );
        expanded.set(bytes);
        bytes = expanded;
      }
      bytes.set(value, length);
      length = nextLength;
    }
  } finally {
    reader.releaseLock();
  }
  return bytes.subarray(0, length);
}
async function body(req: Request) {
  const bytes = await readBoundedBytes(req, 16000);
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    fail("Invalid request.");
  }
}
export async function productApi(req: Request): Promise<Response> {
  try {
    const url = new URL(req.url),
      path = url.pathname.replace(/^\/api\/v2\//, "");
    if (path === "config" && req.method === "GET") return json(publicConfig());
    if (!configured())
      fail(
        "Accounts and contributions will open after the new personal database is connected.",
        503,
      );
    if (req.method !== "GET" && req.headers.get("origin") !== url.origin)
      fail("Submit from the BinCheck website.", 403);
    const user = await identity(req);
    const admin =
      !!user &&
      canReview(
        user.email,
        !!user.email_confirmed_at,
        setting("ADMIN_EMAILS")
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean),
      );
    if (path === "session" && req.method === "GET")
      return json({
        user: user ? { id: user.id, email: user.email } : null,
        admin,
      });
    if (path === "facilities" && req.method === "GET") {
      const offset = Number(url.searchParams.get("offset") || 0);
      if (!Number.isInteger(offset) || offset < 0 || offset > 100000)
        fail("Invalid page.");
      const facilities = await db(
        `bc_facilities?select=*&order=id.asc&limit=500&offset=${offset}`,
      );
      return json({
        facilities,
        nextOffset: facilities.length === 500 ? offset + 500 : null,
      });
    }
    if (path.startsWith("history/") && req.method === "GET") {
      const id = path.slice(8);
      if (!uuid.test(id)) fail("Facility not found.", 404);
      return json({
        history: await db(
          `bc_observations?facility_id=eq.${id}&state=eq.approved&select=id,report_type,note,photo_id,observed_at,reviewed_at&order=observed_at.desc&limit=100`,
        ),
      });
    }
    if (path.startsWith("photos/") && req.method === "GET") {
      const id = path.slice(7);
      if (!uuid.test(id)) fail("Photo not found.", 404);
      const rows = await db(
        `bc_photos?id=eq.${id}&select=object_key,content_type,owner_id`,
      );
      const photo = rows[0];
      if (!photo) fail("Photo not found.", 404);
      const approved = await db(
        `bc_observations?photo_id=eq.${id}&state=eq.approved&select=id&limit=1`,
      );
      if (!approved.length && !admin && photo.owner_id !== user?.id)
        fail("This evidence is private.", 403);
      const response = await readPhoto(photo.object_key);
      if (!response.ok) fail("Photo unavailable.", 404);
      return new Response(response.body, {
        headers: {
          "Content-Type": photo.content_type,
          "Cache-Control": approved.length ? "private, max-age=60" : "no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'",
        },
      });
    }
    if (!user) fail("Sign in with a verified email to contribute.", 401);
    if (path === "mine" && req.method === "GET")
      return json({
        observations: await db(
          `bc_observations?owner_id=eq.${user.id}&order=created_at.desc&limit=100`,
        ),
      });
    if (path === "upload" && req.method === "POST") {
      const contentType = req.headers.get("content-type") || "";
      if (!/^multipart\/form-data(?:\s*;|$)/i.test(contentType))
        fail("Submit the photo as multipart form data.");
      await limited(user.id, "upload", 10);
      await limited("global", "upload_global", 200);
      const boundedBytes = await readBoundedBytes(req, 5_250_000);
      const form = await new Response(boundedBytes, {
        headers: { "content-type": contentType },
      })
        .formData()
        .catch(() => fail("Invalid photo upload."));
      if (form.get("consent") !== "true")
        fail("Confirm the photo terms before uploading.");
      const file = form.get("photo");
      if (!(file instanceof File) || file.size < 1 || file.size > 5000000)
        fail("Choose a JPG, PNG or WebP under 5 MB.");
      const bytes = new Uint8Array(await file.arrayBuffer()),
        mime = photoMime(bytes);
      const sanitized = mime && sanitizePhoto(bytes, mime);
      if (!mime || !sanitized) fail("Unsupported or invalid image.");
      const shouldAnalyze = form.get("analyze") === "true";
      if (shouldAnalyze) await limited("global", "ai_global", 60);
      const id = crypto.randomUUID(),
        key = `${user.id}/${id}`;
      const assessment = shouldAnalyze
        ? await analyze(sanitized, mime)
        : {
            category: "unclear",
            evidence: ["Submitted for human review without AI."],
            needsReview: true,
            available: false,
          };
      await storePhoto(key, sanitized, mime);
      try {
        await db("bc_photos", "POST", {
          id,
          owner_id: user.id,
          object_key: key,
          content_type: mime,
          assessment,
        });
      } catch (e) {
        await deletePhoto(key);
        throw e;
      }
      return json({ photoId: id, assessment }, 201);
    }
    if (path === "observations" && req.method === "POST") {
      await limited(user.id, "submit", 10);
      const input = observationInput.safeParse(await body(req));
      if (!input.success)
        fail(input.error.issues[0]?.message || "Check your submission.");
      const v = input.data;
      if (!validObservationDate(v.observedAt))
        fail("Choose an observation date within the past 90 days.");
      if ((v.reportType === "new") === !!v.facilityId)
        fail("Choose a facility for an update, or submit a new location.");
      const photos = await db(
        `bc_photos?id=eq.${v.photoId}&owner_id=eq.${user.id}&select=id`,
      );
      if (!photos.length) fail("Upload your own photo first.", 403);
      if (v.facilityId) {
        const f = await db(`bc_facilities?id=eq.${v.facilityId}&select=id`);
        if (!f.length) fail("Facility not found.", 404);
      }
      await db("bc_observations", "POST", {
        owner_id: user.id,
        facility_id: v.facilityId || null,
        photo_id: v.photoId,
        title: v.title,
        lat: v.lat,
        lng: v.lng,
        kind: v.kind,
        report_type: v.reportType,
        note: v.note,
        observed_at: v.observedAt,
      });
      return json({ state: "pending" }, 201);
    }
    if (path === "reviews") {
      if (!admin) fail("Administrator access required.", 403);
      if (req.method === "GET")
        return json({
          observations: await db(
            "bc_observations?state=eq.pending&select=*,photo:bc_photos(assessment),facility:bc_facilities(id,title,lat,lng,kind,status)&order=created_at.asc&limit=100",
          ),
        });
      if (req.method === "POST") {
        const result = reviewInput.safeParse(await body(req));
        if (!result.success)
          fail(
            "Provide a review decision and a note of at least 10 characters.",
          );
        if (result.data.decision === "approved" && !result.data.fieldChecked)
          fail("Confirm an independent field check before publishing.");
        if (result.data.decision === "approved") {
          const observations = await db(
            `bc_observations?id=eq.${result.data.id}&select=kind,report_type`,
          );
          if (
            observations[0]?.kind === "needs_identification" &&
            ["new", "present"].includes(observations[0]?.report_type)
          )
            fail(
              "A checked facility must have an identified cigarette receptacle. Reject this submission and request a clearer identification.",
            );
        }
        await db("rpc/bc_review", "POST", {
          observation_id: result.data.id,
          reviewer: user.id,
          decision: result.data.decision,
          review_message: result.data.note,
          field_checked: result.data.fieldChecked,
        });
        return json({ state: result.data.decision });
      }
    }
    fail("Not found.", 404);
  } catch (error) {
    const e = error as Error & { status?: number };
    return json(
      {
        error: e.status
          ? e.message
          : "Service temporarily unavailable. Please try again.",
      },
      e.status || 503,
    );
  }
}

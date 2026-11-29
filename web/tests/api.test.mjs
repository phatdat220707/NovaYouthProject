import test from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./bundle.mjs";
globalThis.__bincheckTestEnv = {
  SUPABASE_URL: " https://test.supabase.co/// ",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  ADMIN_EMAILS: "owner@example.com",
  MODEL_BASE_URL: "https://model.test",
  MODEL_NAME: "test-model",
  MODEL_API_KEY: "test-model-key",
};
const { productApi } = await loadModule("lib/product/api.ts");
const realFetch = globalThis.fetch;
const owner = "00000000-0000-4000-8000-000000000001";
const photo = "00000000-0000-4000-8000-000000000002";
const seen = [];
let user = null,
  approved = false,
  rateAllowed = true,
  authFailure = null;
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  seen.push({ url, ...init });
  if (url.endsWith("/auth/v1/user") && authFailure) {
    if (authFailure === "network") throw new TypeError("Fetch failed");
    return new Response(null, { status: authFailure });
  }
  if (url.endsWith("/auth/v1/user"))
    return Response.json(user || { error: "unauthorized" }, {
      status: user ? 200 : 401,
    });
  if (url.includes("rpc/bc_rate_limit")) return Response.json(rateAllowed);
  if (url.includes("/bc_photos?"))
    return Response.json([
      {
        owner_id: owner,
        object_key: owner + "/photo",
        content_type: "image/jpeg",
      },
    ]);
  if (url.includes("/bc_observations?photo_id="))
    return Response.json(approved ? [{ id: photo }] : []);
  if (url.includes("/bc_observations?") && url.includes("select=kind"))
    return Response.json([
      { kind: "bin_with_cigarette_tray", report_type: "new" },
    ]);
  if (url.includes("/storage/v1/"))
    return new Response(new Uint8Array([255, 216, 255]));
  if (url === "https://model.test/chat/completions")
    return Response.json({
      choices: [
        { message: { content: '{"category":"unclear","evidence":[]}' } },
      ],
    });
  if (url.includes("/rest/v1/")) return Response.json([]);
  throw Error("Unexpected external request");
};
test.after(() => {
  globalThis.fetch = realFetch;
});
function req(
  path,
  method = "GET",
  data,
  token = false,
  origin = "https://bincheck.test",
) {
  return new Request("https://bincheck.test/api/v2/" + path, {
    method,
    headers: {
      ...(token ? { Authorization: "Bearer test_token" } : {}),
      ...(method !== "GET"
        ? { Origin: origin, "Content-Type": "application/json" }
        : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
}
function verified(email = "member@example.com") {
  user = {
    id: owner,
    email,
    email_confirmed_at: "2026-11-01T00:00:00Z",
    user_metadata: { admin: true },
  };
}
test("public configuration contains no service secret or administrator list", async () => {
  const r = await productApi(req("config"));
  const data = await r.json();
  assert.equal(data.ready, true);
  assert.equal(data.url, "https://test.supabase.co");
  assert.equal(data.key, "sb_publishable_test");
  assert.ok(!JSON.stringify(data).includes("sb_secret"));
  assert.ok(!JSON.stringify(data).includes("owner@example.com"));
});
test("public configuration hides a swapped secret and privileged JWT", async (t) => {
  const env = globalThis.__bincheckTestEnv;
  const original = env.SUPABASE_PUBLISHABLE_KEY;
  t.after(() => {
    env.SUPABASE_PUBLISHABLE_KEY = original;
  });
  const serviceJwt = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from('{"role":"service_role"}').toString("base64url")}.sig`;
  for (const key of [env.SUPABASE_SECRET_KEY, serviceJwt]) {
    env.SUPABASE_PUBLISHABLE_KEY = key;
    assert.deepEqual(await (await productApi(req("config"))).json(), {
      ready: false,
      url: "",
      key: "",
    });
  }
});
test("public configuration rejects an unrelated key and an authenticated JWT", async (t) => {
  const env = globalThis.__bincheckTestEnv;
  const original = env.SUPABASE_PUBLISHABLE_KEY;
  t.after(() => {
    env.SUPABASE_PUBLISHABLE_KEY = original;
  });
  const authenticatedJwt = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from('{"role":"authenticated"}').toString("base64url")}.sig`;
  for (const key of ["sk-unrelated-api-key", authenticatedJwt]) {
    env.SUPABASE_PUBLISHABLE_KEY = key;
    assert.deepEqual(await (await productApi(req("config"))).json(), {
      ready: false,
      url: "",
      key: "",
    });
  }
});
test("anonymous and unverified users cannot contribute", async () => {
  user = null;
  assert.equal(
    (await productApi(req("observations", "POST", {}, true))).status,
    401,
  );
  user = { id: owner, email: "owner@example.com" };
  assert.equal(
    (await productApi(req("reviews", "GET", undefined, true))).status,
    401,
  );
});
test("a contributor cannot review even with forged admin metadata", async () => {
  verified();
  assert.equal(
    (await productApi(req("reviews", "GET", undefined, true))).status,
    403,
  );
});
test("administrator is checked on the server and cross-origin writes fail", async () => {
  verified("owner@example.com");
  seen.length = 0;
  assert.equal(
    (await productApi(req("reviews", "GET", undefined, true))).status,
    200,
  );
  assert.ok(
    seen.some(({ url }) =>
      url.includes(
        "state=eq.pending&select=*,photo:bc_photos(assessment),facility:bc_facilities(id,title,lat,lng,kind,status)",
      ),
    ),
  );
  assert.equal(
    (
      await productApi(
        req("reviews", "POST", {}, true, "https://attacker.test"),
      )
    ).status,
    403,
  );
});
test("approval requires an explicit field check and cannot execute RPC without it", async () => {
  verified("owner@example.com");
  seen.length = 0;
  const response = await productApi(
    req(
      "reviews",
      "POST",
      {
        id: photo,
        decision: "approved",
        note: "Photo alone is insufficient",
        fieldChecked: false,
      },
      true,
    ),
  );
  assert.equal(response.status, 400);
  assert.ok(!seen.some((v) => v.url.includes("rpc/bc_review")));
});
test("pending photos are private; approved photographs can be read publicly", async () => {
  user = null;
  approved = false;
  assert.equal((await productApi(req("photos/" + photo))).status, 403);
  approved = true;
  const r = await productApi(req("photos/" + photo));
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.equal(r.headers.get("cache-control"), "private, max-age=60");
  approved = false;
});
test("the owner can read pending evidence with no-store caching", async () => {
  verified();
  const r = await productApi(req("photos/" + photo, "GET", undefined, true));
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
});
test("public history only selects approved non-identifying fields", async () => {
  user = null;
  seen.length = 0;
  assert.equal((await productApi(req("history/" + photo))).status, 200);
  const query = seen.find((v) => v.url.includes("/bc_observations?")).url;
  assert.ok(query.includes("state=eq.approved"));
  assert.ok(!/owner_id|reviewer_id|review_note|select=\*/.test(query));
});
test("hourly limits reject the write before reading or storing its body", async () => {
  verified();
  rateAllowed = false;
  seen.length = 0;
  assert.equal(
    (await productApi(req("observations", "POST", {}, true))).status,
    429,
  );
  assert.ok(!seen.some((v) => v.url.includes("/bc_observations")));
  rateAllowed = true;
});
test("database pagination rejects invalid offsets", async () => {
  assert.equal((await productApi(req("facilities?offset=-1"))).status, 400);
  assert.equal((await productApi(req("facilities?offset=abc"))).status, 400);
  assert.equal((await productApi(req("facilities?offset=500"))).status, 200);
});
test("oversized streamed JSON without a Content-Length is rejected", async () => {
  verified();
  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      controller.enqueue(encoder.encode('{"note":"' + "x".repeat(8_500)));
      controller.enqueue(encoder.encode("x".repeat(8_500) + '"}'));
      controller.close();
    },
  });
  const request = new Request("https://bincheck.test/api/v2/observations", {
    method: "POST",
    headers: {
      Authorization: "Bearer test_token",
      Origin: "https://bincheck.test",
      "Content-Type": "application/json",
    },
    body: stream,
    duplex: "half",
  });
  assert.equal(request.headers.has("content-length"), false);
  assert.equal((await productApi(request)).status, 413);
});

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQCaj4DwADNAHc8SieSgAAAABJRU5ErkJggg==",
  "base64",
);
function uploadRequest(consent, analyze = false) {
  const textChunk = Buffer.from(
    "0000000f74455874436f6d6d656e74007072697661746540ec4767",
    "hex",
  );
  const source = Buffer.concat([
    png.subarray(0, 33),
    textChunk,
    png.subarray(33),
  ]);
  const form = new FormData();
  form.set("photo", new File([source], "evidence.png", { type: "image/png" }));
  form.set("analyze", String(analyze));
  if (consent !== undefined) form.set("consent", consent);
  return new Request("https://bincheck.test/api/v2/upload", {
    method: "POST",
    headers: {
      Authorization: "Bearer test_token",
      Origin: "https://bincheck.test",
    },
    body: form,
  });
}
test("multipart upload requires explicit photo consent before storage", async () => {
  verified();
  seen.length = 0;
  for (const consent of [undefined, "false"]) {
    const response = await productApi(uploadRequest(consent));
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: "Confirm the photo terms before uploading.",
    });
  }
  assert.ok(!seen.some((entry) => entry.url.includes("/storage/v1/")));
});
test("upload sends the sanitized PNG to both storage and AI with aggregate limits", async () => {
  verified();
  seen.length = 0;
  const response = await productApi(uploadRequest("true", true));
  assert.equal(response.status, 201);
  assert.equal((await response.json()).assessment.available, true);
  const storage = seen.find(
    ({ url, method }) => url.includes("/storage/v1/") && method === "POST",
  );
  assert.deepEqual(Buffer.from(storage.body), png);
  const model = seen.find(
    ({ url }) => url === "https://model.test/chat/completions",
  );
  assert.equal(
    JSON.parse(model.body).messages[1].content[1].image_url.url,
    `data:image/png;base64,${png.toString("base64")}`,
  );
  const limits = seen
    .filter(({ url }) => url.includes("rpc/bc_rate_limit"))
    .map(({ body }) => JSON.parse(body));
  assert.deepEqual(
    limits.map(({ bucket, maximum }) => [bucket.replace(/:\d+$/, ""), maximum]),
    [
      [`upload:${owner}`, 10],
      ["upload_global:global", 200],
      ["ai_global:global", 60],
    ],
  );
});
test("an Auth upstream failure returns 503", async (t) => {
  t.after(() => {
    authFailure = null;
  });
  for (const failure of [500, "network"]) {
    authFailure = failure;
    assert.equal(
      (await productApi(req("session", "GET", undefined, true))).status,
      503,
    );
  }
});

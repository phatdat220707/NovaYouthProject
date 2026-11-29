import test from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./bundle.mjs";
const p = await loadModule("lib/product/policy.ts");
test("review rights require a verified allowlisted email, never user metadata", () => {
  assert.equal(
    p.canReview("owner@example.com", true, ["owner@example.com"]),
    true,
  );
  assert.equal(
    p.canReview("OWNER@example.com", true, ["owner@example.com"]),
    true,
  );
  assert.equal(
    p.canReview("owner@example.com", false, ["owner@example.com"]),
    false,
  );
  assert.equal(
    p.canReview("someone@example.com", true, ["owner@example.com"]),
    false,
  );
});
test("date-only observations remain in Hong Kong and cannot drift into future UTC noon", () => {
  const now = Date.parse("2026-11-20T01:00:00Z");
  assert.equal(p.hongKongDate(now), "2026-11-20");
  assert.equal(
    p.hongKongDate(Date.parse("2026-11-19T17:00:00Z")),
    "2026-11-20",
  );
  assert.equal(
    p.validObservationDate(p.observationTimestamp("2026-11-20"), now),
    true,
  );
  assert.equal(p.validObservationDate("2026-11-21T00:00:00Z", now), false);
  assert.equal(p.validObservationDate("2026-01-01T00:00:00Z", now), false);
});
test("reject invalid coordinates, kinds and photo identifiers", () => {
  const data = {
    title: "Test facility",
    lat: 22.28,
    lng: 114.13,
    kind: "bin_with_cigarette_tray",
    reportType: "new",
    note: "A clear recent observation.",
    observedAt: new Date().toISOString(),
    photoId: "00000000-0000-4000-8000-000000000001",
  };
  assert.equal(p.observationInput.safeParse(data).success, true);
  for (const changed of [
    { lat: 0 },
    { lng: NaN },
    { kind: "smoking_zone" },
    { photoId: "../../private" },
  ])
    assert.equal(
      p.observationInput.safeParse({ ...data, ...changed }).success,
      false,
    );
});
test("image type is checked from bytes, not the supplied filename", () => {
  assert.equal(
    p.photoMime(new TextEncoder().encode('<svg onload="alert(1)">')),
    null,
  );
  assert.equal(p.photoMime(new Uint8Array([255, 216, 255, 224])), "image/jpeg");
  assert.equal(p.photoMime(Uint8Array.of(0xff, 0xd8)), null);
  assert.equal(p.photoMime(Uint8Array.of(0x89, 0x50, 0x4e, 0x47)), null);
  assert.equal(
    p.photoMime(new TextEncoder().encode("RIFF1234WEBP")),
    "image/webp",
  );
});
test("Supabase URLs require HTTPS or an explicit HTTP loopback host", () => {
  assert.equal(
    p.normalizeSupabaseUrl("  https://test.supabase.co///  "),
    "https://test.supabase.co",
  );
  assert.equal(
    p.normalizeSupabaseUrl("http://localhost:54321/"),
    "http://localhost:54321",
  );
  assert.equal(p.normalizeSupabaseUrl("http://127.0.0.1"), "http://127.0.0.1");
  for (const url of [
    "",
    "https://",
    "https:///host",
    "http://test.supabase.co",
    "http://localhost.evil.test",
    "http://localhost:65536",
    "https://user:pass@test.supabase.co",
    "https://test.supabase.co?key=value",
  ])
    assert.equal(p.normalizeSupabaseUrl(url), "", url);
});
test("publishable configuration rejects secret keys and privileged JWT roles", () => {
  const jwt = (role) =>
    `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role, name: "測試" })).toString("base64url")}.sig`;
  for (const key of [
    "",
    "  ",
    "legacy-secret",
    "sb_secret_test",
    "sk-unrelated-api-key",
    "opaque.invalid!payload.key",
    jwt("service_role"),
    jwt("supabase_admin"),
    jwt("authenticated"),
  ])
    assert.equal(p.isSafePublishableKey(key, "legacy-secret"), false);
  for (const key of ["sb_publishable_test", jwt("anon")])
    assert.equal(p.isSafePublishableKey(key, "legacy-secret"), true);
});
test("publishable configuration rejects unpadded privileged JWTs and malformed JWT-shaped keys", () => {
  const claims = Buffer.from('{"role":"service_role"}').toString("base64url");
  assert.notEqual(claims.length % 4, 0);
  const header = "eyJhbGciOiJIUzI1NiJ9";
  for (const key of [
    `${header}.${claims}.sig`,
    `${header}.!.sig`,
    `${header}.bm90LWpzb24.sig`,
    `${header}.bnVsbA.sig`,
    `${header}..sig`,
    header,
  ]) {
    assert.equal(p.isSafePublishableKey(key), false);
  }
});
test("JPEG drops EXIF and comments while preserving image segments and scan bytes", () => {
  const app0 = "ffd8ffe000044a46";
  const frame = "ffc0000b080001000101011100";
  const scan = "ffda0008010100003f0012ff0034ffd056ffd9";
  const jpeg = (data) => Buffer.from(data, "hex");
  const source = jpeg(
    app0 + "ffe10008457869660000" + frame + "fffe00047879" + scan,
  );
  assert.deepEqual(
    p.sanitizePhoto(source, "image/jpeg"),
    new Uint8Array(jpeg(app0 + frame + scan)),
  );
  assert.equal(p.sanitizePhoto(source.subarray(0, -2), "image/jpeg"), null);
  assert.equal(p.sanitizePhoto(jpeg(app0 + scan), "image/jpeg"), null);
  const largeFrame = "ffc2000b082710271001011100";
  assert.equal(
    p.sanitizePhoto(jpeg(app0 + largeFrame + scan), "image/jpeg"),
    null,
  );
});
test("PNG drops text and EXIF chunks and rejects malformed or oversized headers", () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQCaj4DwADNAHc8SieSgAAAABJRU5ErkJggg==",
    "base64",
  );
  const metadata = Buffer.from(
    "0000000f74455874436f6d6d656e74007072697661746540ec47670000000e6558496649492a00080000000000000000006fca5c47",
    "hex",
  );
  const source = Buffer.concat([
    png.subarray(0, 33),
    metadata,
    png.subarray(33),
  ]);
  assert.deepEqual(p.sanitizePhoto(source, "image/png"), new Uint8Array(png));
  assert.equal(p.sanitizePhoto(source.subarray(0, -1), "image/png"), null);
  assert.equal(p.sanitizePhoto(source.subarray(0, 33), "image/png"), null);
  const broken = Buffer.from(source);
  broken.writeUInt32BE(0xffffffff, 33);
  assert.equal(p.sanitizePhoto(broken, "image/png"), null);
  for (const [width, height] of [
    [0, 1],
    [10001, 1],
    [1, 10001],
    [10000, 4001],
  ]) {
    const bomb = Buffer.from(source);
    bomb.writeUInt32BE(width, 16);
    bomb.writeUInt32BE(height, 20);
    assert.equal(p.sanitizePhoto(bomb, "image/png"), null);
  }
});
test("WebP strips padded metadata, clears flags and checks RIFF and image headers", () => {
  const webp = (chunks) => {
    const result = Buffer.from("524946460000000057454250" + chunks, "hex");
    result.writeUInt32LE(result.length - 8, 4);
    return result;
  };
  const vp8x = "565038580a0000000c000000000000000000";
  const vp8l = "5650384c060000002f0000000000";
  const metadata = "45584946010000006100584d5020010000006200";
  const source = webp(vp8x + vp8l + metadata);
  assert.deepEqual(
    p.sanitizePhoto(source, "image/webp"),
    new Uint8Array(webp(vp8x.replace("0c", "00") + vp8l)),
  );
  assert.deepEqual(
    p.sanitizePhoto(webp(vp8l), "image/webp"),
    new Uint8Array(webp(vp8l)),
  );
  assert.equal(p.sanitizePhoto(source.subarray(0, -1), "image/webp"), null);
  assert.equal(p.sanitizePhoto(webp(vp8x), "image/webp"), null);
  const oversized = webp(vp8x + vp8l);
  oversized.writeUIntLE(10000, 24, 3);
  assert.equal(p.sanitizePhoto(oversized, "image/webp"), null);
});

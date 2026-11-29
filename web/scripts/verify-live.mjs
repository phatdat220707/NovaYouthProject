import { readFile } from "node:fs/promises";
import { parseArgs, parseEnv } from "node:util";

const personalProject = "https://rkeinzqdgrkydkdnwhxl.supabase.co";
const localWorker = "http://127.0.0.1:8787";
const securityHeaders = [
  "x-content-type-options",
  "referrer-policy",
  "x-frame-options",
  "permissions-policy",
];

function normalizeOrigin(value) {
  const input = value?.trim().replace(/\/+$/, "");
  if (!input || !/^https?:\/\//i.test(input) || /[@?#\\\s]/.test(input))
    return null;
  const url = URL.parse(input);
  if (!url || url.pathname !== "/") return null;
  if (url.protocol === "https:") return url.origin;
  const loopback = ["localhost", "127.0.0.1", "[::1]"];
  return url.protocol === "http:" && loopback.includes(url.hostname)
    ? url.origin
    : null;
}

function isLegacyAnonKey(key) {
  if (!/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(key))
    return false;
  try {
    const payload = Buffer.from(key.split(".")[1], "base64url").toString(
      "utf8",
    );
    return JSON.parse(payload)?.role === "anon";
  } catch {
    return false;
  }
}

async function readSettings() {
  const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } = process.env;
  let file = {};
  if (SUPABASE_URL === undefined || SUPABASE_PUBLISHABLE_KEY === undefined) {
    try {
      file = parseEnv(
        await readFile(new URL("../.dev.vars", import.meta.url), "utf8"),
      );
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return {
    url: normalizeOrigin(SUPABASE_URL ?? file.SUPABASE_URL),
    key: (
      SUPABASE_PUBLISHABLE_KEY ??
      file.SUPABASE_PUBLISHABLE_KEY ??
      ""
    ).trim(),
  };
}

function fail(label, reason) {
  console.error("FAIL %s (%s)", label, reason);
  process.exitCode = 1;
  return false;
}

async function check(
  label,
  origin,
  path,
  statuses,
  { validate, ...request } = {},
) {
  try {
    const response = await fetch(new URL(path, origin), {
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      ...request,
    });
    const { status } = response;
    if (!statuses.includes(status)) {
      await response.body?.cancel();
      return fail(label, "HTTP " + status + ", expected " + statuses.join("/"));
    }
    const issue = await validate?.(response);
    if (!response.bodyUsed) await response.body?.cancel();
    if (issue) return fail(label, issue);
    console.log("PASS %s (HTTP %d)", label, status);
    return true;
  } catch {
    // Fetch and JSON errors can contain request or response data.
    return fail(label, "request failed or response was unreadable");
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      "base-url": { type: "string", default: localWorker },
      "allow-any-project": { type: "boolean" },
    },
  });
  const base = normalizeOrigin(values["base-url"]);
  if (!base)
    return fail("Worker URL", "use an HTTPS origin or loopback HTTP origin");

  const { url, key } = await readSettings();
  if (!url)
    return fail("Supabase URL", "set SUPABASE_URL to a valid project origin");
  if (url !== personalProject && !values["allow-any-project"])
    return fail(
      "Supabase project guard",
      "expected the Personal Edition project",
    );

  const legacy = isLegacyAnonKey(key);
  if (!legacy && !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key))
    return fail(
      "Supabase key",
      "expected a publishable key or legacy anon JWT",
    );

  await check("GET /", base, "/", [200], {
    validate(response) {
      const missing = securityHeaders.filter(
        (name) => !response.headers.get(name)?.trim(),
      );
      if (missing.length) return "missing headers " + missing.join(", ");
    },
  });
  const configured = await check(
    "GET /api/v2/config",
    base,
    "/api/v2/config",
    [200],
    {
      async validate(response) {
        const body = await response.text();
        const data = JSON.parse(body);
        // Allow only three field names and two string values, including on the wire.
        // JSON.parse alone would silently discard duplicate fields.
        const strings = body.match(/"(?:[^"\\]|\\.)*"/g);
        if (
          !data ||
          Object.keys(data).length !== 3 ||
          data.ready !== true ||
          data.url !== url ||
          data.key !== key ||
          strings?.length !== 5
        )
          return "expected only ready, normalized project URL, and matching publishable key";
      },
    },
  );
  if (!configured) return; // Confirm the Worker targets the chosen project before probing it.

  await check("GET /api/v2/facilities", base, "/api/v2/facilities", [200], {
    async validate(response) {
      const data = await response.json();
      if (
        !Array.isArray(data?.facilities) ||
        (data.nextOffset !== null &&
          (!Number.isSafeInteger(data.nextOffset) || data.nextOffset < 0))
      )
        return "expected a facilities array and a nonnegative nextOffset or null";
    },
  });
  await check(
    "unauthenticated GET /api/v2/reviews",
    base,
    "/api/v2/reviews",
    [401],
  );
  // No credentials or submission body are sent with these POST probes.
  await check(
    "same-origin POST /api/v2/observations",
    base,
    "/api/v2/observations",
    [401],
    {
      method: "POST",
      headers: { Origin: base },
    },
  );
  const otherOrigin =
    base === "https://example.invalid"
      ? "https://other.example.invalid"
      : "https://example.invalid";
  await check(
    "cross-origin POST /api/v2/observations",
    base,
    "/api/v2/observations",
    [403],
    {
      method: "POST",
      headers: { Origin: otherOrigin },
    },
  );
  await check("retired GET /api/facilities", base, "/api/facilities", [410]);
  await check("retired POST /api/session", base, "/api/session", [410], {
    method: "POST",
  });

  const headers = { apikey: key };
  if (legacy) headers.Authorization = "Bearer " + key;
  await check(
    "anon SELECT bc_facilities",
    url,
    "/rest/v1/bc_facilities?select=*&limit=1",
    [200],
    {
      headers,
    },
  );
  for (const table of ["bc_observations", "bc_photos", "bc_limits"]) {
    await check(
      "anon SELECT " + table,
      url,
      "/rest/v1/" + table + "?select=*&limit=1",
      [401, 403],
      {
        headers,
      },
    );
  }

  // GET RPCs run in a read-only PostgREST transaction even if EXECUTE is misconfigured.
  const probeId = "00000000-0000-0000-0000-000000000000";
  const rpcs = {
    bc_review: {
      observation_id: probeId,
      reviewer: probeId,
      decision: "rejected",
      review_message: "Read-only verification probe",
      field_checked: "false",
    },
    bc_rate_limit: {
      bucket: "bincheck-verification",
      maximum: "1",
      expiry: "2099-01-01T00:00:00Z",
    },
  };
  for (const [name, args] of Object.entries(rpcs)) {
    const path = "/rest/v1/rpc/" + name + "?" + new URLSearchParams(args);
    await check("anon GET RPC " + name, url, path, [401, 403, 404], {
      headers,
    });
  }
  await check(
    "public Storage GET facility-evidence/nonexistent",
    url,
    "/storage/v1/object/public/facility-evidence/nonexistent",
    [400, 401, 403, 404],
    {
      async validate(response) {
        if (response.status === 401 || response.status === 403) return;

        const { error, message } = (await response.json()) ?? {};
        const details = [error, message].filter(
          (value) => typeof value === "string",
        );
        if (details.some((value) => /\bobject not found\b/i.test(value)))
          return "public endpoint reported Object not found";
        if (
          error !== "Bucket not found" &&
          !(
            typeof message === "string" && /\bbucket not found\b/i.test(message)
          )
        )
          return (
            "HTTP " + response.status + " without a Bucket not found error"
          );
      },
    },
  );
}

await main().catch(() => {
  fail(
    "verifier setup",
    "check .dev.vars and use [--base-url URL] [--allow-any-project]",
  );
});

"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  createClient,
  type SupabaseClient,
  type Session,
} from "@supabase/supabase-js";
import { CENTER, DEMO_FACILITIES, distance, formatDistance } from "@/lib/demo";
import {
  kindLabels,
  observationTimestamp,
  hongKongDate,
} from "@/lib/product/policy";
import "./product.css";

const verificationError =
  "This email link could not be verified. Open it in the browser that requested it, or request a new link.";

async function readApiJson<T>(
  response: Response,
  fallback: string,
): Promise<T> {
  const value: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = (value as { error?: unknown } | null)?.error;
    throw new Error(
      typeof message === "string" && message ? message : fallback,
    );
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(fallback);
  return value as T;
}

function cleanAuthCallback() {
  const url = new URL(window.location.href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  const authParams = [
    "code",
    "sb_flow_id",
    "error",
    "error_code",
    "error_description",
    "recovery",
    "access_token",
    "refresh_token",
    "expires_at",
    "expires_in",
    "token_type",
    "provider_token",
    "provider_refresh_token",
    "type",
  ];
  const authFragment = [
    "code",
    "error",
    "error_code",
    "error_description",
    "access_token",
    "refresh_token",
  ].some((key) => fragment.has(key));
  for (const key of authParams) {
    if (authFragment) fragment.delete(key);
    url.searchParams.delete(key);
  }
  if (authFragment) url.hash = fragment.toString();
  window.history.replaceState(window.history.state, "", url);
}

async function loadFacilities() {
  const records: Facility[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const response = await fetch(`/api/v2/facilities?offset=${offset}`);
    if (!response.ok) throw new Error("Locations unavailable");
    const page = (await response.json()) as {
      facilities: Facility[];
      nextOffset: number | null;
    };
    records.push(...page.facilities);
    offset = page.nextOffset;
  }
  return records;
}
type Facility = {
  id: string;
  title: string;
  lat: number;
  lng: number;
  kind: string;
  status: string;
  photo_id: string | null;
  note: string;
  checked_at: string;
};
type PublicHistory = {
  id: string;
  report_type: string;
  note: string;
  photo_id: string;
  observed_at: string;
  reviewed_at: string;
};
type ApiResult = {
  nextOffset?: number | null;
  observations: Observation[];
  facilities: Facility[];
  history: PublicHistory[];
  photoId: string;
  assessment: { category: string; evidence: string[] };
  user?: { id: string; email: string };
  admin?: boolean;
};
type Observation = {
  id: string;
  title: string;
  lat: number;
  lng: number;
  kind: string;
  report_type: string;
  note: string;
  state: string;
  photo_id: string;
  created_at: string;
  review_note?: string;
  observed_at: string;
  photo?: { assessment?: { category?: string; evidence?: string[] } } | null;
  facility?: Pick<
    Facility,
    "id" | "title" | "lat" | "lng" | "kind" | "status"
  > | null;
};
type MapInstance = {
  remove(): void;
  setView(p: number[], z: number): MapInstance;
};
type LayerGroup = {
  addTo(m: MapInstance): LayerGroup;
  remove(): void;
};
type Leaflet = {
  map(e: HTMLElement): MapInstance;
  tileLayer(url: string, options: unknown): { addTo(m: MapInstance): void };
  layerGroup(): LayerGroup;
  marker(
    p: number[],
    options?: unknown,
  ): { addTo(layer: LayerGroup): { on(event: string, f: () => void): void } };
  divIcon(options: unknown): unknown;
  circleMarker(p: number[], o: unknown): { addTo(layer: LayerGroup): void };
};

let leafletPromise: Promise<Leaflet> | undefined;
function loadLeaflet(): Promise<Leaflet> {
  const getLeaflet = () => (window as Window & { L?: Leaflet }).L;
  const loaded = getLeaflet();
  if (loaded) return Promise.resolve(loaded);
  leafletPromise ??= new Promise<Leaflet>((resolve, reject) => {
    const script = document.createElement("script");
    const failed = () => {
      script.remove();
      reject(new Error("Map unavailable. Use the location list."));
    };
    script.src = "/vendor/leaflet.js";
    script.onload = () => {
      const leaflet = getLeaflet();
      if (leaflet) resolve(leaflet);
      else failed();
    };
    script.onerror = failed;
    document.head.appendChild(script);
  }).catch((error) => {
    leafletPromise = undefined;
    throw error;
  });
  return leafletPromise;
}

function kindLabel(kind: string) {
  return kindLabels[kind as keyof typeof kindLabels] || kind;
}

export default function ProductApp() {
  const [view, setView] = useState("map"),
    [demo, setDemo] = useState(false),
    [facilities, setFacilities] = useState<Facility[]>([]),
    [selectedId, setSelectedId] = useState<string | null>(null),
    [query, setQuery] = useState(""),
    [origin, setOrigin] = useState<[number, number] | null>(null),
    [accuracy, setAccuracy] = useState(0);
  const [client, setClient] = useState<SupabaseClient | null>(null),
    [session, setSession] = useState<Session | null>(null),
    [reviewerId, setReviewerId] = useState(""),
    [ready, setReady] = useState(false),
    [loaded, setLoaded] = useState(false),
    [online, setOnline] = useState(true),
    [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [authLinkError, setAuthLinkError] = useState(""),
    [notice, setNotice] = useState("");
  const [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [authMode, setAuthMode] = useState("signin"),
    [recovery, setRecovery] = useState(false);
  const [historyRows, setHistoryRows] = useState<PublicHistory[]>([]),
    photoPreviewRef = useRef<HTMLImageElement>(null);
  const [rows, setRows] = useState<Observation[]>([]),
    [target, setTarget] = useState<Facility | null>(null),
    [photo, setPhoto] = useState<File | null>(null),
    [photoId, setPhotoId] = useState(""),
    [assessment, setAssessment] = useState<{
      category: string;
      evidence: string[];
    } | null>(null),
    [consent, setConsent] = useState(false),
    [reviewNote, setReviewNote] = useState(""),
    [fieldChecked, setFieldChecked] = useState(false);
  const mapEl = useRef<HTMLDivElement>(null),
    mapRef = useRef<MapInstance | null>(null);
  const [map, setMap] = useState<{
    instance: MapInstance;
    leaflet: Leaflet;
  } | null>(null);
  const [form, setForm] = useState({
    title: "",
    kind: "bin_with_cigarette_tray",
    lat: "",
    lng: "",
    note: "",
    reportType: "new",
    observedAt: hongKongDate(),
  });
  async function api(path: string, method = "GET", data?: unknown) {
    const token = (await client?.auth.getSession())?.data.session?.access_token;
    const response = await fetch(`/api/v2/${path}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(!(data instanceof FormData) && data
          ? { "Content-Type": "application/json" }
          : {}),
      },
      body:
        data instanceof FormData
          ? data
          : data
            ? JSON.stringify(data)
            : undefined,
    });
    return readApiJson<ApiResult>(
      response,
      "Request failed. Please try again.",
    );
  }
  async function run(label: string, action: () => Promise<void>) {
    setBusy(label);
    setError("");
    setAuthLinkError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  useEffect(() => {
    let active = true,
      unsubscribe = () => {};
    const url = new URL(window.location.href);
    const fragment = new URLSearchParams(url.hash.slice(1));
    const hasCode = url.searchParams.has("code") || fragment.has("code");
    const hasCallbackError = [url.searchParams, fragment].some(
      (params) => params.has("error") || params.has("error_description"),
    );
    if (hasCallbackError) {
      const detail =
        url.searchParams.get("error_description") ||
        fragment.get("error_description") ||
        url.searchParams.get("error") ||
        fragment.get("error");
      queueMicrotask(() => {
        if (!active) return;
        setAuthLinkError(
          detail ? `${verificationError} ${detail}` : verificationError,
        );
        cleanAuthCallback();
      });
    }
    fetch("/api/v2/config")
      .then((r) =>
        readApiJson<{ ready: boolean; url: string; key: string }>(
          r,
          "Could not load account configuration.",
        ),
      )
      .then(async (config) => {
        if (!active) return;
        setReady(!!config.ready);
        if (!config.ready) return;
        const auth = createClient(config.url, config.key, {
          auth: { flowType: "pkce", detectSessionInUrl: true },
        });
        setClient(auth);
        // The SDK performs the PKCE exchange once; getSession waits for initialization.
        const sub = auth.auth.onAuthStateChange((event, s) => {
          if (active) {
            setSession(s);
            if (event === "PASSWORD_RECOVERY" && s) {
              setRecovery(true);
              setView("account");
            }
            if (event === "SIGNED_OUT") {
              setRecovery(false);
              setReviewerId("");
            }
          }
        });
        unsubscribe = () => sub.data.subscription.unsubscribe();
        try {
          const { data, error } = await auth.auth.getSession();
          if (!active) return;
          if (error) throw error;
          setSession(data.session);
          if (hasCode && !data.session && !hasCallbackError)
            setAuthLinkError(verificationError);
        } catch {
          if (active && !hasCallbackError)
            setAuthLinkError(
              hasCode
                ? verificationError
                : "Could not load your account session.",
            );
        } finally {
          if (
            active &&
            !hasCallbackError &&
            (hasCode || url.searchParams.has("recovery"))
          )
            cleanAuthCallback();
        }
      })
      .catch(() => {
        if (active) {
          setError("Could not load account configuration.");
          try {
            const cached = JSON.parse(
              localStorage.getItem("bincheck-v2-public") || "[]",
            );
            if (Array.isArray(cached) && cached.length) {
              setFacilities(cached);
              setLoaded(true);
            }
          } catch {}
        }
      });
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  useEffect(() => {
    let active = true;
    if (!ready) return;
    loadFacilities()
      .then((data) => {
        if (active) {
          setFacilities(data);
          setLoaded(true);
          try {
            localStorage.setItem("bincheck-v2-public", JSON.stringify(data));
          } catch {}
        }
      })
      .catch(() => {
        if (active) {
          setLoaded(true);
          setError(
            "Could not refresh locations. Cached records may be out of date.",
          );
          try {
            setFacilities(
              JSON.parse(localStorage.getItem("bincheck-v2-public") || "[]"),
            );
          } catch {}
        }
      });
    return () => {
      active = false;
    };
  }, [ready, online]);
  useEffect(() => {
    if (!session) return;
    let active = true;
    fetch("/api/v2/session", {
      headers: { Authorization: `Bearer ${session.access_token}` },
    })
      .then((r) =>
        readApiJson<{ admin?: boolean }>(
          r,
          "Could not verify account permissions.",
        ),
      )
      .then((r) => {
        if (active) setReviewerId(r.admin === true ? session.user.id : "");
      })
      .catch(() => {
        if (active) {
          setReviewerId("");
          setError(
            "Could not verify account permissions. Try signing in again.",
          );
        }
      });
    return () => {
      active = false;
    };
  }, [session]);
  const admin = !!session && reviewerId === session.user.id;
  const displayed: Facility[] = useMemo(
    () =>
      demo
        ? DEMO_FACILITIES.map((f) => ({ ...f, checked_at: f.updated_at }))
        : facilities,
    [demo, facilities],
  );
  const selected = displayed.find((f) => f.id === selectedId) ?? null;
  const filtered = useMemo(
    () =>
      displayed
        .filter((f) => f.title.toLowerCase().includes(query.toLowerCase()))
        .sort((a, b) =>
          origin
            ? distance(...origin, a.lat, a.lng) -
              distance(...origin, b.lat, b.lng)
            : a.title.localeCompare(b.title),
        ),
    [displayed, origin, query],
  );
  useEffect(() => {
    const element = mapEl.current;
    if (view !== "map" || !element) return;
    let active = true;
    loadLeaflet()
      .then((leaflet) => {
        if (!active) return;
        const instance = leaflet.map(element).setView(CENTER, 15);
        mapRef.current = instance;
        leaflet
          .tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
            attribution:
              '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
            maxZoom: 19,
          })
          .addTo(instance);
        setMap({ instance, leaflet });
      })
      .catch(() => {
        if (active) setError("Map unavailable. Use the location list.");
      });
    return () => {
      active = false;
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, [view]);
  useEffect(() => {
    if (view !== "map" || !map || mapRef.current !== map.instance) return;
    const { instance, leaflet } = map;
    const markers = leaflet.layerGroup().addTo(instance);
    for (const facility of filtered) {
      const pin = document.createElement("span");
      pin.className = `pin ${facility.status}`;
      pin.textContent = "▥";
      leaflet
        .marker([facility.lat, facility.lng], {
          icon: leaflet.divIcon({
            className: "",
            html: pin,
            iconSize: [36, 42],
            iconAnchor: [18, 42],
          }),
        })
        .addTo(markers)
        .on("click", () => setSelectedId(facility.id));
    }
    return () => {
      markers.remove();
    };
  }, [view, map, filtered]);
  useEffect(() => {
    if (view !== "map" || !map || mapRef.current !== map.instance || !origin)
      return;
    const overlay = map.leaflet.layerGroup().addTo(map.instance);
    map.leaflet
      .circleMarker(origin, {
        radius: 8,
        color: "#fff",
        fillColor: "#2866c7",
        fillOpacity: 1,
        weight: 3,
      })
      .addTo(overlay);
    return () => {
      overlay.remove();
    };
  }, [view, map, origin]);
  function gps() {
    if (!navigator.geolocation) {
      setError("Device location unavailable.");
      return;
    }
    setBusy("Locating…");
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setBusy("");
        setOrigin([p.coords.latitude, p.coords.longitude]);
        setAccuracy(p.coords.accuracy);
        setForm((v) => ({
          ...v,
          lat: String(p.coords.latitude),
          lng: String(p.coords.longitude),
        }));
        if (
          p.coords.latitude < 22.14 ||
          p.coords.latitude > 22.58 ||
          p.coords.longitude < 113.82 ||
          p.coords.longitude > 114.45
        )
          setNotice(
            "Your device location is outside Hong Kong. Contributions require Hong Kong facility coordinates.",
          );
      },
      () => {
        setBusy("");
        setError(
          "Location permission was denied or unavailable. Enter facility coordinates manually.",
        );
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
    );
  }
  function contribute(f?: Facility) {
    setDemo(false);
    setTarget(f || null);
    setPhoto(null);
    setPhotoId("");
    setAssessment(null);
    setConsent(false);
    setForm({
      title: f?.title || "",
      kind: f?.kind || "bin_with_cigarette_tray",
      lat: f ? String(f.lat) : "",
      lng: f ? String(f.lng) : "",
      note: "",
      reportType: f ? "present" : "new",
      observedAt: hongKongDate(),
    });
    setView(session ? "contribute" : "account");
  }
  async function loadRows(review = false) {
    const result = await api(review ? "reviews" : "mine");
    setRows(result.observations);
    setReviewNote("");
    setFieldChecked(false);
    setView(review ? "review" : "mine");
  }
  async function refreshReviews() {
    const results = await Promise.allSettled([
      api("reviews").then((result) => {
        setRows(result.observations);
        setReviewNote("");
        setFieldChecked(false);
      }),
      loadFacilities().then(setFacilities),
    ]);
    if (results.some((result) => result.status === "rejected"))
      throw new Error(
        "Could not refresh the review queue or map. Click Refresh.",
      );
  }
  async function saveReview(id: string, decision: "approved" | "rejected") {
    await api("reviews", "POST", {
      id,
      decision,
      note: reviewNote,
      fieldChecked: decision === "approved" && fieldChecked,
    });
    setRows((current) => current.filter((row) => row.id !== id));
    setReviewNote("");
    setFieldChecked(false);
    setNotice("Decision saved.");
    try {
      await refreshReviews();
    } catch {
      setError(
        "Decision saved, but the view could not refresh. Click Refresh.",
      );
    }
  }
  async function upload(analyze: boolean) {
    if (!photo || !consent)
      throw new Error("Choose a photo and confirm the photo terms.");
    const data = new FormData();
    data.append("photo", photo);
    data.append("consent", String(consent));
    data.append("analyze", String(analyze));
    const result = await api("upload", "POST", data);
    setPhotoId(result.photoId);
    setAssessment(result.assessment);
  }
  async function choose(file: File) {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type))
      throw new Error("Choose a JPG, PNG or WebP photo.");
    if (file.size > 5000000) throw new Error("Choose a photo under 5 MB.");
    const bitmap = await createImageBitmap(file);
    if (bitmap.width * bitmap.height > 40_000_000) {
      bitmap.close();
      throw new Error("Image dimensions are too large.");
    }
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height)),
      canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas
      .getContext("2d")!
      .drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (b) =>
          b ? resolve(b) : reject(new Error("Image could not be processed.")),
        "image/jpeg",
        0.85,
      ),
    );
    setPhoto(new File([blob], "facility.jpg", { type: "image/jpeg" }));
    setPhotoId("");
    setAssessment(null);
  }
  async function authenticate() {
    if (!client) throw new Error("Accounts are not connected yet.");
    if (recovery) {
      const r = await client.auth.updateUser({ password });
      if (r.error) throw r.error;
      setRecovery(false);
      history.replaceState(null, "", window.location.pathname);
      setPassword("");
      setNotice("Password updated.");
      return;
    }
    if (authMode === "signup") {
      const r = await client.auth.signUp({
        email,
        password,
        options: { emailRedirectTo: window.location.origin },
      });
      if (r.error) throw r.error;
      if (r.data.session) {
        await client.auth.signOut();
        throw new Error(
          "Email confirmation must be enabled before accounts can contribute. Contact the administrator.",
        );
      }
      setNotice("Check your email to verify your account, then sign in.");
    } else if (authMode === "reset") {
      const r = await client.auth.resetPasswordForEmail(email, {
        redirectTo: window.location.origin + "/?recovery=1",
      });
      if (r.error) throw r.error;
      setNotice(
        "If the address is registered, a reset link will arrive by email.",
      );
    } else {
      const r = await client.auth.signInWithPassword({ email, password });
      if (r.error) throw r.error;
      setNotice("Signed in. You can now contribute photographs.");
      setPassword("");
    }
  }
  useEffect(() => {
    if (!photo || !photoPreviewRef.current) return;
    const url = URL.createObjectURL(photo);
    photoPreviewRef.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [photo]);
  return (
    <div className="product">
      <link rel="stylesheet" href="/vendor/leaflet.css" />
      <header>
        <button className="brand" onClick={() => setView("map")}>
          <span>▥</span> BinCheck <span className="hk">HK</span>
        </button>
        <nav>
          <button onClick={() => setView("map")}>Find a facility</button>
          <button onClick={() => setView("rules")}>Know the rules</button>
          <button onClick={() => contribute()}>Add a facility</button>
          <button onClick={() => setView("account")}>
            {session ? "My account" : "Sign in"}
          </button>
        </nav>
      </header>
      <div className="product-message" aria-live="polite">
        {!online && (
          <p className="notice">
            Offline. Previously loaded records may be outdated. Contributions
            are paused.
          </p>
        )}
        {busy && <p role="status">{busy}</p>}
        {(authLinkError || error) && (
          <p className="error" role="alert">
            {authLinkError || error}{" "}
            <button
              onClick={() =>
                authLinkError ? setAuthLinkError("") : setError("")
              }
            >
              Dismiss
            </button>
          </p>
        )}
        {notice && <p className="notice">{notice}</p>}
      </div>
      {view === "map" ? (
        <>
          <div className={demo ? "demo-banner" : "product-strip"}>
            {demo
              ? "DEMO — all pins are simulated. These are not verified facilities."
              : "A disposal facility does not establish permission to smoke nearby."}
            <button
              onClick={() => {
                setDemo(!demo);
                setSelectedId(null);
              }}
            >
              {demo ? "Return to real locations" : "Explore demo"}
            </button>
          </div>
          <main className="map-layout">
            <aside>
              <span className="eyebrow">HONG KONG</span>
              <h1>
                Find a suitable
                <br />
                disposal point.
              </h1>
              <label>
                Search locations
                <input
                  placeholder="Street or location name"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <button className="location" disabled={!!busy} onClick={gps}>
                Use my location
              </button>
              <p className="micro">
                {origin
                  ? `Straight-line distances from your device. Estimated accuracy ±${formatDistance(accuracy)}.`
                  : "Allow location to see distance estimates. No location is assumed."}
              </p>
              {!loaded && ready && !demo ? (
                <p>Loading locations…</p>
              ) : filtered.length === 0 ? (
                <div className="empty-state">
                  <h2>
                    {query
                      ? "No matching locations"
                      : "No checked locations yet"}
                  </h2>
                  <p>
                    {query
                      ? "Try another street name."
                      : "We publish facilities after an administrator checks the evidence and location. Help build the first records."}
                  </p>
                  <button className="primary" onClick={() => contribute()}>
                    Contribute a photograph
                  </button>
                </div>
              ) : (
                filtered.map((f) => (
                  <button
                    className="location-card"
                    key={f.id}
                    onClick={() => {
                      setSelectedId(f.id);
                      mapRef.current?.setView([f.lat, f.lng], 17);
                    }}
                  >
                    <b>{f.title}</b>
                    <span>{kindLabel(f.kind)}</span>
                    <span>
                      {demo ? "Simulated" : f.status.replaceAll("_", " ")}
                      {origin &&
                        ` · ${formatDistance(distance(...origin, f.lat, f.lng))}`}
                    </span>
                    <small>
                      {demo
                        ? "Demo record"
                        : `Checked ${new Date(f.checked_at).toLocaleDateString("en-HK")}`}
                    </small>
                  </button>
                ))
              )}
            </aside>
            <section className="map-panel" aria-label="Facility map">
              <div ref={mapEl} className="map" />
              {selected && (
                <article className="map-detail">
                  <button
                    className="detail-close"
                    aria-label="Close facility details"
                    onClick={() => setSelectedId(null)}
                  >
                    ×
                  </button>
                  <span className="badge">
                    {demo ? "SIMULATED LOCATION" : "CHECKED RECORD"}
                  </span>
                  <h2>{selected.title}</h2>
                  <p>{selected.note}</p>
                  {!demo && selected.photo_id && (
                    <img
                      src={`/api/v2/photos/${selected.photo_id}`}
                      alt="Approved facility evidence"
                    />
                  )}
                  <p>
                    Status: {selected.status.replaceAll("_", " ")}. Last checked{" "}
                    {new Date(selected.checked_at).toLocaleDateString("en-HK")}.
                  </p>
                  <p>
                    Conditions can change. Do not assume smoking is permitted
                    here.
                  </p>
                  {selected.status !== "unavailable" && (
                    <a
                      className="primary"
                      target="_blank"
                      rel="noreferrer"
                      href={`https://www.google.com/maps/dir/?api=1&destination=${selected.lat},${selected.lng}&travelmode=walking`}
                    >
                      {demo ? "Open example directions" : "Walking directions"}
                    </a>
                  )}
                  {!demo && (
                    <button
                      className="outline"
                      onClick={() => contribute(selected)}
                    >
                      Report a change
                    </button>
                  )}
                  {!demo && (
                    <>
                      <button
                        className="outline"
                        onClick={() =>
                          run("Loading observation history", async () => {
                            const r = await api(`history/${selected.id}`);
                            setHistoryRows(r.history);
                            setView("history");
                          })
                        }
                      >
                        Observation history
                      </button>
                    </>
                  )}
                </article>
              )}
            </section>
          </main>
        </>
      ) : (
        <main className="product-content">
          <button onClick={() => setView("map")}>Back to map</button>
          {view === "history" && (
            <>
              <h1>Observation history</h1>
              <p>
                {selected?.title}. Only approved observations appear here.
                Contributor identities remain private.
              </p>
              {historyRows.length === 0 && <p>No published observations.</p>}
              {historyRows.map((o) => (
                <article className="observation" key={o.id}>
                  <h2>{o.report_type.replaceAll("_", " ")}</h2>
                  <p>
                    Observed{" "}
                    {new Date(o.observed_at).toLocaleDateString("en-HK")} ·
                    Reviewed{" "}
                    {new Date(o.reviewed_at).toLocaleDateString("en-HK")}
                  </p>
                  <p>{o.note}</p>
                  <img
                    src={`/api/v2/photos/${o.photo_id}`}
                    alt="Approved observation evidence"
                  />
                </article>
              ))}
            </>
          )}
          {view === "rules" && (
            <>
              <h1>
                Responsible disposal.
                <br />
                Respect smoke-free spaces.
              </h1>
              <p>
                Extinguish cigarette butts and use an appropriate receptacle.
                Follow signs and official restrictions. A map record is not
                legal advice or permission to smoke.
              </p>
              <div className="rule-grid">
                <article>
                  <h2>Smoking restrictions</h2>
                  <p>
                    Check designated no-smoking areas and current rules before
                    smoking.
                  </p>
                  <a
                    href="https://www.taco.gov.hk/t/english/legislation/legislation_faq.html"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Official tobacco-control guidance
                  </a>
                </article>
                <article>
                  <h2>Prevent litter</h2>
                  <p>
                    Dispose of cigarette butts responsibly. Follow Hong Kong
                    environmental hygiene requirements.
                  </p>
                  <a
                    href="https://www.fehd.gov.hk/english/pleasant_environment/cleansing/clean1.html"
                    target="_blank"
                    rel="noreferrer"
                  >
                    FEHD public cleansing information
                  </a>
                </article>
              </div>
              <h2>What this map tells you</h2>
              <p>
                Records describe checked disposal facilities and dated
                observations. They do not measure smoke exposure, establish
                legal smoking zones or guarantee that conditions have not
                changed. Smoke-aware routing is not available.
              </p>
            </>
          )}
          {view === "account" && (
            <>
              <h1>
                {session && !recovery ? "Your account" : "Welcome to BinCheck"}
              </h1>
              {!ready ? (
                <div className="notice">
                  <h2>Accounts are being connected</h2>
                  <p>
                    The new personally owned backend is not configured yet. You
                    can explore the demo without an account.
                  </p>
                </div>
              ) : session && !recovery ? (
                <section>
                  <p>{session.user.email}</p>
                  <p>
                    {admin
                      ? "Administrator: you can review pending contributions."
                      : "Contributor: your submissions are reviewed before publication."}
                  </p>
                  <button className="primary" onClick={() => contribute()}>
                    Add a facility
                  </button>
                  <button
                    className="outline"
                    onClick={() =>
                      run("Loading contributions", () => loadRows())
                    }
                  >
                    My submissions
                  </button>
                  {admin && (
                    <button
                      className="outline"
                      onClick={() =>
                        run("Loading review queue", () => loadRows(true))
                      }
                    >
                      Review queue
                    </button>
                  )}
                  <button
                    className="outline"
                    onClick={() =>
                      run("Signing out", async () => {
                        await client?.auth.signOut();
                        setRows([]);
                      })
                    }
                  >
                    Sign out
                  </button>
                </section>
              ) : (
                <form
                  className="account-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run("Checking account", authenticate);
                  }}
                >
                  <div className="workspace-tabs">
                    {!recovery &&
                      ["signin", "signup", "reset"].map((m) => (
                        <button
                          type="button"
                          className={authMode === m ? "active" : ""}
                          key={m}
                          onClick={() => setAuthMode(m)}
                        >
                          {m === "signin"
                            ? "Sign in"
                            : m === "signup"
                              ? "Create account"
                              : "Reset password"}
                        </button>
                      ))}
                  </div>
                  {!recovery && (
                    <label>
                      Email
                      <input
                        type="email"
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                      />
                    </label>
                  )}
                  {(authMode !== "reset" || recovery) && (
                    <label>
                      {recovery ? "New password" : "Password"}
                      <input
                        type="password"
                        minLength={12}
                        autoComplete={
                          authMode === "signup" || recovery
                            ? "new-password"
                            : "current-password"
                        }
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                      />
                    </label>
                  )}
                  <p>
                    Accounts require email verification. Use at least 12
                    characters for your password.
                  </p>
                  <button className="primary" disabled={!!busy || !online}>
                    {recovery
                      ? "Save new password"
                      : authMode === "signup"
                        ? "Send verification email"
                        : authMode === "reset"
                          ? "Send reset link"
                          : "Sign in"}
                  </button>
                </form>
              )}
            </>
          )}
          {view === "contribute" && (
            <>
              <h1>
                {target
                  ? "Report a facility change"
                  : "Add a disposal facility"}
              </h1>
              <p>
                Submit a recent observation. Only an administrator can publish a
                checked location.
              </p>
              <form
                className="contribution-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  run("Saving observation", async () => {
                    if (!photoId)
                      throw new Error("Upload your photograph first.");
                    await api("observations", "POST", {
                      ...form,
                      lat: Number(form.lat),
                      lng: Number(form.lng),
                      observedAt: observationTimestamp(form.observedAt),
                      photoId,
                      facilityId: target?.id,
                    });
                    setPhotoId("");
                    setPhoto(null);
                    await loadRows();
                    setNotice(
                      "Saved for review. It is not visible on the public map yet.",
                    );
                  });
                }}
              >
                <label>
                  Location name
                  <input
                    required
                    maxLength={100}
                    minLength={3}
                    value={form.title}
                    onChange={(e) =>
                      setForm({ ...form, title: e.target.value })
                    }
                  />
                </label>
                <label>
                  Facility type
                  <select
                    value={form.kind}
                    onChange={(e) => setForm({ ...form, kind: e.target.value })}
                  >
                    {Object.entries(kindLabels).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                {target && (
                  <label>
                    What changed?
                    <select
                      value={form.reportType}
                      onChange={(e) =>
                        setForm({ ...form, reportType: e.target.value })
                      }
                    >
                      <option value="present">Observed present</option>
                      <option value="missing">Appears missing</option>
                      <option value="covered">Tray obstructed</option>
                      <option value="moved">Possible relocation</option>
                    </select>
                  </label>
                )}
                <div className="coordinate-row">
                  <label>
                    Latitude
                    <input
                      required
                      type="number"
                      step="any"
                      min={22.14}
                      max={22.58}
                      value={form.lat}
                      onChange={(e) =>
                        setForm({ ...form, lat: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    Longitude
                    <input
                      required
                      type="number"
                      step="any"
                      min={113.82}
                      max={114.45}
                      value={form.lng}
                      onChange={(e) =>
                        setForm({ ...form, lng: e.target.value })
                      }
                    />
                  </label>
                </div>
                <button type="button" className="outline" onClick={gps}>
                  Fill from device location
                </button>
                <label>
                  Observation date
                  <input
                    required
                    type="date"
                    max={hongKongDate()}
                    value={form.observedAt}
                    onChange={(e) =>
                      setForm({ ...form, observedAt: e.target.value })
                    }
                  />
                </label>
                <label>
                  What did you observe?
                  <textarea
                    required
                    minLength={10}
                    maxLength={1000}
                    rows={4}
                    value={form.note}
                    onChange={(e) => setForm({ ...form, note: e.target.value })}
                  />
                </label>
                <label>
                  Photograph
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) run("Preparing image", () => choose(f));
                    }}
                  />
                </label>
                {photo && (
                  <img
                    className="photo-preview"
                    ref={photoPreviewRef}
                    alt="Preview of the photograph to submit"
                  />
                )}
                {photo && (
                  <p>
                    Prepared image: {Math.round(photo.size / 1024)} KB. Resized
                    and re-encoded locally before upload.
                  </p>
                )}
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={consent}
                    onChange={(e) => setConsent(e.target.checked)}
                  />
                  I can share this photo, it has no identifiable people or
                  private details, and approved evidence may be public.
                </label>
                <div>
                  <button
                    type="button"
                    className="primary"
                    disabled={
                      !photo || !consent || !!photoId || !!busy || !online
                    }
                    onClick={() =>
                      run("Uploading and analyzing photo", () => upload(true))
                    }
                  >
                    Analyze and upload photo
                  </button>
                  <button
                    type="button"
                    className="outline"
                    disabled={
                      !photo || !consent || !!photoId || !!busy || !online
                    }
                    onClick={() => run("Uploading photo", () => upload(false))}
                  >
                    Upload for manual review
                  </button>
                </div>
                <p>
                  AI analysis sends the image to the configured model provider.
                  AI cannot verify location, age or permission to smoke.
                </p>
                {assessment && (
                  <div className="assessment">
                    <b>{assessment.category.replaceAll("_", " ")}</b>
                    {assessment.evidence.map((e, i) => (
                      <p key={i}>{e}</p>
                    ))}
                  </div>
                )}
                <button
                  className="primary"
                  disabled={!photoId || !!busy || !online}
                >
                  Submit for review
                </button>
              </form>
            </>
          )}
          {(view === "mine" || view === "review") && (
            <>
              <h1>
                {view === "review"
                  ? "Review contributions"
                  : "Your submissions"}
              </h1>
              <button
                className="outline"
                onClick={() =>
                  run(
                    "Refreshing",
                    view === "review" ? refreshReviews : () => loadRows(),
                  )
                }
                disabled={!!busy}
              >
                Refresh
              </button>
              {!rows.length && (
                <p>
                  No{" "}
                  {view === "review" ? "pending contributions" : "submissions"}{" "}
                  yet.
                </p>
              )}
              {view === "review" && rows.length > 0 && (
                <p>
                  {rows.length} pending. Review one contribution at a time; each
                  decision is recorded.
                </p>
              )}
              {(view === "review" ? rows.slice(0, 1) : rows).map((o) => {
                const unidentified =
                  o.kind === "needs_identification" &&
                  ["new", "present"].includes(o.report_type);
                const savedAssessment = o.photo?.assessment;
                return (
                  <article className="observation" key={o.id}>
                    <span className="badge">{o.state}</span>
                    <h2>{o.title}</h2>
                    <p>
                      {o.report_type} · {o.lat}, {o.lng} · Observed{" "}
                      {new Date(o.observed_at).toLocaleDateString("en-HK")}
                    </p>
                    <p>{o.note}</p>
                    {o.review_note && <p>Review: {o.review_note}</p>}
                    <ProtectedPhoto id={o.photo_id} client={client} />
                    {view === "review" && (
                      <>
                        <p>Submitted facility type: {kindLabel(o.kind)}</p>
                        {unidentified && (
                          <p className="notice">
                            Approval requires an identified cigarette
                            receptacle. Reject this report and request a clearer
                            identification.
                          </p>
                        )}
                        {o.facility && (
                          <div>
                            <h3>Linked facility</h3>
                            <p>
                              {o.facility.title} · {o.facility.lat},{" "}
                              {o.facility.lng} · {kindLabel(o.facility.kind)} ·{" "}
                              {o.facility.status.replaceAll("_", " ")}
                            </p>
                          </div>
                        )}
                        {savedAssessment && (
                          <div className="assessment">
                            <h3>Saved AI assessment</h3>
                            {savedAssessment.category && (
                              <p>
                                {savedAssessment.category.replaceAll("_", " ")}
                              </p>
                            )}
                            {!!savedAssessment.evidence?.length && (
                              <ul>
                                {savedAssessment.evidence.map((evidence, i) => (
                                  <li key={i}>{evidence}</li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                        <label>
                          Review note
                          <textarea
                            minLength={10}
                            maxLength={1000}
                            value={reviewNote}
                            onChange={(e) => setReviewNote(e.target.value)}
                            placeholder="Record checks performed or why the submission is rejected"
                          />
                        </label>
                        <label className="checkbox">
                          <input
                            type="checkbox"
                            checked={fieldChecked}
                            onChange={(e) => setFieldChecked(e.target.checked)}
                          />
                          I independently checked the facility/location.
                          Photo/AI alone is insufficient.
                        </label>
                        <button
                          className="primary"
                          disabled={
                            !!busy ||
                            !online ||
                            unidentified ||
                            !fieldChecked ||
                            reviewNote.trim().length < 10
                          }
                          onClick={() =>
                            run("Publishing checked record", () =>
                              saveReview(o.id, "approved"),
                            )
                          }
                        >
                          Approve and publish
                        </button>
                        <button
                          className="outline"
                          disabled={
                            !!busy || !online || reviewNote.trim().length < 10
                          }
                          onClick={() =>
                            run("Rejecting observation", () =>
                              saveReview(o.id, "rejected"),
                            )
                          }
                        >
                          Reject
                        </button>
                      </>
                    )}
                  </article>
                );
              })}
            </>
          )}
        </main>
      )}
      <footer>
        <span>BinCheck HK · Independent project by David</span>
        <button onClick={() => setView("rules")}>
          Data and responsible use
        </button>
      </footer>
    </div>
  );
}
function ProtectedPhoto({
  id,
  client,
}: {
  id: string;
  client: SupabaseClient | null;
}) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    let active = true,
      object = "";
    client?.auth
      .getSession()
      .then(({ data }) =>
        fetch(`/api/v2/photos/${id}`, {
          headers: { Authorization: `Bearer ${data.session?.access_token}` },
        }),
      )
      .then((r) => {
        if (!r.ok) throw new Error();
        return r.blob();
      })
      .then((b) => {
        if (active) {
          object = URL.createObjectURL(b);
          setUrl(object);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      if (object) URL.revokeObjectURL(object);
    };
  }, [id, client]);
  return url ? (
    <img src={url} alt="Submitted facility evidence" />
  ) : (
    <p>Photo unavailable or still loading.</p>
  );
}

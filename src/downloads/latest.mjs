export const DOWNLOAD_ORIGIN = "https://downloads.azraelsmods.com";
export const MANIFEST_URL = `${DOWNLOAD_ORIGIN}/downloads.json`;

// These mods have no public zip yet. Download goes to /not-ready.
export const NOT_READY = new Set(["rimworld/azrael", "rimworld/living-world"]);

// Deprecated mods with no replacement that keep a short page of their own (src/pages/<game>/<slug>.astro).
// Their download link goes to that page.
export const RETIRED_PAGES = new Set(["7-days-to-die/slot-lock-fix"]);

/**
 * A mod.json with `"private": true` (or `"hidden": true`) is never listed on the site: no
 * page, no catalog entry or count, no download link, release, feed item, sitemap entry,
 * badge, stat or status check. Used for server-only tools like the POI Registry mod.
 * @param {any} mod
 */
export function isPrivateMod(mod) {
  return mod?.private === true || mod?.hidden === true || isDeprecatedMod(mod);
}

/**
 * A mod.json with `"deprecated": true` was merged into another mod. It is hidden like a private
 * mod, and when it names `"replacedBy": "<slug>"` (same game) its page and download links
 * redirect there (see deprecatedRedirects in scripts/collect-mods.mjs).
 * @param {any} mod
 */
export function isDeprecatedMod(mod) {
  return mod?.deprecated === true;
}

/**
 * "game/old-slug" -> "game/new-slug" for a deprecated mod.json that names a replacement, else null.
 * @param {any} mod
 */
export function replacementFor(mod) {
  if (!isDeprecatedMod(mod) || typeof mod.replacedBy !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(mod.replacedBy)) return null;
  if (typeof mod.game !== "string" || typeof mod.slug !== "string" || mod.replacedBy === mod.slug) return null;
  return { from: `${mod.game}/${mod.slug}`, to: `${mod.game}/${mod.replacedBy}` };
}

/** The _redirects lines for deprecated mod pages. @param {Record<string, string>} redirects */
export function pageRedirectLines(redirects) {
  return Object.entries(redirects)
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([from, to]) => [`/${from} /${to}/ 301`, `/${from}/ /${to}/ 301`]);
}

const MANIFEST_TTL_SECONDS = 300;

export function compareVersions(a, b) {
  const left = String(a).split(".").map((part) => Number.parseInt(part, 10) || 0);
  const right = String(b).split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  return 0;
}

// "1.4 MB": the size shown beside a download button.
export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!(value > 0)) return "";
  if (value < 1024) return `${value} B`;
  const units = ["KB", "MB", "GB"];
  let size = value / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size >= 10 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
}

/**
 * "/download/rimworld/strata/3.7.0/" is mod "rimworld/strata" pinned to 3.7.0.
 * Without a version segment, version is null and the newest zip is served.
 * @param {string} pathname
 * @returns {{ key: string; version: string | null } | null}
 */
export function parseDownloadPath(pathname) {
  const parts = pathname.replace(/^\/download\//, "").replace(/\/+$/, "").split("/");
  if (parts.length < 2 || parts.length > 3 || parts.some((part) => !/^[a-z0-9][a-z0-9-]*$|^\d+(\.\d+){0,3}$/i.test(part))) return null;
  const key = `${parts[0]}/${parts[1]}`;
  if (parts.length === 2) return { key, version: null };
  return /^\d+(\.\d+){0,3}$/.test(parts[2]) ? { key, version: parts[2] } : null;
}

export function zipFor(game, slug, version) {
  const file = `${slug}-${version}.zip`;
  return { file, url: `${DOWNLOAD_ORIGIN}/${game}/${slug}/${version}/${file}` };
}

/**
 * The newest download for each mod: the version baked into the catalog at build
 * time, or a newer one that downloads.json recorded since.
 *
 * @param {{ game: string; slug: string; version: string; uploadedAt?: string; sha256?: string; bytes?: number }[]} mods
 * @param {Record<string, { version?: string; uploadedAt?: string; sha256?: string; bytes?: number }> | null} files
 */
export function latestDownloads(mods, files) {
  const latest = {};
  for (const mod of mods) {
    const key = `${mod.game}/${mod.slug}`;
    if (NOT_READY.has(key) || isPrivateMod(mod)) continue;
    const hosted = files?.[key];
    const newer = hosted?.version && compareVersions(hosted.version, mod.version) > 0;
    const version = String(newer ? hosted.version : mod.version);
    const source = newer ? hosted : mod;
    const uploadedAt = source.uploadedAt;
    const sha256 = typeof source.sha256 === "string" && /^[0-9a-f]{64}$/i.test(source.sha256) ? source.sha256.toLowerCase() : null;
    const bytes = Number(source.bytes) > 0 ? Number(source.bytes) : null;
    latest[key] = {
      version,
      ...zipFor(mod.game, mod.slug, version),
      ...(uploadedAt ? { uploadedAt: String(uploadedAt) } : {}),
      ...(sha256 ? { sha256 } : {}),
      ...(bytes ? { bytes, size: formatBytes(bytes) } : {}),
    };
  }
  return latest;
}

// A missing or broken manifest returns null, so callers fall back to the build's versions.
export async function fetchManifestFiles(fetchImpl = globalThis.fetch, log = console.warn) {
  try {
    const response = await fetchImpl(MANIFEST_URL, {
      cf: { cacheTtl: MANIFEST_TTL_SECONDS, cacheEverything: true },
    });
    if (!response.ok) {
      log(`downloads.json answered ${response.status}`);
      return null;
    }
    const manifest = await response.json();
    if (!manifest || typeof manifest.files !== "object" || manifest.files === null) {
      log("downloads.json has no files map");
      return null;
    }
    return manifest.files;
  } catch (error) {
    log(`downloads.json could not be read: ${error}`);
    return null;
  }
}

/**
 * Where each mod's download stands, for the admin page: the version the site was
 * built with, what downloads.json holds, and whether a zip exists at all.
 * `state` is "live" (manifest matches the build), "newer" (a release since the
 * last build), "build-only" (not in downloads.json), "behind" (downloads.json is
 * older than the build), "unknown" (downloads.json could not be read) or "not-ready".
 *
 * @param {{ game: string; slug: string; name?: string; version: string; uploadedAt?: string }[]} mods
 * @param {Record<string, { version?: string; uploadedAt?: string }> | null} files
 */
export function releaseStatus(mods, files) {
  return mods.map((mod) => {
    const key = `${mod.game}/${mod.slug}`;
    const hosted = files?.[key] ?? null;
    let state;
    if (NOT_READY.has(key)) state = "not-ready";
    else if (!files) state = "unknown";
    else if (!hosted?.version) state = "build-only";
    else {
      const diff = compareVersions(hosted.version, mod.version);
      state = diff > 0 ? "newer" : diff < 0 ? "behind" : "live";
    }
    return {
      key,
      game: mod.game,
      name: mod.name ?? mod.slug,
      built: { version: String(mod.version), uploadedAt: mod.uploadedAt ?? null },
      hosted: hosted?.version ? { version: String(hosted.version), uploadedAt: hosted.uploadedAt ?? null } : null,
      state,
    };
  });
}

import { DRIVE_ID_RE, type PlaylistKind } from "@moose-boys/shared";

export interface ProbeOk {
  ok: true;
  title: string;
  contentType: string;
}

export interface ProbeFail {
  ok: false;
  reason: string;
  status: number;
}

export type ProbeResult = ProbeOk | ProbeFail;

const DOWNLOAD_BASE = "https://drive.usercontent.google.com/download";

export function driveDownloadUrl(id: string): string {
  return `${DOWNLOAD_BASE}?id=${encodeURIComponent(id)}&export=download&confirm=t`;
}

/** Validate a public Drive file with a ranged GET (Google's HEAD is unreliable) and read its title. */
export async function probeDrive(id: string): Promise<ProbeResult> {
  if (!DRIVE_ID_RE.test(id)) return { ok: false, reason: "Invalid Drive file id.", status: 400 };
  let contentType = "";
  try {
    const probe = await fetch(driveDownloadUrl(id), {
      method: "GET",
      headers: { Range: "bytes=0-0" },
      redirect: "follow"
    });
    contentType = (probe.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    try {
      await probe.body?.cancel();
    } catch {
      // ignore
    }
    if (probe.status !== 200 && probe.status !== 206) {
      return {
        ok: false,
        reason: "That Drive file is not publicly shared or does not exist.",
        status: 400
      };
    }
    if (!contentType.startsWith("video/") && !contentType.startsWith("audio/")) {
      return { ok: false, reason: "That Drive file is not a video or audio file.", status: 400 };
    }
  } catch {
    return {
      ok: false,
      reason: "Could not reach Google Drive to validate that file.",
      status: 502
    };
  }

  let title = id;
  try {
    const page = await fetch(`https://drive.google.com/file/d/${encodeURIComponent(id)}/view`, {
      redirect: "follow"
    });
    if (page.ok) {
      const html = await page.text();
      const match = /<title>([\s\S]*?)<\/title>/i.exec(html);
      if (match?.[1]) {
        const decoded = decodeEntities(match[1])
          .replace(/\s*-\s*Google Drive\s*$/i, "")
          .trim();
        if (decoded) title = decoded.slice(0, 300);
      }
    }
  } catch {
    // Title is best-effort; the id is an acceptable fallback.
  }
  return { ok: true, title, contentType };
}

/** Best-effort validation of a direct HTTP(S) media URL. */
export async function probeFile(url: string): Promise<ProbeResult> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: "Invalid URL.", status: 400 };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, reason: "Only http(s) URLs are allowed.", status: 400 };
  }

  let title = decodeURIComponent(
    parsed.pathname.split("/").filter(Boolean).pop() ?? parsed.hostname
  );
  try {
    const probe = await fetch(url, { method: "HEAD", redirect: "follow" });
    const ct = (probe.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (probe.ok && ct) {
      if (ct === "text/html" || ct === "application/xhtml+xml") {
        return {
          ok: false,
          reason: "That URL points to a web page, not a video file.",
          status: 400
        };
      }
      if (
        !ct.startsWith("video/") &&
        !ct.startsWith("audio/") &&
        ct !== "application/octet-stream"
      ) {
        return { ok: false, reason: "That URL is not a video file.", status: 400 };
      }
      const disposition = probe.headers.get("content-disposition");
      const nameMatch = disposition
        ? /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(disposition)
        : null;
      if (nameMatch?.[1]) title = decodeURIComponent(nameMatch[1].replace(/"/g, "").trim());
    }
  } catch {
    // Probe failure is tolerated for `file` items; the client may still play them.
  }
  return { ok: true, title: title.slice(0, 300), contentType: "video/*" };
}

export async function probePlaylistItem(kind: PlaylistKind, source: string): Promise<ProbeResult> {
  if (kind === "gd") return probeDrive(source);
  return probeFile(source);
}

function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)));
}

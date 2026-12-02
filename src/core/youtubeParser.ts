// YouTube / YouTube Music URL parsing helpers.

export interface ParsedYouTubeLink {
  videoId: string | null;
  playlistId: string | null;
}

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const PLAYLIST_ID_RE = /^[A-Za-z0-9_-]{10,}$/;

function normalize(input: string): URL | null {
  const raw = input.trim();
  if (!raw) return null;
  // Accept links pasted without a scheme (e.g. "youtu.be/abc").
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    return new URL(withScheme);
  } catch {
    return null;
  }
}

function sanitizeVideoId(value: string | null): string | null {
  if (!value) return null;
  return VIDEO_ID_RE.test(value) ? value : null;
}

function sanitizePlaylistId(value: string | null): string | null {
  if (!value) return null;
  return PLAYLIST_ID_RE.test(value) ? value : null;
}

/** Extract the video and/or playlist id from a YouTube URL. */
export function parseYouTubeUrl(url: string): ParsedYouTubeLink {
  const result: ParsedYouTubeLink = { videoId: null, playlistId: null };
  const parsed = normalize(url);
  if (!parsed) return result;

  const host = parsed.hostname.replace(/^www\./i, '').replace(/^m\./i, '');
  const isYouTube =
    host === 'youtu.be' ||
    host === 'youtube.com' ||
    host === 'music.youtube.com' ||
    host.endsWith('.youtube.com') ||
    host === 'youtube-nocookie.com' ||
    host.endsWith('.youtube-nocookie.com');

  if (!isYouTube) return result;

  result.playlistId = sanitizePlaylistId(parsed.searchParams.get('list'));
  const v = sanitizeVideoId(parsed.searchParams.get('v'));
  if (v) result.videoId = v;

  if (!result.videoId) {
    const segments = parsed.pathname.replace(/^\/+/, '').split('/');
    if (host === 'youtu.be') {
      result.videoId = sanitizeVideoId(segments[0] ?? null);
    } else if (
      segments[0] === 'shorts' ||
      segments[0] === 'embed' ||
      segments[0] === 'live' ||
      segments[0] === 'v'
    ) {
      result.videoId = sanitizeVideoId(segments[1] ?? null);
    }
  }

  return result;
}

/** True when the URL points at a usable YouTube video or playlist. */
export function isValidYouTubeUrl(url: string): boolean {
  const parsed = parseYouTubeUrl(url);
  return parsed.videoId !== null || parsed.playlistId !== null;
}

/** Standard high-quality thumbnail URL for a video id. */
export function youtubeThumbnail(videoId: string): string {
  return `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`;
}

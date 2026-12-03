const REPO = 'maobukeai/catstep-md';

export interface StatsPayload {
  stars: number | null;
  downloads: number | null;
  latest_tag: string | null;
  latest_url: string | null;
}

interface Release {
  draft?: boolean;
  prerelease?: boolean;
  tag_name?: string;
  html_url?: string;
  assets?: Array<{ download_count?: number }>;
}

async function releaseStats(headers: Record<string, string>) {
  let page = 1;
  let total = 0;
  let stable: Release | undefined;
  while (true) {
    const response = await fetch(
      `https://api.github.com/repos/${REPO}/releases?per_page=100&page=${page}`, { headers },
    );
    if (!response.ok) throw new Error('Could not load releases');
    const releases = await response.json() as Release[];
    if (!Array.isArray(releases) || releases.length === 0) throw new Error('Empty release page');
    stable ??= releases.find((r) => !r.draft && !r.prerelease);
    for (const release of releases) {
      if (!Array.isArray(release.assets)) throw new Error('Missing release assets');
      for (const asset of release.assets) {
        const count = asset.download_count;
        if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
          throw new Error('Missing download count');
        }
        total += count;
      }
    }
    if (!response.headers.get('Link')?.includes('rel="next"')) break;
    page++;
  }
  return {
    downloads: total,
    latest_tag: stable?.tag_name?.replace(/^v/, '') || null,
    latest_url: stable?.html_url || null,
  };
}

export async function fetchGitHubStats(token?: string): Promise<StatsPayload> {
  const payload: StatsPayload = {
    stars: null,
    downloads: null,
    latest_tag: null,
    latest_url: null,
  };

  try {
    const headers: Record<string, string> = {
      'User-Agent': 'CatstepMD-stats-proxy',
      Accept: 'application/vnd.github+json',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const [stars, releases] = await Promise.allSettled([
      fetch(`https://api.github.com/repos/${REPO}`, { headers }).then(async (response) => {
        if (!response.ok) return null;
        const repo = await response.json() as { stargazers_count?: number };
        const count = repo.stargazers_count;
        return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : null;
      }),
      releaseStats(headers),
    ]);
    if (stars.status === 'fulfilled') payload.stars = stars.value;
    if (releases.status === 'fulfilled') Object.assign(payload, releases.value);

  } catch {
    // Consumers can fall back to their cached values.
  }

  return payload;
}

let buildStats: Promise<StatsPayload> | undefined;

// All localized homepages share one snapshot per static build.
export function getBuildStats(token?: string) {
  return buildStats ??= fetchGitHubStats(token);
}

interface EmbyPerson {
  Id: string;
}

interface EmbyItemCountResponse {
  TotalRecordCount?: number;
}

interface EmbyPersonSearchResponse {
  Items?: unknown;
}

const EMBY_REQUEST_TIMEOUT_MS = 15_000;

async function fetchEmbyJson<T>(url: string, failureMessage: string): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), EMBY_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`${failureMessage}${response.status} ${response.statusText}`.trim());
    }
    return (await response.json()) as T;
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('Emby 请求超时，请检查服务地址和网络连接。');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function isEmbyPerson(value: unknown): value is EmbyPerson {
  return (
    value !== null &&
    typeof value === 'object' &&
    'Id' in value &&
    typeof (value as { Id?: unknown }).Id === 'string'
  );
}

export async function fetchActressCountFromEmby(embyPersonIds: string[]): Promise<number> {
  if (embyPersonIds.length === 0) {
    return 0;
  }

  const baseUrl = process.env.EMBY_SERVER_URL?.replace(/\/$/, '');
  const apiKey = process.env.EMBY_API_KEY;

  if (!baseUrl || !apiKey) {
    throw new Error('Emby server URL or API key is not configured in environment variables.');
  }

  const counts = await Promise.all(
    embyPersonIds.map(async (personId) => {
      const params = new URLSearchParams({
        Recursive: 'true',
        IncludeItemTypes: 'Movie,Video',
        PersonIds: personId,
        Limit: '1',
        api_key: apiKey,
      });
      const url = `${baseUrl}/emby/Items?${params.toString()}`;
      const data = await fetchEmbyJson<EmbyItemCountResponse | null>(url, 'Emby 影片数量请求失败：');
      const count = data?.TotalRecordCount;
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
        throw new Error(`Emby 影片数量响应无效：${personId}`);
      }
      return count;
    }),
  );

  return counts.reduce((total: number, count: number) => total + count, 0);
}

export async function fetchEmbyIdsByName(actressName: string): Promise<string[]> {
  const baseUrl = process.env.EMBY_SERVER_URL?.replace(/\/$/, '');
  const apiKey = process.env.EMBY_API_KEY;

  if (!baseUrl || !apiKey) {
    throw new Error('Emby server URL or API key is not configured in environment variables.');
  }

  const term = actressName.trim();
  if (!term) {
    return [];
  }

  const params = new URLSearchParams({
    searchTerm: term,
    api_key: apiKey,
  });

  const url = `${baseUrl}/emby/Persons?${params.toString()}`;

  const data = await fetchEmbyJson<EmbyPersonSearchResponse | null>(url, 'Failed to fetch data from Emby: ');
  if (!Array.isArray(data?.Items)) throw new Error('Emby 人物搜索响应无效。');
  const ids = data.Items.filter(isEmbyPerson).map((person) => person.Id.trim());
  return [...new Set(ids.filter(Boolean))];
}
